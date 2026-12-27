import { test, expect } from '@playwright/test';
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
import { signIn } from './admin-sign-in';

// The browser opens its port window only for a click that still counts as one, which ends a few
// seconds after it. So the port is asked for before anything is loaded, however slow that is.
test('the USB install asks for the port in the click, and a picture comes back after a restart', async ({ page }) => {
  const dir = path.join(process.env.COOK_HOMEBREW_DIR as string, 'usb-firmware');
  fs.mkdirSync(path.join(dir, 'metadata'), { recursive: true });
  const app = Buffer.alloc(4096, 1);
  app[0] = 0xe9;
  fs.writeFileSync(path.join(dir, 'fw.bin'), app);
  fs.writeFileSync(path.join(dir, 'metadata', 'icon.webp'), await sharp({ create: { width: 256, height: 256, channels: 3, background: { r: 200, g: 120, b: 40 } } }).webp().toBuffer());
  fs.writeFileSync(path.join(dir, '.cookingfoil.json'), JSON.stringify({ platform: 'esp32', kind: 'firmware', chip: 'esp32s3', file: 'fw.bin', name: 'USB Firmware', version: '1.0', own_metadata: false }));

  await signIn(page);
  await expect.poll(async () => JSON.stringify(await (await page.request.get('/api/homebrew?platform=esp32')).json()), { timeout: 30000 }).toContain('USB Firmware');
  await page.addInitScript(() => {
    const w = window as unknown as { asked: boolean[] };
    w.asked = [];
    Object.defineProperty(navigator, 'serial', { configurable: true, value: {
      requestPort: async () => {
        w.asked.push(navigator.userActivation.isActive);
        if (!navigator.userActivation.isActive) throw new DOMException('Must be handling a user gesture', 'SecurityError');
        return { getInfo: () => ({}), open: async () => { throw new Error('no board in this test'); }, close: async () => {} };
      },
    } });
  });
  // Slower than the few seconds a click lasts.
  await page.route('**/assets/esp32-flash.js*', async (r) => { await new Promise((d) => setTimeout(d, 6000)); await r.continue(); });
  let down = 2;
  await page.route('**/api/homebrew/*/icon*', (r) => (down-- > 0 ? r.fulfill({ status: 503 }) : r.continue()));
  await page.goto('/#esp32');
  const row = page.locator('[data-tab-panel="esp32"] .xrow', { hasText: 'USB Firmware' });
  await expect(row).toBeVisible();
  await expect.poll(() => row.locator('img').first().evaluate((i: HTMLImageElement) => i.naturalWidth), { timeout: 15000 }).toBeGreaterThan(0);
  expect(down).toBeLessThan(0);
  await row.click();
  await page.locator('#xm-usb').click();
  await expect(page.locator('#xm-flash-box')).toContainText('no board in this test', { timeout: 15000 });
  expect(await page.evaluate(() => (window as unknown as { asked: boolean[] }).asked)).toEqual([true]);
});
