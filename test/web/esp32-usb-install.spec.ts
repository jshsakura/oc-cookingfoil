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
  // A board the page has no picture of still gets its card, with the firmware's own icon.
  const card = page.locator('#esp32-boards .board', { hasText: 'USB Firmware' });
  await expect(card).toBeVisible();
  await expect.poll(() => card.locator('img').first().evaluate((i: HTMLImageElement) => i.naturalWidth), { timeout: 15000 }).toBeGreaterThan(0);
  expect(down).toBeLessThan(0);
  await card.locator('.client-get').click();
  await expect(card.locator('.esp-flash')).toContainText('no board in this test', { timeout: 15000 });
  expect(await page.evaluate(() => (window as unknown as { asked: boolean[] }).asked)).toEqual([true]);
});

const file = (id: string, path: string) => ({ path, role: 'app', size: 4096, sha256: 'a'.repeat(64), url: `/api/homebrew/${id}/file?path=${path}` });
const app = (id: string, kind: string, name: string, more = {}) => ({ id, install_type: 'esp32', platform: 'esp32', kind, name, size: 4096, icon_url: null, author: 'Someone', files: [file(id, 'a.bin')], download_url: `/api/homebrew/${id}/download`, released_at: '2026-11-01T00:00:00Z', ...more });
const APPS = [
  app('m-000000000001', 'firmware', 'OS round', { chip: 'esp32s3', board: 'ws-amoled-175c', version: '0.2.0', flash: { partitions: { offset: '0x8000', '16mb': { file: 'p16.bin' }, '32mb': { file: 'p32.bin' } } } }),
  app('m-000000000002', 'firmware', 'OS tablet', { chip: 'esp32p4', board: 'ws-p4-lcd-7b', version: '0.2.1', flash: { partitions: { offset: '0x8000', '32mb': { file: 'p32.bin' } } } }),
  app('m-000000000003', 'foil', 'A Game'), app('m-000000000004', 'wasm', 'A Cart'),
  app('m-000000000005', 'music', 'First Song', { released_at: '2026-11-03T00:00:00Z' }), app('m-000000000006', 'music', 'Second Song', { released_at: '2026-11-02T00:00:00Z' }),
];
// Half a second of silence.
const WAV = (() => { const n = 4000, b = Buffer.alloc(44 + n, 128); b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(n, 40); return b; })();

test('ESP32 opens on a card for each board, and its games and records have views of their own', async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('cookingfoil:lang', 'ko'); } catch { /* none */ } });
  await signIn(page);
  await page.route('**/api/homebrew?*', (r) => r.fulfill({ json: { homebrew: new URL(r.request().url()).searchParams.get('platform') === 'esp32' ? APPS : [] } }));
  const heard: string[] = [];
  await page.route('**/api/homebrew/m-*/download', (r) => { heard.push(r.request().url().split('/').at(-2)!); return r.fulfill({ contentType: 'audio/wav', body: WAV }); });
  await page.goto('/#esp32');
  await expect(page.locator('#subtabs [data-view]')).toHaveText(['펌웨어', '미리보기', '게임', '음악']);
  await expect(page.locator('#esp32-boards .board-text b')).toHaveText(['ESP32-P4 7\u2033', 'ESP32-S3 1.75', 'ESP32-S3 1.75C']);
  await expect(page.locator('#esp32-boards .board-ver')).toContainText(['0.2.1', '0.2.0', '0.2.0']);
  await expect(page.locator('#esp32-stat-games')).toHaveText('2');
  await page.locator('#esp32-stats [data-view="esp32-games"]').click();
  await expect(page).toHaveURL(/#esp32-games$/);
  await expect(page.locator('#esp32-games-list .name')).toHaveText(['A Cart', 'A Game']);
  await page.locator('#subtabs [data-view="esp32-home"]').click();
  await expect(page.locator('#esp32-rows .lp')).toHaveCount(2);

  await page.locator('#subtabs [data-view="esp32-music"]').click();
  const records = page.locator('#esp32-music-list .lp');
  await expect(records.locator('.lp-info b')).toHaveText(['First Song', 'Second Song']);
  await records.first().locator('.lp-play').click();
  // One at a time: the next record turns when the first one ends, and the last one stops.
  await expect(records.nth(1)).toHaveClass(/playing/);
  await expect(records.first()).not.toHaveClass(/playing/);
  await expect(page.locator('.lp.on')).toHaveCount(0);
  expect([...new Set(heard)]).toEqual(['m-000000000005', 'm-000000000006']);
  await records.first().locator('.lp-info').click();
  await expect(page.locator('#xmodal')).toContainText('First Song');
});
