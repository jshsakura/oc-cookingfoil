import { test, expect } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { signIn } from './admin-sign-in';

// The ESP32 row of the library: a song goes up, is converted, renamed and thrown away without leaving the page.
test('a song and a .foil app are managed from the ESP32 pages', async ({ page }) => {
  test.skip(!!spawnSync('ffmpeg', ['-version']).error, 'ffmpeg is not installed');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'es-'));
  const song = path.join(dir, 'Some One - First Song.mp3');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=d=20', '-b:a', '256k', '-ac', '2', song]);
  fs.writeFileSync(path.join(dir, 'no-song.mp3'), 'nothing');

  await signIn(page);
  await page.goto('/admin/esp32/music');
  await expect(page.locator('main .adm-rowtabs a')).toHaveText(['홈브류', '음악', '펌웨어']);
  await page.setInputFiles('#es-file', [song, path.join(dir, 'no-song.mp3')]);
  await expect(page.locator('#es-log .note').first()).toContainText('변환했습니다', { timeout: 30000 });
  await expect(page.locator('#es-log .note').nth(1)).toContainText('읽을 수 있는 음악 파일이 아닙니다');
  // Converted only: the browser gets the file and the list stays as it is.
  await page.check('#es-only');
  const saved = page.waitForEvent('download');
  await page.setInputFiles('#es-file', [song]);
  const file = await saved;
  expect(file.suggestedFilename()).toBe('Some One - First Song.opus');
  expect(fs.readFileSync(await file.path()).subarray(0, 4).toString()).toBe('OggS');
  await expect(page.locator('#es-log .note').nth(2)).toContainText('변환해 내려받았습니다');
  await page.setInputFiles('#es-file', [path.join(dir, 'no-song.mp3')]);
  await expect(page.locator('#es-log .note').nth(3)).toContainText('읽을 수 있는 음악 파일이 아닙니다');
  await expect(page.locator('.es-row')).toHaveCount(1);
  expect(fs.readdirSync(path.join(process.env.COOK_HOMEBREW_DIR as string, '.upload-staging')).filter((n) => n !== 'chunks')).toEqual([]);
  await page.uncheck('#es-only');
  const row = page.locator('.es-row', { hasText: 'First Song' });
  await expect(row).toContainText('Some One');
  // This server has no accounts, so there is nobody to keep it for, and the page says so.
  await expect(row).toContainText('모두');
  await expect(page.locator('#es-log .note').first()).toContainText('모두에게 보입니다');

  await row.getByRole('button', { name: '정보 수정' }).click();
  await page.fill('#es-name', '첫 노래');
  await page.setInputFiles('#es-pic', path.join(import.meta.dirname, '../../brand/cookingfoil-readme-256.png'));
  await page.click('#es-ok');
  const renamed = page.locator('.es-row', { hasText: '첫 노래' });
  await expect(renamed).toBeVisible();
  await expect.poll(() => renamed.locator('img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  const kept = page.waitForEvent('download');
  await renamed.getByRole('button', { name: '내려받기' }).click();
  expect((await kept).suggestedFilename()).toBe('Some One - 첫 노래.opus');
  await renamed.getByRole('button', { name: '듣기' }).click();
  await expect(renamed.getByRole('button', { name: '멈춤' })).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/music.png`, fullPage: true });
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), String(width)).toBeLessThanOrEqual(0);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/music-${width}.png` });
  }
  await renamed.getByRole('button', { name: '휴지통으로' }).click();
  await page.click('#ask-ok');
  await expect(renamed).toHaveCount(0);

  await page.goto('/admin/esp32/homebrew');
  await page.setInputFiles('#es-file', path.join(import.meta.dirname, '../fixtures/touch.foil'));
  const app = page.locator('.es-row', { hasText: 'Test' });
  await expect(app).toBeVisible({ timeout: 15000 });
  await page.setInputFiles('#es-file', path.join(import.meta.dirname, '../fixtures/touch.foil'));
  await expect(page.locator('#es-log .note').nth(1)).toContainText('새 판으로 바꿨습니다', { timeout: 15000 });
  await expect(app).toHaveCount(1);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/apps.png` });
  await page.goto('/admin/esp32/firmware');
  await expect(page.locator('#es-drop')).toHaveCount(0);
  fs.rmSync(dir, { recursive: true, force: true });
});
