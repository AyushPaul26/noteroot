// E2E: encryption at rest (Settings > Encryption) over the real binary in a
// real browser (#173, #93): enable with validation, nothing readable on disk
// afterwards, lock / unlock, wrong password, restart means locked, decrypt,
// the offline `noteroot decrypt` CLI, the wrong-attempt throttle, and that
// the password never leaves the request body.
// Run with: npx playwright test --config web/playwright.config.js e2e/encryption.spec.js
// Requires `make build`.
//
// E10 (writes paused mid-conversion) and E11 (resume after an interrupted run)
// need a conversion slow enough to act on: see encryption-conversion.spec.js (#184).

import { test, expect } from '@playwright/test';
import { spawn, execSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readdirSync, readFileSync, writeFileSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 18710;
const BASE = `http://127.0.0.1:${PORT}`;
const SLUG = 'encnb';
const ROOT = join(import.meta.dirname, '..', '..');
const BIN = join(ROOT, 'bin/noteroot');
const PASSWORD = 'correct horse battery';
const MARKER = 'ZEBRA-MARKER-7731';
const ATTACH_MARKER = 'OKAPI-ATTACHMENT-4410';

let serverProc = null;
let dataDir = null;
let outDir = null;
const serverLog = [];

function startServer() {
  serverProc = spawn(BIN, [], {
    env: {
      ...process.env,
      NOTEROOT_DATA_DIR: dataDir,
      NOTEROOT_LISTEN: `127.0.0.1:${PORT}`,
      NOTEROOT_AUTH_MODE: 'none',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverProc.stdout.on('data', (d) => serverLog.push(String(d)));
  serverProc.stderr.on('data', (d) => serverLog.push(String(d)));
  return new Promise((resolve, reject) => {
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
}

async function stopServer() {
  if (!serverProc) return;
  const p = serverProc;
  serverProc = null;
  await new Promise((resolve) => {
    p.once('exit', resolve);
    p.kill();
  });
}

const JSON_HEADERS = { 'Content-Type': 'application/json', 'X-CSRF-Token': '1' };
const api = (path, body) => fetch(`${BASE}/n/${SLUG}/${path}`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body ?? {}) });

async function put(path, body) {
  const r = await fetch(`${BASE}/n/${SLUG}/note?path=${encodeURIComponent(path)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'X-CSRF-Token': '1' },
    body,
  });
  return r;
}

async function status() {
  return (await fetch(`${BASE}/n/${SLUG}/encryption`)).json();
}

async function waitJob(state = 'done') {
  await expect.poll(async () => (await status()).job?.state, { timeout: 20000 }).toBe(state);
}

function filesUnder(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...filesUnder(p));
    else out.push(p);
  }
  return out;
}

// Files (outside .git, whose objects are compressed anyway) containing text.
function filesContaining(dir, text) {
  return filesUnder(dir)
    .filter((p) => !p.split('/').includes('.git'))
    .filter((p) => readFileSync(p).includes(text));
}

const nbDir = () => join(dataDir, 'notebooks', SLUG);

test.beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'nr-e2e-enc-'));
  outDir = mkdtempSync(join(tmpdir(), 'nr-e2e-enc-out-'));
  execSync(`NOTEROOT_DATA_DIR=${dataDir} ${join(ROOT, 'scripts/new-notebook.sh')} ${SLUG}`, { cwd: ROOT });
  await startServer();
  expect((await put('plain.md', `# Plain\n\nthe secret word is ${MARKER}.\n`)).ok).toBe(true);
  expect((await put('docs/inner.md', `# Inner\n\nnested ${MARKER}\n`)).ok).toBe(true);
  // An attachment carrying its own marker.
  const form = new FormData();
  form.append('file', new Blob([`attachment body ${ATTACH_MARKER}`], { type: 'text/plain' }), 'secret.txt');
  const up = await fetch(`${BASE}/n/${SLUG}/resources`, { method: 'POST', headers: { 'X-CSRF-Token': '1' }, body: form });
  expect(up.ok, `attachment upload: ${up.status}`).toBe(true);
});

test.afterAll(async () => {
  await stopServer();
  if (dataDir) rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  if (outDir) rmSync(outDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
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
}

async function openEncryptionSettings(page) {
  await page.locator('#settingsbtn').click();
  await page.locator('.settings-nav [data-target="set-encryption"]').click();
  await expect(page.locator('#set-encryption')).toBeVisible();
}

const dialog = (page) => page.locator('.modal.dialog');
async function submitDialog(page, fields) {
  for (const [name, value] of Object.entries(fields)) await dialog(page).locator(`input[name="${name}"]`).fill(value);
  await dialog(page).locator('button[type="submit"]').click();
}

test.describe.configure({ mode: 'serial' });

test('E1: an unencrypted notebook offers only Encrypt…', async ({ page }) => {
  await openApp(page);
  await openEncryptionSettings(page);
  await expect(page.locator('#encryption-info')).toContainText('Not encrypted');
  await expect(page.locator('#encryption-enable')).toBeVisible();
  for (const id of ['unlock', 'lock', 'resume', 'disable']) await expect(page.locator(`#encryption-${id}`)).toBeHidden();
  // Control for the at-rest check below: before encrypting, the marker IS on disk.
  expect(filesContaining(nbDir(), MARKER).length).toBeGreaterThan(0);
  expect(filesContaining(nbDir(), ATTACH_MARKER).length).toBeGreaterThan(0);
});

test('E2: enabling validates the password and encrypts nothing on a bad one', async ({ page }) => {
  await openApp(page);
  await openEncryptionSettings(page);
  await page.locator('#encryption-enable').click();
  await submitDialog(page, { password: 'short', confirm: 'short' });
  await expect(dialog(page)).toContainText('Use at least 8 characters.');
  await submitDialog(page, { password: PASSWORD, confirm: `${PASSWORD}x` });
  await expect(dialog(page)).toContainText('Passwords do not match.');
  await dialog(page).locator('button', { hasText: 'Cancel' }).click();
  expect((await status()).enabled).toBe(false);
  expect(filesContaining(nbDir(), MARKER).length).toBeGreaterThan(0);
});

test('E3, E4, E14: enable encrypts the files on disk and the password only travels in the request body', async ({ page }) => {
  const seenUrls = [];
  const consoleText = [];
  page.on('request', (r) => seenUrls.push(r.url()));
  page.on('console', (m) => consoleText.push(m.text()));
  await openApp(page);
  await openEncryptionSettings(page);
  await page.locator('#encryption-enable').click();
  await submitDialog(page, { password: PASSWORD, confirm: PASSWORD });

  await expect(page.locator('#encryption-info')).toContainText('Encrypted and unlocked', { timeout: 20000 });
  await expect(page.locator('#encryption-job')).toContainText(/Finished encrypting \d+ files?\./);
  await expect(page.locator('#encryption-lock')).toBeVisible();
  await expect(page.locator('#encryption-disable')).toBeVisible();
  await expect(page.locator('#encryption-enable')).toBeHidden();

  // E4: no note or attachment holds the plaintext any more.
  expect(filesContaining(nbDir(), MARKER)).toEqual([]);
  expect(filesContaining(nbDir(), ATTACH_MARKER)).toEqual([]);
  // Names are gone too (ADR 0006): no note or folder name is on disk, in
  // the vault, the trash or the resources; only random ids and the manifest.
  const named = filesUnder(nbDir())
    .filter((p) => !p.split('/').includes('.git'))
    .filter((p) => /plain|docs|inner/i.test(p.slice(nbDir().length)));
  expect(named).toEqual([]);
  expect(existsSync(join(nbDir(), 'vault', 'docs'))).toBe(false);
  // Names are hidden from the start, so there is nothing to offer (#218):
  // no button, no "still visible" warning, and the API refuses.
  await expect(page.locator('#encryption-hide-names')).toBeHidden();
  await expect(page.locator('#encryption-info')).not.toContainText('still visible');
  expect((await status()).namesHidden).toBe(true);
  const again = await api('encryption/hide-names', { password: PASSWORD });
  expect(again.status).toBe(409);
  // The notes themselves still read through the app.
  await page.locator('#settings-close').click();
  await page.locator('#tree [data-path="plain.md"]').click();
  await expect(page.locator('#note')).toContainText(MARKER);

  // E14: the password is in no URL, console line, storage, page text or server log.
  expect(seenUrls.filter((u) => u.includes(PASSWORD) || u.includes(encodeURIComponent(PASSWORD)))).toEqual([]);
  expect(consoleText.filter((t) => t.includes(PASSWORD))).toEqual([]);
  const leaked = await page.evaluate((pw) => ({
    local: JSON.stringify({ ...localStorage }).includes(pw),
    session: JSON.stringify({ ...sessionStorage }).includes(pw),
    dom: document.documentElement.outerHTML.includes(pw),
  }), PASSWORD);
  expect(leaked).toEqual({ local: false, session: false, dom: false });
  expect(serverLog.join('').includes(PASSWORD)).toBe(false);
});

test('E5, E6: locking empties the notebook and refuses writes', async ({ page }) => {
  await openApp(page);
  await openEncryptionSettings(page);
  await page.locator('#encryption-lock').click();
  await expect(page.locator('#encryption-info')).toContainText('Encrypted and locked');
  await expect(page.locator('#encryption-unlock')).toBeVisible();
  await expect(page.locator('#encryption-lock')).toBeHidden();
  await expect(page.locator('#encryption-disable')).toBeDisabled();

  // The API refuses reads and writes with 423 encryption_locked.
  const write = await put('blocked.md', 'should not land');
  expect(write.status).toBe(423);
  expect((await write.json()).code).toBe('encryption_locked');
  const read = await fetch(`${BASE}/n/${SLUG}/note?path=plain.md`);
  expect(read.status).toBe(423);
  const search = await fetch(`${BASE}/n/${SLUG}/search?q=${MARKER}`);
  expect(search.ok ? JSON.stringify(await search.json()) : '').not.toContain(MARKER);
  expect(existsSync(join(nbDir(), 'blocked.md'))).toBe(false);
});

test('E7: a wrong password keeps the notebook locked, the right one opens it', async ({ page }) => {
  await openApp(page);
  // Opening a locked notebook asks for the password straight away.
  await expect(dialog(page)).toContainText('Unlock encrypted notebook');
  await submitDialog(page, { password: 'definitely wrong' });
  await expect(dialog(page).locator('.dialog-message')).toHaveText(['Wrong password.', 'Try again.']);
  expect((await status()).locked).toBe(true);
  await submitDialog(page, { password: PASSWORD });
  await expect(page.locator('#toast')).toContainText('Unlocked');
  expect((await status()).locked).toBe(false);
  await page.locator('#tree [data-path="plain.md"]').click();
  await expect(page.locator('#note')).toContainText(MARKER);
});

test('E7b: choosing an encrypted notebook in the dropdown asks for its password, every time', async ({ page }) => {
  expect((await api('encryption/lock')).ok).toBe(true);
  const made = await fetch(`${BASE}/api/v1/notebooks`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ slug: 'plainnb', name: 'Plain' }) });
  expect(made.ok).toBe(true);
  await openApp(page);
  await expect(dialog(page)).toContainText('Unlock encrypted notebook');
  // Short lines, one sentence each, not one long paragraph.
  const lines = await dialog(page).locator('.dialog-message').allTextContents();
  expect(lines).toEqual(['This notebook is encrypted on the server.', 'Enter its password to open it.']);
  await dialog(page).locator('button', { hasText: 'Cancel' }).click();
  await expect(dialog(page)).toBeHidden();
  // Leave and come back: the dialog opens again without any other action.
  await page.selectOption('#notebooks', 'plainnb');
  await expect(dialog(page)).toBeHidden();
  await page.selectOption('#notebooks', SLUG);
  await expect(dialog(page)).toContainText('Unlock encrypted notebook');
  await submitDialog(page, { password: 'definitely wrong' });
  await expect(dialog(page).locator('.dialog-message')).toHaveText(['Wrong password.', 'Try again.']);
  await submitDialog(page, { password: PASSWORD });
  await expect(page.locator('#toast')).toContainText('Unlocked');
  await fetch(`${BASE}/api/v1/notebooks/plainnb`, { method: 'DELETE', headers: JSON_HEADERS });
});

test('E12: after a server restart the notebook is locked again and unlocks with the password', async ({ page }) => {
  await stopServer();
  await startServer();
  expect((await status()).locked).toBe(true);
  await openApp(page);
  await expect(dialog(page)).toContainText('Unlock encrypted notebook');
  await submitDialog(page, { password: PASSWORD });
  await expect(page.locator('#toast')).toContainText('Unlocked');
  await page.locator('#tree [data-path="docs/inner.md"]').click();
  await expect(page.locator('#note')).toContainText('nested');
});

test('E13: encryption is distinct from the content lock', async ({ page }) => {
  await openApp(page);
  await page.locator('#settingsbtn').click();
  await page.locator('.settings-nav [data-target="set-lock"]').click();
  await expect(page.locator('#set-lock')).toContainText('not encryption');
  await page.locator('.settings-nav [data-target="set-encryption"]').click();
  await expect(page.locator('#set-encryption')).toContainText('separate from the Lock');
  // Still unlocked and encrypted: nothing above changed the encryption state.
  const st = await status();
  expect(st.enabled).toBe(true);
  expect(st.locked).toBe(false);
});

test('E16: create, rename, daily note, attachment, tag and trash leave no name readable on disk (#211)', async ({ page }) => {
  const TOKENS = ['zebra', '2031-07-04', 'okapi'];
  const json = { 'Content-Type': 'application/json', 'X-CSRF-Token': '1' };
  const call = (method, path, body, extra = {}) =>
    fetch(`${BASE}/n/${SLUG}/${path}`, { method, headers: { ...json, ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });

  // Create: titles, a tag, a nested folder, a daily note, an attachment, a folder preference.
  expect((await put('zebra-folder/old-zebra.md', '---\ntags: [zebra-tag]\n---\n# Zebra Title Marker\nokapi\n')).ok).toBe(true);
  expect((await put('zebra-folder/inner/new.md', '# Inner\n')).ok).toBe(true);
  expect((await put('daily/2031-07-04.md', '# 2031-07-04\nokapi\n')).ok).toBe(true);
  const form = new FormData();
  form.append('file', new Blob(['okapi attachment body'], { type: 'text/plain' }), 'zebra-contract.txt');
  expect((await fetch(`${BASE}/n/${SLUG}/resources`, { method: 'POST', headers: { 'X-CSRF-Token': '1' }, body: form })).ok).toBe(true);
  expect((await call('PUT', 'folder-prefs', { path: 'zebra-folder', emoji: 'Z', color: '#ff0000' })).ok).toBe(true);

  // Rename a note and a folder, then trash a note.
  expect((await call('PATCH', 'note', { from: 'zebra-folder/inner/new.md', to: 'zebra-folder/inner/renamed-zebra.md' })).ok).toBe(true);
  expect((await call('PATCH', 'folder', { from: 'zebra-folder/inner', to: 'zebra-folder/inner2' })).ok).toBe(true);
  const read = await fetch(`${BASE}/n/${SLUG}/note?path=${encodeURIComponent('zebra-folder/old-zebra.md')}`);
  const etag = read.headers.get('etag');
  const del = await fetch(`${BASE}/n/${SLUG}/note?path=${encodeURIComponent('zebra-folder/old-zebra.md')}`, {
    method: 'DELETE', headers: { 'X-CSRF-Token': '1', 'If-Match': etag },
  });
  expect(del.ok, `delete: ${del.status}`).toBe(true);

  // Browse: the app shows the real names.
  await openApp(page);
  await expect(page.locator('#tree [data-path="zebra-folder/inner2/renamed-zebra.md"]')).toBeVisible();
  await expect(page.locator('#daily-notes-section')).toContainText('2031-07-04');
  await page.locator('#tree [data-path="zebra-folder/inner2/renamed-zebra.md"]').click();
  await expect(page.locator('#note')).toContainText('Inner');
  await expect(page.locator('#trash-section')).toContainText('old-zebra');

  // Locked, the sidebar shows nothing; unlocking brings the names and the
  // sealed folder decoration (the Z emoji) back.
  expect((await api('encryption/lock')).ok).toBe(true);
  await openApp(page);
  await expect(dialog(page)).toContainText('Unlock encrypted notebook');
  await expect(page.locator('#tree')).not.toContainText('zebra');
  await submitDialog(page, { password: PASSWORD });
  await expect(page.locator('#toast')).toContainText('Unlocked');
  await expect(page.locator('#tree')).toContainText('zebra-folder');
  await expect(page.locator('#tree')).toContainText(/Z\s*zebra-folder/);

  // Nothing readable on disk: not in a path, not in any file, not in git.
  const files = filesUnder(nbDir()).filter((p) => !p.split('/').includes('.git'));
  for (const f of files) {
    const rel = f.slice(nbDir().length).toLowerCase();
    for (const t of TOKENS) expect(rel.includes(t), `${t} in path ${rel}`).toBe(false);
    let body;
    try { body = readFileSync(f).toString('latin1').toLowerCase(); } catch { continue; } // a SQLite -shm or temp file came and went
    for (const t of TOKENS) expect(body.includes(t), `${t} in the bytes of ${rel}`).toBe(false);
  }
  const vaultDir = join(nbDir(), 'vault');
  const gitText = [
    execSync('git cat-file --batch-all-objects --batch', { cwd: vaultDir, maxBuffer: 1 << 28 }).toString('latin1'),
    execSync('git log --all --name-only --format=%s', { cwd: vaultDir }).toString(),
    execSync('git ls-tree -r --name-only HEAD', { cwd: vaultDir }).toString(),
  ].join('\n').toLowerCase();
  for (const t of TOKENS) expect(gitText.includes(t), `${t} in git`).toBe(false);
  // What is there: ids and the sealed manifest in the vault, and only ids in the trash.
  for (const name of readdirSync(vaultDir)) {
    expect(name === '.git' || name === '.nr-manifest' || name === '.gitignore' || /^[0-9a-f]{2}$/.test(name), `vault entry ${name}`).toBe(true);
  }
  for (const name of readdirSync(join(nbDir(), '.notebook', 'trash'))) {
    expect(/^[0-9a-f]{32}(\.json)?$/.test(name), `trash entry ${name}`).toBe(true);
  }
});

test('E9: decrypt asks to confirm, checks the password and restores plain files', async ({ page }) => {
  await openApp(page);
  await openEncryptionSettings(page);

  // Cancel at the confirmation: nothing changes.
  await page.locator('#encryption-disable').click();
  await expect(dialog(page)).toContainText(/\d+ notes? \(/);
  await expect(dialog(page)).toContainText(/\d+ attachments? \(/);
  await dialog(page).locator('button', { hasText: 'Cancel' }).click();
  expect((await status()).enabled).toBe(true);

  // Wrong password at the second step.
  await page.locator('#encryption-disable').click();
  await dialog(page).locator('button[type="submit"]').click(); // Continue
  await submitDialog(page, { password: 'not the password' });
  await expect(page.locator('#toast')).toContainText('Wrong password.');
  expect((await status()).enabled).toBe(true);

  // Right password.
  await page.locator('#encryption-disable').click();
  await dialog(page).locator('button[type="submit"]').click();
  await submitDialog(page, { password: PASSWORD });
  await expect(page.locator('#encryption-info')).toContainText('Not encrypted', { timeout: 20000 });
  await expect(page.locator('#encryption-job')).toContainText(/Finished decrypting \d+ files?\./);
  expect(filesContaining(nbDir(), MARKER).length).toBeGreaterThan(0);
  expect(filesContaining(nbDir(), ATTACH_MARKER).length).toBeGreaterThan(0);
});

test('E15: the offline `noteroot decrypt` command reproduces the content and rejects a wrong password', async () => {
  // Encrypt again over the API, then decrypt a copy with the CLI.
  expect((await api('encryption/enable', { password: PASSWORD })).ok).toBe(true);
  await waitJob('done');
  expect(filesContaining(nbDir(), MARKER)).toEqual([]);

  const pwFile = join(outDir, 'pw.txt');
  writeFileSync(pwFile, `${PASSWORD}\n`, { mode: 0o600 });
  const out = join(outDir, 'plain-copy');
  const ok = spawnSync(BIN, ['decrypt', nbDir(), '--out', out, '--password-file', pwFile], { encoding: 'utf8' });
  expect(ok.status, ok.stderr).toBe(0);
  expect(ok.stdout + ok.stderr).not.toContain(PASSWORD);
  expect(filesContaining(out, MARKER).length).toBeGreaterThan(0);
  expect(filesContaining(out, ATTACH_MARKER).length).toBeGreaterThan(0);
  // The notebook itself is untouched: still encrypted on disk.
  expect(filesContaining(nbDir(), MARKER)).toEqual([]);

  const badPw = join(outDir, 'bad.txt');
  writeFileSync(badPw, 'not the password\n', { mode: 0o600 });
  const bad = spawnSync(BIN, ['decrypt', nbDir(), '--out', join(outDir, 'bad-copy'), '--password-file', badPw], { encoding: 'utf8' });
  expect(bad.status).not.toBe(0);
  expect(bad.stderr.toLowerCase()).toContain('wrong password');
  expect(existsSync(join(outDir, 'bad-copy')) ? filesContaining(join(outDir, 'bad-copy'), MARKER) : []).toEqual([]);
});

test('E8: repeated wrong passwords are throttled', async ({ page }) => {
  // The notebook is encrypted and unlocked from E15; lock it, then guess.
  expect((await api('encryption/lock')).ok).toBe(true);
  let throttled = false;
  for (let i = 0; i < 8 && !throttled; i += 1) {
    const r = await api('encryption/unlock', { password: `wrong guess ${i}` });
    throttled = r.status === 429;
  }
  expect(throttled).toBe(true);
  // Even the right password is refused while throttled, and the UI says so.
  await openApp(page);
  await expect(dialog(page)).toContainText('Unlock encrypted notebook');
  await submitDialog(page, { password: PASSWORD });
  await expect(page.locator('#toast')).toContainText('Too many wrong attempts');
  expect((await status()).locked).toBe(true);
});
