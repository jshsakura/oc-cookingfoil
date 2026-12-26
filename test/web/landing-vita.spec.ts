import { test, expect } from '@playwright/test';

// The page splits by platform like the clients: Switch, PS Vita and retro on top, each with its own views.
// PS Vita reads what the account's Vita reads: its backed-up games and saves, and the Vita homebrew and plugins.
const GAMES = [
  { id: 'PCSE00001', platform: 'vita', title: 'Vita Game', region: 'US', version: '01.05', bytes: 1048576, updatedAt: Date.UTC(2026, 10, 1), units: ['app:PCSE00001', 'savedata:PCSE00001'], icon: null, cover: null },
  { id: 'ULUS10041', platform: 'psp', title: 'PSP Game', region: 'US', version: '1.01', bytes: 2048, updatedAt: Date.UTC(2026, 10, 2), units: ['psp-game:ULUS10041'], icon: null, cover: null },
];
const APPS = [
  { id: 'm-aaaaaaaaaaaa', install_type: 'vpk', name: 'Vita App', display_version: '1.2', version: '01.02', title_id: 'VAPP00001', size: 4096, icon_url: null, description: 'An app.\nIn two lines.', author: 'Someone', release_notes: 'Fixed.', download_url: '/api/homebrew/m-aaaaaaaaaaaa/download' },
  { id: 'm-bbbbbbbbbbbb', install_type: 'plugin', name: 'Vita Plugin', display_version: 'v2.0', sections: ['*main'], size: 2048, install_path: 'ur0:tai/plugin.suprx', source_url: 'https://github.com/example/plugin', icon_url: null, description: 'A plugin.', download_url: '/api/homebrew/m-bbbbbbbbbbbb/download' },
];

test('the top tabs are Switch, PS Vita and retro, and PS Vita lists what the account\'s Vita gets', async ({ page }) => {
  const asked: string[] = [];
  await page.route('**/api/backups/games?platform=vita', (r) => { asked.push('games'); return r.fulfill({ json: { games: GAMES } }); });
  await page.route('**/api/homebrew?*', (r) => {
    const vita = new URL(r.request().url()).searchParams.get('platform') === 'vita';
    if (vita) asked.push('apps');
    return r.fulfill({ json: { homebrew: vita ? APPS : [] } });
  });
  await page.addInitScript(() => { try { localStorage.setItem('cookingfoil:lang', 'ko'); } catch { /* none */ } });
  await page.goto('/');
  await expect(page.locator('.tabs [data-tab]:visible')).toHaveText(['Switch', 'PS Vita', '레트로']);
  await expect(page.locator('.tabs [data-tab]:visible .tab-ico')).toHaveCount(3);
  await page.route('**/api/client/latest?platform=vita', (r) => r.fulfill({ json: { version: '00.32', size: 4782027, sha256: 'a'.repeat(64), url: '/api/client/cookingfoil.vpk' } }));
  await page.locator('.tabs [data-tab="vita"]').click();
  // As on the Switch's tab: the app's download, the counts and the games themselves on the page the tab opens.
  await expect(page).toHaveURL(/#vita$/);
  await expect(page.locator('#subtabs [data-view]')).toHaveText(['게임', '세이브', '홈브류', '플러그인']);
  await expect(page.locator('#vita-stat-games')).toHaveText('1');
  await expect(page.locator('#vita-client-meta')).toContainText('00.32');
  await expect(page.locator('#vita-games-list .game .name')).toHaveText(['Vita Game']);
  await expect(page.locator('#vita-games-list .game .pill')).toHaveCount(0);
  await page.locator('#subtabs [data-view="vita-saves"]').click();
  await expect(page.locator('#vita-saves-list .xname')).toHaveText(['Vita Game']);
  await page.locator('#subtabs [data-view="vita-homebrew"]').click();
  await expect(page.locator('#vita-homebrew-list .xname')).toHaveText(['Vita App']);
  await page.locator('#subtabs [data-view="vita-plugins"]').click();
  await expect(page.locator('#vita-plugins-list .xmeta')).toHaveText('v2.0 · *main · 2.00 KB');
  expect(asked).toEqual(['games', 'apps']);
});

test('the menu is the same before and after the lists load: every tab has its name from the first paint and the sub-tabs do not change', async ({ page }) => {
  // Hold every list back, then read the menu, let them through and read it again.
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  await page.route('**/api/backups/games?platform=vita', async (r) => { await gate; await r.fulfill({ status: 404, json: { code: 'backups-off' } }); });
  await page.route('**/api/homebrew?*', async (r) => { await gate; await r.fulfill({ json: { homebrew: [] } }); });
  await page.route('**/api/vita/library', async (r) => { await gate; await r.fulfill({ json: { success: true, data: { games: [] }, error: null, meta: { total: 0 } } }); });
  await page.addInitScript(() => { try { localStorage.setItem('cookingfoil:lang', 'ko'); } catch { /* none */ } });
  await page.goto('/#vita-home');
  const menu = async () => ({
    tabs: await page.locator('.tabs [data-tab]:visible').allInnerTexts(),
    sub: await page.locator('#subtabs [data-view]').allInnerTexts(),
    boxes: await page.locator('.tabs [data-tab]:visible, #subtabs [data-view]').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width)]; })),
  });
  await expect(page.locator('.tabs [data-tab]:visible')).toHaveText(['Switch', 'PS Vita', '레트로']);
  const before = await menu();
  expect(before.sub).toEqual(['게임', '세이브', '홈브류', '플러그인']);
  expect(await page.locator('.menu-skel, .tabs .sk, #subtabs .sk').count()).toBe(0);
  release();
  await expect(page.locator('#vita-stat-games')).not.toHaveClass(/sk/);
  expect(await menu()).toEqual(before);
});

