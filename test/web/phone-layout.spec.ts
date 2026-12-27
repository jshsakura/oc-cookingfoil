import { expect, test } from '@playwright/test';
import crypto from 'node:crypto';
import { ADMIN_PAGES } from '../../src/routes/admin/admin-pages.js';
import { signIn } from './admin-sign-in';
import { PUBLIC, findBroken } from './phone-layout';
import { removeAccount } from './web-session';

// Every page a phone can open, in the language with the longest words and in the one that must not break inside one.
test.describe.configure({ mode: 'parallel' });
const PHONE = { width: 360, height: 780 };
const paths = [...new Set(ADMIN_PAGES.map((p: { path: string }) => p.path))] as string[];

for (const lang of ['ko', 'en']) {
  for (const half of [0, 1]) test(`no admin page breaks on a phone (${lang}, ${half + 1} of 2)`, async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page);
    await page.setViewportSize(PHONE);
    await page.addInitScript((l) => localStorage.setItem('cookingfoil:lang', l), lang);
    const broken: Record<string, string[]> = {};
    for (const at of paths.filter((_, i) => i % 2 === half)) {
      await page.goto(at);
      await page.waitForLoadState('networkidle', { timeout: 2000 }).catch(() => {});
      const bad = await findBroken(page);
      if (bad.length) broken[at] = bad;
    }
    expect(broken).toEqual({});
  });

  test(`no page a visitor opens breaks on a phone (${lang})`, async ({ page, request }) => {
    test.setTimeout(120_000);
    const NAME = 'phone-layout-e2e', PASSWORD = 'phone-layout-password-123';
    const adminCookie = await signIn(page);
    const origin = new URL(page.url()).origin;
    expect((await page.request.post('/admin/api/users', { data: { name: NAME, password: PASSWORD }, headers: { Origin: origin } })).status()).toBe(201);
    try {
      await page.context().clearCookies();
      await page.setViewportSize(PHONE);
      await page.addInitScript((l) => localStorage.setItem('cookingfoil:lang', l), lang);
      await page.route('**/api/client/latest', (r) => r.fulfill({ json: { version: '0.5.61', size: 22_125_000 } }));
      const broken: Record<string, string[]> = {};
      const look = async (at: string) => {
        await page.waitForLoadState('networkidle', { timeout: 2000 }).catch(() => {});
        const bad = await findBroken(page);
        if (bad.length) broken[at] = bad;
      };
      await page.goto(`/login?next=/pair&lang=${lang}`);
      await look('/login');
      await page.locator('input[name=username]').fill(NAME);
      await page.locator('input[type=password]').first().fill(PASSWORD);
      await page.locator('form button').first().click();
      await page.waitForURL((u) => !u.pathname.startsWith('/login'));
      const pending = await (await request.get('/api/pair/status', { headers: { 'X-Device-Key': crypto.randomBytes(32).toString('hex') } })).json();
      await page.request.post('/pair/approve', { headers: { Origin: origin }, data: { code: pending.pairCode, label: '거실 스위치 OLED 화이트' } });
      for (const at of PUBLIC) {
        await page.goto('about:blank');
        const [path, hash] = at.split('#');
        await page.goto(`${path}?lang=${lang}${hash ? `#${hash}` : ''}`);
        await look(at);
        if (at === '/pair') await expect(page.locator('#client .tag')).toBeVisible();
      }
      expect(broken).toEqual({});
    } finally {
      await removeAccount(request, NAME, PASSWORD, adminCookie);
    }
  });
}

test('a long game name does not widen the review list on a phone', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize(PHONE);
  await page.route('**/admin/api/metadata/**', async (r) => {
    const res = await r.fetch();
    if (!res.ok() || !(res.headers()['content-type'] ?? '').includes('json')) return r.fulfill({ response: res });
    const text = (await res.text()).replaceAll('"Test Game"', '"Arcade Archives Tetris The Absolute The Grand Master 2 Plus Collectors Edition"');
    return r.fulfill({ response: res, body: text });
  });
  await page.goto('/admin/metadata/review');
  await expect(page.locator('.mt-row').first()).toBeVisible();
  expect(await findBroken(page)).toEqual([]);
});

test('a setting outside the settings page keeps its control apart from the next one', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize(PHONE);
  await page.goto('/admin/convert');
  const rows = page.locator('#nz-settings .ss-row');
  await expect(rows.nth(1)).toBeVisible();
  const [control, next] = [await rows.nth(0).locator('.ss-ctl').boundingBox(), await rows.nth(1).locator('b').boundingBox()];
  expect(next!.y - (control!.y + control!.height)).toBeGreaterThan(12);
});
