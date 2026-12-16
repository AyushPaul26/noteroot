// E2E for the phone sheets (ADR 0011): the notebook tree and the note panel's
// contents are the main view; the other sections are views on a bottom dock.
// Run with: npx playwright test --config web/playwright.config.js e2e/mobile-dock.spec.js
// Requires `make build`.

import { test, expect } from '@playwright/test';
import { spawn, execSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 18670;
const BASE = `http://127.0.0.1:${PORT}`;
const SLUG = 'dockuinb';
const ROOT = join(import.meta.dirname, '..', '..');
const MOBILE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };
const SHOTS = process.env.DOCK_SHOTS || '';
let serverProc = null;
let dataDir = null;

async function put(path, body) {
  const r = await fetch(`${BASE}/n/${SLUG}/note?path=${encodeURIComponent(path)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
    body,
  });
  if (!r.ok) throw new Error(`seed ${path}: ${r.status}`);
}

test.beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'nr-e2e-dock-'));
  execSync(`NOTEROOT_DATA_DIR=${dataDir} ${join(ROOT, 'scripts/new-notebook.sh')} ${SLUG}`, { cwd: ROOT });
  serverProc = spawn(join(ROOT, 'bin/noteroot'), [], {
    env: { ...process.env, NOTEROOT_DATA_DIR: dataDir, NOTEROOT_LISTEN: `127.0.0.1:${PORT}`, NOTEROOT_AUTH_MODE: 'none' },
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
  for (let i = 1; i <= 30; i += 1) await put(`projects/note-${String(i).padStart(2, '0')}.md`, `# Note ${i}\n`);
  await put('guide.md', '---\ntags: [alpha, beta]\nurl: https://example.com/guide\n---\n# Guide\n\n## Setup\n\ntext\n\n## Usage\n\n[[projects/note-01]]\n\n### Details\n\nmore\n');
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

async function openApp(page, viewport) {
  await page.setViewportSize(viewport);
  await page.goto(BASE);
  await page.waitForFunction(() => document.getElementById('notebooks')?.options.length > 0);
  await page.selectOption('#notebooks', SLUG);
  await page.waitForFunction(() => document.getElementById('tree-status')?.textContent !== '');
}

async function openDrawer(page) {
  if (!(await page.evaluate(() => document.body.classList.contains('tree-open')))) await page.click('#treebtn');
  await expect.poll(async () => (await page.locator('#sidebar').boundingBox()).x).toBe(0);
}

async function shot(page, name) {
  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: join(SHOTS, `${name}.png`) });
  }
}

const tab = (page, sheet, id) => page.locator(`${sheet} .dock-tab[data-dock-view="${id}"]`);

test('phone sidebar: the tree owns the sheet and the sections sit on the dock', async ({ page }) => {
  await openApp(page, MOBILE);
  await openDrawer(page);
  const sidebar = await page.locator('#sidebar').boundingBox();
  const tree = await page.locator('#tree').boundingBox();
  expect(tree.height).toBeGreaterThan(sidebar.height * 0.5);
  await expect(page.locator('#sidebar .dock')).toBeVisible();
  const dock = await page.locator('#sidebar .dock').boundingBox();
  expect(Math.round(dock.y + dock.height)).toBe(Math.round(sidebar.y + sidebar.height));
  expect(dock.height).toBeGreaterThanOrEqual(56);
  await expect(tab(page, '#sidebar', 'notes')).toHaveAttribute('aria-selected', 'true');
  await expect(tab(page, '#sidebar', 'trash')).toBeVisible();
  await shot(page, 'sidebar-notes');
});