test('an account with nothing on the Vita still has the tab, and its views say so', async ({ page }) => {
  await page.route('**/api/backups/games?platform=vita', (r) => r.fulfill({ status: 404, json: { code: 'backups-off' } }));
  await page.route('**/api/homebrew?*', (r) => r.fulfill({ json: { homebrew: [] } }));
  await page.addInitScript(() => { try { localStorage.setItem('cookingfoil:lang', 'ko'); } catch { /* none */ } });
  await page.goto('/#vita');
  await expect(page.locator('.tabs [data-tab="vita"]')).toBeVisible();
  await expect(page.locator('.tabs [data-tab="vita"]')).toHaveClass(/active/);
  await expect(page.locator('#vita-games-empty')).toBeVisible();
  await expect(page.locator('#vita-games-count')).toHaveText('0');
});

test('PS Vita games lists the library first, and a backed-up game the library already has only once', async ({ page }) => {
  const LIBRARY = [
    { id: 'PCSE00001', name: 'Vita Game', version: '01.00', patch_version: '01.05', region: 'US', size: 3145728, icon_url: null, dlc_count: 0, files: [] },
    { id: 'PCSE00002', name: 'Library Only', version: '01.00', patch_version: null, region: 'EU', size: 1024, icon_url: null, dlc_count: 0, files: [] },
  ];
  await page.route('**/api/backups/games?platform=vita', (r) => r.fulfill({ json: { games: GAMES } }));
  await page.route('**/api/vita/library', (r) => r.fulfill({ json: { success: true, data: { games: LIBRARY }, error: null, meta: { total: 2 } } }));
  await page.route('**/api/homebrew?*', (r) => r.fulfill({ json: { homebrew: [] } }));
  await page.addInitScript(() => { try { localStorage.setItem('cookingfoil:lang', 'ko'); } catch { /* none */ } });
  await page.goto('/#vita');
  await page.locator('#vita-games-sort').selectOption('name');
  await expect(page.locator('#vita-games-list .game .name')).toHaveText(['Library Only', 'Vita Game']);
  await expect(page.locator('#vita-games-list .game').last().locator('.pill')).toHaveText(['업데이트']);
  await expect(page.locator('#vita-games-list .game').last().locator('.size-badge')).toHaveText('3.00 MB');
});

test('a library that failed to load is asked for again when the tab opens again, not remembered as empty', async ({ page }) => {
  let asked = 0;
  const LIBRARY = [{ id: 'PCSE00002', name: 'Library Only', version: '01.00', patch_version: null, region: 'EU', size: 1024, icon_url: null, dlc_count: 0, files: [] }];
  await page.route('**/api/backups/games?platform=vita', (r) => r.fulfill({ json: { games: [] } }));
  await page.route('**/api/vita/library', (r) => (++asked === 1 ? r.fulfill({ status: 503, json: {} }) : r.fulfill({ json: { success: true, data: { games: LIBRARY }, error: null, meta: { total: 1 } } })));
  await page.route('**/api/homebrew?*', (r) => r.fulfill({ json: { homebrew: [] } }));
  await page.goto('/#vita');
  await expect(page.locator('#vita-games-empty')).toBeVisible();
  await page.evaluate(() => { location.hash = '#vita-saves'; });
  await expect(page.locator('#vita-games-list')).toBeHidden();
  await page.evaluate(() => { location.hash = '#vita'; });
  await expect(page.locator('#vita-games-list .game .name')).toHaveText(['Library Only']);
});

