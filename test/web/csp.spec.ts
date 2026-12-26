import { test, expect, type Page } from '@playwright/test';
import { signIn } from './admin-sign-in';

// The browser enforces the Content-Security-Policy (src/security/csp.js) and reports
// what it refused. A page that loads and is used with nothing refused has every script,
// style, picture and request it needs inside the policy.

/** What the browser refused on this page, as "directive blocked-uri" lines. */
async function watch(page: Page): Promise<string[]> {
  const refused: string[] = [];
  await page.exposeFunction('__cspRefused', (line: string) => { refused.push(line); });
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      (window as unknown as { __cspRefused: (l: string) => void }).__cspRefused(`${e.effectiveDirective} ${e.blockedURI}`);
    });
  });
  return refused;
}

const ADMIN_PAGES = [
  '/admin', '/admin/games', '/admin/games?view=folder', '/admin/incoming', '/admin/upload?kind=patch', '/admin/convert', '/admin/featured',
  '/admin/trash', '/admin/users', '/admin/devices', '/admin/files', '/admin/files?root=homebrew', '/admin/homebrew', '/admin/saves',
  '/admin/integrity', '/admin/titles', '/admin/vita/games', '/admin/logs/downloads', '/admin/logs/clients', '/admin/logs/security',
  '/admin/logs/alerts', '/admin/settings/notifications', '/admin/client', '/admin/settings/server', '/admin/settings/integrations',
  '/admin/settings/login', '/admin/settings/admin', '/admin/settings/automation', '/admin/metadata/review', '/admin/metadata/artwork',
  '/admin/metadata/titles', '/admin/system/requirements', '/admin/chat', '/admin/guide',
];

test('the home page runs with nothing refused, and its dialogs still close from the backdrop only', async ({ page }) => {
  const refused = await watch(page);
  await page.goto('/');
  await expect(page.locator('#acct-btn')).toBeVisible();
  expect(await page.evaluate(() => document.querySelectorAll('[data-keep-click]').length)).toBeGreaterThan(0);
  // A click inside a dialog does not reach its backdrop.
  const reached = await page.evaluate(() => {
    const box = document.querySelector('#modal [data-keep-click]') as HTMLElement;
    let seen = false;
    const note = () => { seen = true; };
    box.parentElement!.addEventListener('click', note);
    box.click();
    box.parentElement!.removeEventListener('click', note);
    return seen;
  });
  expect(reached).toBe(false);
  await page.locator('#acct-btn').click();
  expect(refused).toEqual([]);
});

// Each page is waited on until its requests stop, so the pages are walked in parts: all of them in one test pass its time limit.
const PARTS = 5;
for (let part = 0; part < PARTS; part++) {
  test(`every admin page runs with nothing refused (${part + 1} of ${PARTS})`, async ({ page }) => {
    const refused = await watch(page);
    await signIn(page);
    for (const where of ADMIN_PAGES.filter((_, i) => i % PARTS === part)) {
      await page.goto(where);
      await page.waitForLoadState('networkidle');
    }
    expect(refused).toEqual([]);
  });
}

test('markup that arrives from outside does not run, while the script of the page does', async ({ page }) => {
  const refused = await watch(page);
  await signIn(page);
  await page.goto('/admin/guide');
  await page.waitForLoadState('networkidle');
  expect(refused).toEqual([]);
  await page.evaluate(() => {
    const s = document.createElement('script');
    s.textContent = 'window.__ran = true';
    document.body.append(s);
  });
  expect(await page.evaluate(() => (window as unknown as { __ran?: boolean }).__ran)).toBeUndefined();
  await expect.poll(() => refused).toEqual(['script-src-elem inline']);
});