test('phone sidebar: Tags is a full view and Notes brings the tree back', async ({ page }) => {
  await openApp(page, MOBILE);
  await openDrawer(page);
  await expect(tab(page, '#sidebar', 'tags')).toBeVisible();
  await tab(page, '#sidebar', 'tags').click();
  await expect(page.locator('#tags-section')).toBeVisible();
  await expect(page.locator('#tree')).toBeHidden();
  await expect(page.locator('#tags-list')).toBeVisible();
  const sidebar = await page.locator('#sidebar').boundingBox();
  const section = await page.locator('#tags-section').boundingBox();
  expect(section.height).toBeGreaterThan(sidebar.height * 0.5);
  await shot(page, 'sidebar-tags');
  await tab(page, '#sidebar', 'trash').click();
  await expect(page.locator('#trash-section')).toBeVisible();
  await expect(page.locator('#tags-section')).toBeHidden();
  await shot(page, 'sidebar-trash');
  await tab(page, '#sidebar', 'notes').click();
  await expect(page.locator('#tree')).toBeVisible();
  await expect(page.locator('#trash-section')).toBeHidden();
});

test('phone sidebar: the tabs can be reached with the arrow keys', async ({ page }) => {
  await openApp(page, MOBILE);
  await openDrawer(page);
  await tab(page, '#sidebar', 'notes').focus();
  await page.keyboard.press('ArrowRight');
  await expect(tab(page, '#sidebar', 'notes')).toHaveAttribute('aria-selected', 'false');
  const selected = await page.locator('#sidebar .dock-tab[aria-selected="true"]').getAttribute('data-dock-view');
  expect(selected).not.toBe('notes');
  await page.keyboard.press('Home');
  await expect(tab(page, '#sidebar', 'notes')).toHaveAttribute('aria-selected', 'true');
});

test('desktop: no dock and every section is where it was', async ({ page }) => {
  await openApp(page, DESKTOP);
  await expect(page.locator('#sidebar .dock')).toBeHidden();
  await expect(page.locator('#tree')).toBeVisible();
  await expect(page.locator('#trash-section')).toBeVisible();
  await expect(page.locator('#tags-section')).toBeVisible();
});

test('phone note panel: contents first, links, tags and info on the dock', async ({ page }) => {
  await openApp(page, MOBILE);
  await openDrawer(page);
  await page.locator('#tree [data-path="guide.md"]').first().click({ force: true });
  await expect(page.locator('#note')).toContainText('Usage');
  await page.evaluate(() => document.getElementById('readpanebtn').click());
  await expect(page.locator('#readpane')).toBeVisible();
  const pane = await page.locator('#readpane').boundingBox();
  expect(pane.width).toBe(MOBILE.width);
  await expect(page.locator('#rp-toc')).toBeVisible();
  await expect(page.locator('#rp-tags')).toBeHidden();
  await expect(page.locator('#readpane .dock')).toBeVisible();
  const dock = await page.locator('#readpane .dock').boundingBox();
  expect(Math.round(dock.y + dock.height)).toBe(Math.round(pane.y + pane.height));
  await shot(page, 'panel-contents');
  await tab(page, '#readpane', 'tags').click();
  await expect(page.locator('#rp-tags')).toBeVisible();
  await expect(page.locator('#rp-toc')).toBeHidden();
  await tab(page, '#readpane', 'info').click();
  await expect(page.locator('#rp-source')).toBeVisible();
  await shot(page, 'panel-info');
  await tab(page, '#readpane', 'contents').click();
  await expect(page.locator('#rp-toc')).toBeVisible();
});

test('resizing between phone and desktop switches the dock on and off and keeps the tree', async ({ page }) => {
  await openApp(page, MOBILE);
  await openDrawer(page);
  await tab(page, '#sidebar', 'trash').click();
  await expect(page.locator('#tree')).toBeHidden();
  await page.setViewportSize(DESKTOP);
  await expect(page.locator('#sidebar .dock')).toBeHidden();
  await expect(page.locator('#tree')).toBeVisible();
  await expect(page.locator('#trash-section')).toBeVisible();
  await page.setViewportSize(MOBILE);
  await expect(page.locator('#sidebar .dock')).toBeVisible();
});

test('phone: Enter on a section header does not fold the view or change the saved fold state', async ({ page }) => {
  await openApp(page, MOBILE);
  await openDrawer(page);
  await tab(page, '#sidebar', 'tags').click();
  const before = await page.evaluate(() => localStorage.getItem('nr.tagsCollapsed'));
  await page.locator('#tags-toggle').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#tags-list')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('nr.tagsCollapsed'))).toBe(before);
});