test('the Vita games page counts, sorts, pages and opens a game as the Switch page does', async ({ page }) => {
  const LIBRARY = Array.from({ length: 60 }, (_, i) => {
    const id = `PCSE${String(i + 1).padStart(5, '0')}`;
    const url = `/api/vita/library/${id}`;
    const patch = i === 59;
    return { id, name: `Game ${String(i + 1).padStart(2, '0')}`, version: '01.00', patch_version: patch ? '01.05' : null, region: 'KR', size: 1048576 * (i === 4 ? 9 : 1), icon_url: null, dlc_count: patch ? 2 : 0, added_at: 1700000000 + i,
      files: [{ kind: 'app', name: 'a.vpk', size: 1048576, url: url + '/app' }, ...(patch ? [{ kind: 'patch', name: 'p.zip', size: 2097152, url: url + '/patch' }] : [])] };
  });
  await page.route('**/api/backups/games?platform=vita', (r) => r.fulfill({ json: { games: [] } }));
  await page.route('**/api/vita/library', (r) => r.fulfill({ json: { success: true, data: { games: LIBRARY }, error: null, meta: { total: 60 } } }));
  await page.route('**/api/vita/library/PCSE00060', (r) => r.fulfill({ json: { success: true, data: { game: { ...LIBRARY[59], description: 'What it is about.', screenshots: [] } }, error: null } }));
  await page.route('**/api/client/latest?platform=vita', (r) => r.fulfill({ status: 404, json: {} }));
  await page.addInitScript(() => { try { localStorage.setItem('cookingfoil:lang', 'ko'); } catch { /* none */ } });
  // The address of the page that was only counts before still opens the games.
  await page.goto('/#vita-home');
  await expect(page.locator('#vita-stat-games')).toHaveText('60');
  await expect(page.locator('#vita-stat-updates')).toHaveText('1');
  await expect(page.locator('#vita-stat-dlc')).toHaveText('2');
  await expect(page.locator('#vita-stat-size-sub')).toHaveText('파일 61개');

  const names = page.locator('#vita-games-list .game .name');
  await expect(names.first()).toHaveText('Game 60');
  const perPage = await names.count();
  expect(perPage).toBeLessThan(60);
  await page.locator('#vita-games-pager .pager-btn.next').click();
  await expect(names.first()).toHaveText(`Game ${60 - perPage}`);
  await page.locator('#vita-games-sort').selectOption('size');
  await expect(names.first()).toHaveText('Game 05');
  await page.locator('#vita-games-search').fill('game 60');
  await expect(names).toHaveText(['Game 60']);

  await page.locator('#vita-games-list .game').click();
  await expect(page.locator('#xm-title')).toHaveText('Game 60');
  await expect(page.locator('#xm-desc')).toHaveText('What it is about.');
  await expect(page.locator('#xm-meta')).toContainText('한국');
  await expect(page.locator('#xm-download')).toHaveAttribute('href', '/api/vita/library/PCSE00060/app');
  await expect(page.locator('#xm-sections .xitem a')).toHaveAttribute('href', '/api/vita/library/PCSE00060/patch');
});

test('a sort picked before the Vita games arrive shows no empty list, and holds once they do', async ({ page }) => {
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  const row = (id: string, name: string, size: number) => ({ id, name, version: '01.00', patch_version: null, region: 'US', size, icon_url: null, dlc_count: 0, added_at: 1700000000 - size, files: [] });
  await page.route('**/api/backups/games?platform=vita', (r) => r.fulfill({ json: { games: [{ ...GAMES[0], id: 'PCSH00009', title: 'Backed Up', region: 'ASIA', bytes: 1 }] } }));
  await page.route('**/api/vita/library', async (r) => { await gate; await r.fulfill({ json: { success: true, data: { games: [row('PCSE00001', 'Small', 10), row('PCSE00002', 'Large', 20)] }, error: null, meta: { total: 2 } } }); });
  await page.addInitScript(() => { try { localStorage.setItem('cookingfoil:lang', 'ko'); } catch { /* none */ } });
  await page.goto('/#vita');
  await page.locator('#vita-games-sort').selectOption('size');
  await expect(page.locator('#vita-games-empty')).toBeHidden();
  await expect(page.locator('#vita-games-list')).toHaveAttribute('aria-busy', 'true');
  release();
  await expect(page.locator('#vita-games-list .game .name')).toHaveText(['Large', 'Small', 'Backed Up']);
  await page.locator('#vita-games-list .game').last().click();
  await expect(page.locator('#xm-meta')).toContainText('아시아');
  await expect(page.locator('#xm-download')).toBeHidden();
});

