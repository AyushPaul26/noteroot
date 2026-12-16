// E2E: installable PWA (#294) against the real server and service worker —
// the manifest is served and valid, the service worker controls the page,
// after one online visit a reload with the network off boots the shell and
// opens a note seen before (desktop and mobile viewport), an unknown route
// offline gets the shell, and the install entry follows a simulated
// `beforeinstallprompt`.
// Run with: npx playwright test e2e/pwa.spec.js (from web/)
// Requires `make build` (the service worker and app.js are embedded).

import { test, expect } from '@playwright/test';
import { spawn, execSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 18830;
const BASE = `http://127.0.0.1:${PORT}`;
const SLUG = 'pwanb';
const ROOT = join(import.meta.dirname, '..', '..');
const BIN = join(ROOT, 'bin/noteroot');
let serverProc = null;
let dataDir = null;

test.beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'nr-e2e-pwa-'));
  execSync(`NOTEROOT_DATA_DIR=${dataDir} ${join(ROOT, 'scripts/new-notebook.sh')} ${SLUG}`, { cwd: ROOT });
  serverProc = spawn(BIN, [], {
    env: {
      ...process.env,
      NOTEROOT_DATA_DIR: dataDir,
      NOTEROOT_LISTEN: `127.0.0.1:${PORT}`,
      NOTEROOT_AUTH_MODE: 'none',
    },
    stdio: 'ignore',
  });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('server start timeout')), 15000);
    const poll = setInterval(async () => {
      try {
        if ((await fetch(`${BASE}/healthz`)).ok) {
          clearInterval(poll);
          clearTimeout(timeout);
          resolve();
        }
      } catch { /* not ready */ }
    }, 200);
  });
  const r = await fetch(`${BASE}/n/${SLUG}/note?path=${encodeURIComponent('seen.md')}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
    body: '# Seen\n\nOpened while online for the PWA test.\n',
  });
  if (!r.ok) throw new Error(`seed: ${r.status}`);
});

test.afterAll(async () => {
  if (serverProc) serverProc.kill();
  if (dataDir) rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('nr.editorPref', 'textarea');
    localStorage.setItem('nr.helpSeen', '1');
  });
});

async function waitForTree(page) {
  await page.waitForFunction(() => document.getElementById('notebooks')?.options.length > 0);
  await page.selectOption('#notebooks', SLUG);
  await page.waitForFunction(() => document.getElementById('tree-status')?.textContent !== '');
}

// A page's first load is not controlled by the worker it registers, so
// load once, wait for the worker, and reload while still online.
async function openApp(page) {
  await page.goto(BASE);
  await waitForTree(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await waitForTree(page);
}

async function openSeenNote(page) {
  // The sidebar is a drawer on a phone and open by default on a desktop.
  const node = page.locator('#tree [data-path="seen.md"]');
  await node.waitFor({ state: 'attached' });
  if (!(await node.isVisible())) await page.click('#treebtn');
  await node.click();
  await expect(page.locator('#note')).toContainText('Opened while online');
}

test.describe.configure({ mode: 'serial' });

test('the manifest is served and valid, and the service worker controls the page', async ({ page }) => {
  await openApp(page);
  const href = await page.locator('link[rel="manifest"]').getAttribute('href');
  const res = await page.request.get(new URL(href, BASE).toString());
  expect(res.ok()).toBe(true);
  expect(res.headers()['content-type']).toContain('json');
  const manifest = await res.json();
  expect(manifest.display).toBe('standalone');
  expect(manifest.start_url).toBe('/');
  for (const icon of manifest.icons) {
    const r = await page.request.get(new URL(icon.src, BASE).toString());
    expect(r.ok(), icon.src).toBe(true);
  }
  expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  // Everything precached at install is in the static cache.
  const cached = await page.evaluate(async () => (await (await caches.open((await caches.keys()).find((k) => k.startsWith('noteroot-static-v8-')))).keys()).map((r) => new URL(r.url).pathname));
  expect(cached).toEqual(expect.arrayContaining(['/', '/app.js', '/manifest.json', '/icons/icon-192.png', '/icons/apple-touch-icon.png', '/lib/install.js', '/plugins/index.js', '/plugins/calendar/plugin.js', '/plugins/pomodoro/plugin.js']));
});

for (const [name, viewport] of [['desktop', { width: 1280, height: 800 }], ['mobile', { width: 400, height: 800 }]]) {
  test.describe(`${name} viewport`, () => {
    test.use({ viewport });

    test('after one online visit, a reload with the network off boots the shell and a seen note', async ({ page, context }) => {
      await openApp(page);
      await openSeenNote(page);
      // The note's offline copy is written by the worker; wait for it.
      await page.waitForFunction(async () => (await (await caches.open('noteroot-offline-v1')).keys()).some((r) => r.url.includes('seen.md')));

      await context.setOffline(true);
      await page.reload();
      await waitForTree(page);
      await openSeenNote(page);
      await expect(page.locator('#netstatus')).toContainText('Offline');
      await context.setOffline(false);
    });
  });
}

test('offline, an unknown route opens the cached shell instead of a browser error page', async ({ page, context }) => {
  await openApp(page);
  await context.setOffline(true);
  const res = await page.goto(`${BASE}/some/deep/link`);
  expect(res.status()).toBe(200);
  await expect(page.locator('#brand')).toBeVisible();
  await context.setOffline(false);
});

test('the install entry stays hidden until beforeinstallprompt, then installs once', async ({ page }) => {
  await openApp(page);
  await page.click('#settingsbtn');
  await page.click('#settings-modal .settings-nav button[data-target="set-offline"]');
  await expect(page.locator('#install-row')).toBeHidden();

  await page.evaluate(() => {
    const ev = new Event('beforeinstallprompt', { cancelable: true });
    window.__promptCalls = 0;
    ev.prompt = async () => { window.__promptCalls += 1; };
    ev.userChoice = Promise.resolve({ outcome: 'accepted' });
    window.dispatchEvent(ev);
  });
  await expect(page.locator('#install-app')).toBeVisible();
  await page.click('#install-app');
  await expect(page.locator('#install-row')).toBeHidden();
  expect(await page.evaluate(() => window.__promptCalls)).toBe(1);
});

test('a second worker version waits, then takes over and offers a reload without reloading by itself (#160)', async ({ page }) => {
  await openApp(page);
  // Registering the same worker under another script URL (same scope) is a new
  // version for the browser: it installs next to the controlling one and waits.
  // (Playwright cannot rewrite the worker's own update fetch.)
  await page.evaluate(() => {
    window.__sameDocument = true;
    window.__updateWaiting = [];
    window.addEventListener('nr:update-waiting', (e) => window.__updateWaiting.push(e.detail));
  });
  await expect(page.locator('#update-banner')).toBeHidden();
  const before = await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.active.scriptURL));
  await page.evaluate(() => navigator.serviceWorker.register('/sw.js?v=2'));
  // The updater posts SKIP_WAITING (no replay is running), so the new worker takes over.
  await expect(page.locator('#update-banner')).toBeVisible();
  await expect(page.locator('#update-banner')).toContainText('A new version is ready. Reload to use it.');
  expect(await page.evaluate(() => window.__updateWaiting)).toEqual([{ replaying: false }]);
  // No automatic reload: the same document is still here.
  expect(await page.evaluate(() => window.__sameDocument)).toBe(true);
  expect(before).toContain('/sw.js');
  // Dismiss hides it; the app still works on its old assets.
  await page.click('#update-banner [data-update-dismiss]');
  await expect(page.locator('#update-banner')).toBeHidden();
  await expect(page.locator('#brand')).toBeVisible();
  // Reload picks up the new worker and no notice comes back (no reload loop).
  await page.reload();
  await waitForTree(page);
  await expect(page.locator('#update-banner')).toBeHidden();
});

test('an enabled plugin loads and mounts with the network off after one online visit (#180)', async ({ page, context }) => {
  await page.addInitScript((slug) => {
    localStorage.setItem(`noteroot_uiplugins_${slug}`, JSON.stringify({ calendar: true }));
  }, SLUG);
  await openApp(page);
  await expect(page.locator('#cal-toggle')).toBeVisible();
  const caches = await page.evaluate(() => caches.keys());
  expect(caches.filter((k) => k.startsWith('noteroot-static-'))).toHaveLength(1);

  await context.setOffline(true);
  await page.reload();
  await waitForTree(page);
  await expect(page.locator('#cal-toggle')).toBeVisible();
  await expect(page.locator('#cal-widget')).toHaveCount(1);
  await context.setOffline(false);
});
