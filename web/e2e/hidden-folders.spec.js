// E2E for #302: the notebook tree hides the folders named in Settings >
// Sidebar > Hidden folders; search and the API still see them.
// Run with: npx playwright test --config web/playwright.config.js e2e/hidden-folders.spec.js
// Requires `make build` (app.js is embedded).

import { test, expect } from '@playwright/test';
import { spawn, execSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 18860;
const BASE = `http://127.0.0.1:${PORT}`;
const SLUG = 'hiddennb';
const ROOT = join(import.meta.dirname, '..', '..');
const BIN = join(ROOT, 'bin/noteroot');
let serverProc = null;
let dataDir = null;

const note = (path) => `${BASE}/n/${SLUG}/note?path=${encodeURIComponent(path)}`;

async function put(path, body) {
  const r = await fetch(note(path), {
    method: 'PUT',
    headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
    body,
  });
  if (!r.ok) throw new Error(`seed ${path}: ${r.status}`);
}

test.beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'nr-e2e-hidden-'));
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
  await put('resources/r.md', '# in resources\n');
  await put('drafts/d.md', '# in drafts\n');
  await put('work/w.md', '# in work\n');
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

async function openApp(page) {
  await page.goto(BASE);
  await page.waitForFunction(() => document.getElementById('notebooks')?.options.length > 0);
  await page.selectOption('#notebooks', SLUG);
  await page.waitForFunction(() => document.getElementById('tree-status')?.textContent !== '');
}

const folderNames = (page) => page.locator('#tree .node.dir .label').allTextContents();

test('#302 resources and drafts are hidden by default; the setting changes the tree and persists', async ({ page }) => {
  await openApp(page);
  let names = await folderNames(page);
  expect(names.join(' ')).toContain('work');
  expect(names.join(' ')).not.toContain('resources');
  expect(names.join(' ')).not.toContain('drafts');

  // The API is unchanged: the hidden folders' notes still exist.
  expect((await fetch(note('drafts/d.md'))).ok).toBe(true);

  await page.click('#settingsbtn');
  const input = page.locator('input[data-setting="hiddenFolders"]');
  await input.scrollIntoViewIfNeeded();
  await input.fill('work');
  await input.press('Tab');
  await page.click('#settings-close');
  await expect.poll(async () => (await folderNames(page)).join(' ')).toContain('resources');
  names = await folderNames(page);
  expect(names.join(' ')).toContain('drafts');
  expect(names.join(' ')).not.toContain('work');

  await page.reload();
  await page.waitForFunction(() => document.getElementById('tree-status')?.textContent !== '');
  expect(await page.evaluate(() => localStorage.getItem('nr.hiddenFolders'))).toBe('work');
});

test('#302 Reset preferences brings the default hiding back', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('nr.hiddenFolders', 'work'));
  await openApp(page);
  expect(await folderNames(page)).toEqual(expect.arrayContaining(['resources', 'drafts']));

  await page.click('#settingsbtn');
  await page.click('#reset-prefs');
  await page.click('#settings-close');
  await expect.poll(() => folderNames(page)).toContain('work');
  const names = await folderNames(page);
  expect(names).not.toContain('resources');
  expect(names).not.toContain('drafts');
});