test('the Vita stats draw the library and its store facts, and each other view opens from its count', async ({ page }) => {
  const game = (n: number, more: object) => ({ id: `PCSE0000${n}`, name: `Game ${n}`, version: '01.00', patch_version: null, region: 'KR', size: 1048576 * n, icon_url: null, dlc_count: 0, added_at: Math.floor(Date.now() / 1000), release_date: 20150102,
    publisher: 'Pub <b>', genres: ['RPG'], files: [{ kind: 'app', name: 'a.vpk', size: 1048576 * n, url: '/x' }], ...more });
  await page.route('**/api/backups/games?platform=vita', (r) => r.fulfill({ json: { games: GAMES } }));
  await page.route('**/api/vita/library', (r) => r.fulfill({ json: { success: true, data: { games: [game(1, {}), game(2, { release_date: 20130405, region: 'US', dlc_count: 3 }), game(3, { release_date: null, publisher: null, genres: null })] }, error: null, meta: { total: 3 } } }));
  await page.route('**/api/homebrew?platform=vita**', (r) => r.fulfill({ json: { homebrew: [{ name: 'App', install_type: 'vpk', size: 1 }, { name: 'Plug', install_type: 'plugin' }] } }));
  await page.addInitScript(() => { try { localStorage.setItem('cookingfoil:lang', 'ko'); } catch { /* none */ } });
  await page.goto('/#vita');
  const card = (title: string) => page.locator('#vita-charts .chart', { has: page.locator('h4 span', { hasText: title }) });
  await expect(page.locator('#vita-charts .chart h4 span:first-child')).toHaveText(['구성', '용량', '최근 12개월 추가', '장르', '지역', '출시일', '퍼블리셔', '용량 큰순']);
  await expect(card('구성').locator('.total')).toHaveText('총 6');
  await expect(card('지역').locator('.hbar').first()).toContainText('한국');
  await expect(card('출시일').locator('.col-x span')).toHaveText(['13', '14', '15']);
  await expect(card('퍼블리셔').locator('.hbar')).toHaveText(['Pub <b>2']);
  await expect(card('용량 큰순').locator('.hbar span').first()).toHaveText('Game 3');
  await page.locator('#vita-games-sort').selectOption('release');
  await expect(page.locator('#vita-games-list .game .name').first()).toHaveText('Game 1');
  await expect(page.locator('#vita-stat-homebrew')).toHaveText('1');
  await expect(page.locator('#vita-stat-plugins')).toHaveText('1');
  await page.locator('#vita-stats [data-view="vita-homebrew"]').click();
  await expect(page.locator('#vita-homebrew-list')).toContainText('App');
});

test('a Vita app and a plugin open in the same window as a Switch app, with what they are and their download', async ({ page }) => {
  await page.route('**/api/homebrew?platform=vita**', (r) => r.fulfill({ json: { homebrew: APPS } }));
  await page.addInitScript(() => { try { localStorage.setItem('cookingfoil:lang', 'ko'); } catch { /* none */ } });
  await page.goto('/#vita-homebrew');
  await page.locator('#vita-homebrew-list .xrow').click();
  await expect(page.locator('#xm-desc')).toHaveText('An app. In two lines.');
  await expect(page.locator('#xm-pills')).toContainText('홈브류');
  await expect(page.locator('#xm-meta')).toContainText('VAPP00001');
  await expect(page.locator('#xm-sections')).toContainText('Fixed.');
  await expect(page.locator('#xm-download')).toHaveAttribute('href', '/api/homebrew/m-aaaaaaaaaaaa/download');
  await page.keyboard.press('Escape');
  await page.locator('#subtabs [data-view="vita-plugins"]').click();
  await page.locator('#vita-plugins-list .xrow').click();
  await expect(page.locator('#xm-where')).toContainText('ur0:tai/plugin.suprx');
  await expect(page.locator('#xm-source a')).toHaveAttribute('href', 'https://github.com/example/plugin');
  await expect(page.locator('#xm-download')).toHaveAttribute('href', '/api/homebrew/m-bbbbbbbbbbbb/download');
});

test('Vita homebrew that failed to load is asked for again, and its count is no zero', async ({ page }) => {
  let fail = true;
  await page.route('**/api/homebrew?platform=vita**', (r) => (fail ? r.fulfill({ status: 500, json: {} }) : r.fulfill({ json: { homebrew: APPS } })));
  await page.goto('/#vita');
  await expect(page.locator('#vita-stat-homebrew')).toHaveText('—');
  await expect(page.locator('#vita-stat-homebrew')).not.toHaveClass(/sk/);
  fail = false;
  await page.locator('#subtabs [data-view="vita-homebrew"]').click();
  await expect(page.locator('#vita-homebrew-list .xname')).toHaveText(['Vita App']);
});
