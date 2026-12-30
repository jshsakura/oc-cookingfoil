import { test, expect, type Page } from '@playwright/test';
import { shot } from './shots';

const HOUR = 3600_000;
const entry = (id: string, name: string, ago: number, files: object[]) => ({ id: `${id}:${ago}`, at: Date.now() - ago, titleId: id, name, files });
const file = (kind: string, extra = {}) => ({ kind, titleId: null, version: 0, displayVersion: null, name: kind, size: 1, ...extra });
const ITEMS = [
  entry('0100ABCD00000000', 'Moonlight Harbor', HOUR, [file('base'), file('update', { version: 65536, displayVersion: '1.2.0' }), file('dlc'), file('dlc')]),
  entry('0100ABCE00000000', 'A Game Whose Name Is Much Longer Than Any Phone Screen Is Wide, Even Lying On Its Side', 30 * HOUR, [file('update', { version: 65536 })]),
  entry('0100ABCF00000000', 'Old News', 20 * 24 * HOUR, [file('base')]),
];

async function open(page: Page, items: object[] | null = ITEMS) {
  await page.addInitScript(() => { if (!localStorage.getItem('cookingfoil:lang')) localStorage.setItem('cookingfoil:lang', 'ko'); });
  await page.route('**/api/library/added', route => (items ? route.fulfill({ json: { items } }) : route.fulfill({ status: 500 })));
  await page.goto('/');
}

test('the bell counts what is new, lists it, and remembers what was read', async ({ page }) => {
  await open(page);
  const count = page.locator('#bell-count'), rows = page.locator('.bell-item');
  // Older than a week on a first visit is not news.
  await expect(count).toHaveText('2');
  await page.locator('#bell-btn').click();
  await expect(rows).toHaveCount(3);
  await expect(rows.first().locator('.n')).toHaveText('Moonlight Harbor');
  await expect(rows.first().locator('.d')).toContainText('새 게임 · 업데이트 1.2.0 · DLC 2');
  await rows.first().click();
  await expect(count).toHaveText('1');
  await page.reload();
  await expect(count).toHaveText('1');
  await page.locator('#bell-btn').click();
  await page.locator('#bell-read').click();
  await expect(count).toBeHidden();
  await expect(page.locator('.bell-item.unread')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('#bell-list')).toBeHidden();
  await expect(page.locator('#bell-btn')).toBeFocused();
});

test('one menu is open at a time, and the list stays inside the screen in every language', async ({ page }) => {
  await open(page);
  await page.locator('#acct-btn').click();
  await page.locator('#bell-btn').click();
  await expect(page.locator('#acct-list')).toBeHidden();
  for (const lang of ['ko', 'en', 'ja', 'zh']) {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.locator('#lang-btn').click();
    await expect(page.locator('#bell-list')).toBeHidden();
    await page.locator(`#lang-list [data-lang="${lang}"]`).click();
    await page.locator('#bell-btn').click();
    for (const width of [320, 360, 371, 393, 421, 640, 641, 1280]) {
      await page.setViewportSize({ width, height: 780 });
      // The page moves the list on the resize event, which may come after the size is set.
      await expect.poll(async () => {
        const box = (await page.locator('#bell-list').boundingBox())!;
        return box.x >= 8 && box.x + box.width <= width - 8;
      }, `${lang} ${width}`).toBe(true);
      expect(await page.locator('#bell-items').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      if (width === 641) continue; // the tabs share the row there and may push the buttons down
      // The brand, the language, the bell and the account share the first line.
      const [brand, acct] = [(await page.locator('.brand').boundingBox())!, (await page.locator('#acct-btn').boundingBox())!];
      expect(acct.y, `${lang} ${width}`).toBeLessThan(brand.y + brand.height);
      if (lang === 'ko' && (width === 360 || width === 1280)) await shot(page, { path: `out/web/bell-${width}.png` });
    }
    await page.keyboard.press('Escape');
  }
});

test('an empty list and a failed one say so', async ({ page }) => {
  await open(page, []);
  await page.locator('#bell-btn').click();
  await expect(page.locator('.bell-empty')).toHaveText('아직 새로 추가된 게임이 없습니다.');
  await page.unroute('**/api/library/added');
  await open(page, null);
  await page.locator('#bell-btn').click();
  await expect(page.locator('.bell-empty')).toContainText('불러오지 못했습니다');
});
