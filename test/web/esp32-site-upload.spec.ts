import { test, expect, type Page } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { signIn } from './admin-sign-in';

// Songs and apps go up from the web page's own ESP32 tabs and from the admin dashboard, with their pictures.
const ADMIN = { name: 'es-admin', password: 'es-admin-password-1' };
const VIEWER = { name: 'es-viewer', password: 'es-viewer-password-1' };
const picture = path.join(import.meta.dirname, '../../brand/cookingfoil-readme-256.png');
const shot = async (page: Page, name: string) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }); };

test.afterEach(async ({ page }) => {
  const me = await page.request.get('/auth/me');
  if (!me.ok()) return;
  const headers = { 'X-CSRF-Token': (await me.json()).csrf };
  for (const name of [VIEWER.name, ADMIN.name]) await page.request.delete(`/admin/api/users/${name}?allowEmpty=1`, { headers });
});

async function login(page: Page, who: { name: string; password: string }) {
  await page.context().clearCookies({ name: 'cf_user' });
  await page.goto('/login');
  await page.getByLabel(/^(아이디|Username)$/).fill(who.name);
  await page.getByLabel(/^(비밀번호|Password)$/).fill(who.password);
  await page.getByRole('button', { name: /^(로그인|Sign in)$/ }).click();
  await page.waitForURL((u) => u.pathname === '/');
  await page.evaluate(() => localStorage.setItem('cookingfoil:lang', 'ko'));
}
const open = async (page: Page, hash: string) => { await page.goto('/?r=' + hash + '#' + hash); };

test('an admin puts a song and an app up from the web page, a viewer sees no way to', async ({ page }) => {
  test.setTimeout(60000);
  test.skip(!!spawnSync('ffmpeg', ['-version']).error, 'ffmpeg is not installed');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'esu-'));
  const song = (name: string, f: number) => { const p = path.join(dir, name); execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `sine=f=${f}:d=5`, p]); return p; };
  const first = song('one.mp3', 440), second = song('two.wav', 550), third = song('three.mp3', 660);
  await signIn(page);
  for (const [who, role] of [[ADMIN, 'admin'], [VIEWER, 'user']] as const) {
    const made = await page.request.post('/admin/api/users', { data: { ...who, role } });
    expect(made.status(), await made.text()).toBe(201);
    if (role === 'admin') await login(page, ADMIN);
  }

  // The first one from the dashboard: the web page has its ESP32 tabs once there is something in them.
  const box = page.locator('dialog.eu');
  await page.goto('/admin');
  await page.locator('#ov-es').scrollIntoViewIfNeeded();
  await shot(page, 'dashboard');
  await page.locator('#ov-es [data-es=music]').click();
  const more = page.waitForEvent('filechooser');
  await box.locator('.eu-drop').click();
  await (await more).setFiles(third);
  await shot(page, 'dashboard-upload');
  await box.locator('.eu-go').click();
  await expect(box.locator('.eu-item.ok')).toHaveCount(1, { timeout: 20000 });

  await open(page, 'esp32-music');
  // The firmware and the preview are for looking.
  await expect(page.locator('[data-tab-panel="esp32"] .es-add, [data-tab-panel="esp32-home"] .es-add')).toHaveCount(0);
  await page.locator('[data-tab-panel="esp32-music"] .es-add').click();
  const chooser = page.waitForEvent('filechooser');
  await box.locator('.eu-drop').click();
  await (await chooser).setFiles([first, second]);
  const line = box.locator('.eu-item').first();
  const pick = page.waitForEvent('filechooser');
  await line.locator('.eu-pic').click();
  await (await pick).setFiles(picture);
  await expect(line.locator('img')).toBeVisible();
  await line.locator('input').nth(0).fill('밤 산책');
  await line.locator('input').nth(1).fill('고양이');
  await shot(page, 'site-upload');
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await box.evaluate((d) => d.scrollWidth - d.clientWidth)).toBeLessThanOrEqual(0);
  await shot(page, 'site-upload-390');
  await page.setViewportSize({ width: 1280, height: 800 });
  await box.locator('.eu-go').click();
  await expect(box.locator('.eu-item.ok')).toHaveCount(2, { timeout: 30000 });
  await box.getByRole('button', { name: '닫기' }).click();
  const record = page.locator('#esp32-music-list .lp', { hasText: '밤 산책' });
  await expect(record).toContainText('고양이');
  await expect.poll(() => record.locator('.lp-label img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  await shot(page, 'site-music');

  // Its edit page: the title, and the one picture a record has.
  await page.locator('#esp32-music-list .lp', { hasText: 'two' }).locator('.lp-info').click();
  await page.locator('#xmodal .modal-gear').click();
  await expect(page.locator('#xm-art .atile')).toHaveCount(1);
  await page.locator('#xmodal input[name=name]').fill('둘째 곡');
  await page.locator('#xmodal .ef-actions [type=submit]').click();
  await expect(page.locator('#xm-art .atile img')).toHaveCount(0);
  const label = page.waitForEvent('filechooser');
  await page.locator('#xm-art .atile .face').click();
  await (await label).setFiles(picture);
  await page.getByRole('button', { name: /^(적용|이대로 자르기|자르기)/ }).first().click();
  await expect(page.locator('#xm-art .atile img')).toBeVisible({ timeout: 15000 });
  await shot(page, 'site-edit');
  await page.locator('#xm-close').click();
  await expect(page.locator('#esp32-music-list .lp', { hasText: '둘째 곡' }).locator('.lp-label img')).toBeVisible();

  // An app, from the button of its own tab.
  await open(page, 'esp32-homebrew');
  await page.locator('[data-tab-panel="esp32-homebrew"] .es-add').click();
  const apps = page.waitForEvent('filechooser');
  await box.locator('.eu-drop').click();
  await (await apps).setFiles(path.join(import.meta.dirname, '../fixtures/touch.foil'));
  await box.locator('.eu-item input').first().fill('만져 보기');
  await box.locator('.eu-go').click();
  await expect(box.locator('.eu-item.ok')).toHaveCount(1, { timeout: 20000 });
  await box.getByRole('button', { name: '닫기' }).click();
  await expect(page.locator('#esp32-homebrew-list .game', { hasText: '만져 보기' })).toBeVisible();
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), String(width)).toBeLessThanOrEqual(0);
    await shot(page, `site-homebrew-${width}`);
  }

  await login(page, VIEWER);
  await open(page, 'esp32-music');
  await expect(page.locator('#esp32-music-empty')).toBeVisible();
  await expect(page.locator('.es-add').first()).toBeHidden();
  await login(page, ADMIN);
  for (const n of fs.readdirSync(process.env.COOK_HOMEBREW_DIR as string)) if (/^(song|foil)-/.test(n)) fs.rmSync(path.join(process.env.COOK_HOMEBREW_DIR as string, n), { recursive: true });
  fs.rmSync(dir, { recursive: true, force: true });
});
