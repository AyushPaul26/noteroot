/**
 * Integration test for #151: editing a note while offline. The real
 * offline-store runs against fake-indexeddb; the server is a fake fetch.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { IDBFactory } from 'fake-indexeddb';
import { openOfflineStore } from '../../lib/offline-store.js';
import { setOnline } from '../../lib/offline.js';

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '..', '..', 'index.html'), 'utf8');

const RAW = '---\nid: 01ABCDEFGHJKMNPQRSTVWXYZ0100\ntitle: plain\ncreated: 2026-01-01T00:00\nupdated: 2026-01-01T00:00\n---\n\n# plain\n\nbase text\n';
const puts = [];
let down = false; // the network is gone: every request fails like a real fetch
const respond = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  statusText: String(status),
  headers: { get: (k) => headers[k] || '' },
  json: async () => body,
  clone() { return respond(status, body, headers); },
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

async function fakeFetch(url, init = {}) {
  if (down && (init.method || 'GET').toUpperCase() !== 'GET') throw new TypeError('Failed to fetch');
  if (down) { // reads come from the service worker's offline copy
    const r = await fakeFetchUp(url, init);
    return { ...r, headers: { get: (k) => (k === 'X-Noteroot-Served-From' ? 'offline-cache' : r.headers.get(k)) } };
  }
  return fakeFetchUp(url, init);
}

async function fakeFetchUp(url, init = {}) {
  const u = new URL(url, 'http://x');
  const route = `${(init.method || 'GET').toUpperCase()} ${u.pathname}`;
  switch (route) {
    case 'GET /api/v1/auth/session': return respond(200, { mode: 'none', authenticated: true });
    case 'GET /api/v1/notebooks': return respond(200, { notebooks: [{ slug: 'nb' }, { slug: 'lk', locked: true }] });
    case 'GET /n/nb/tree': return respond(200, { name: '', path: '', isDir: true, children: [{ name: 'a.md', path: 'a.md', isDir: false, size: 1 }] });
    case 'GET /n/nb/note': return respond(200, { path: 'a.md', html: '<p>server copy</p>', sha: 's1', title: 'plain' });
    case 'GET /n/nb/raw': return respond(200, RAW, { ETag: '"s1"' });
    case 'GET /n/nb/encryption': return respond(200, { enabled: false });
    case 'PUT /n/nb/note':
      puts.push({ body: init.body, headers: init.headers });
      return respond(200, { sha: 's2' });
    default: return respond(200, {});
  }
}

const $ = (id) => document.getElementById(id);
const sleep = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function until(cond, label = 'condition') {
  for (let i = 0; i < 400; i += 1) {
    if (cond()) return;
    await sleep(5);
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function withStore(fn) {
  const s = await openOfflineStore({ indexedDB: globalThis.indexedDB, storage: null, log: { debug() {}, warn() {} } });
  try {
    return await fn(s);
  } finally {
    s.close();
  }
}

beforeAll(async () => {
  globalThis.indexedDB = new IDBFactory();
  document.documentElement.innerHTML = html.replace(/<script[\s\S]*?<\/script>/g, '');
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (media) => ({ matches: false, media, addEventListener() {}, removeEventListener() {} }),
  });
  global.ResizeObserver = window.ResizeObserver = class {
    observe() {} unobserve() {} disconnect() {}
  };
  globalThis.fetch = fakeFetch;
  window.fetch = fakeFetch;
  localStorage.setItem('nr.editorPref', 'textarea');
  await import('../../app.js');
  await until(() => $('tree').querySelectorAll('.node').length > 0, 'initial tree');
});

afterAll(() => setOnline(true));

beforeEach(() => localStorage.setItem('nr.editorPref', 'textarea'));

test('Edit stays available offline, a save is queued and not sent, and reopening shows the local text', async () => {
  $('tree').querySelector('[data-path="a.md"]').click();
  await until(() => !$('editbtn').hidden && $('note').textContent.includes('server copy'), 'note read');
  await sleep(50); // the clean copy is written in the background

  down = true;
  setOnline(false);
  expect($('editbtn').disabled).toBe(false);
  expect($('new-note').disabled).toBe(true);

  $('editbtn').click();
  await until(() => !$('editor').hidden && $('editbody').value.includes('base text'), 'editor');
  puts.length = 0;
  $('editbody').value += 'typed offline\n';
  $('editbody').dispatchEvent(new Event('input'));
  $('savebtn').click();
  await until(() => /Saved on this device/.test($('savestate').textContent), 'queued state');
  expect($('savestate').dataset.state).toBe('queued');
  expect(puts).toEqual([]);
  expect(document.querySelector('#cfforce')).toBeNull(); // not a conflict

  // A second save keeps one queued update with the original base sha.
  $('editbody').value += 'more\n';
  $('editbody').dispatchEvent(new Event('input'));
  $('savebtn').click();
  await sleep(50);
  const ops = await withStore((s) => s.listOutbox());
  expect(ops).toHaveLength(1);
  expect(ops[0]).toMatchObject({ type: 'update', slug: 'nb', path: 'a.md', baseSha: 's1' });
  const note = await withStore((s) => s.getNote('nb', 'a.md'));
  expect(note.content).toContain('typed offline');
  expect(note.content).toContain('more');

  $('closebtn').click();
  await until(() => $('editor').hidden, 'editor closed');
  await until(() => document.getElementById('unsynced-banner'), 'unsynced banner');
  expect($('note').textContent).toContain('typed offline');
  expect($('note').textContent).not.toContain('server copy');
});

test('a note edited offline is queued, not lost, when the network dies while the app still believes it is online', async () => {
  const { saveNote } = await import('../../lib/notes-api.js');
  setOnline(true);
  down = true;
  expect(await saveNote('nb', 'b.md', 'unsent', { baseSha: 's9' })).toEqual({ queued: true, path: 'b.md', sha: null });
  const ops = (await withStore((s) => s.listOutbox())).filter((o) => o.path === 'b.md');
  expect(ops).toHaveLength(1);
  expect(ops[0].baseSha).toBe('s9');
  setOnline(false);
});

test('a locked notebook is never kept or queued, and the explanation is the existing one', async () => {
  const { saveNote } = await import('../../lib/notes-api.js');
  await expect(saveNote('lk', 'x.md', 'secret', { baseSha: 's' })).rejects.toMatchObject({ excluded: true });
  expect(await withStore((s) => s.listNotes('lk'))).toEqual([]);
});

test('going online keeps the queued update (replay is #153) and a settings write still refuses offline', async () => {
  const { putSidebarHidden } = await import('../../lib/notes-api.js');
  await expect(putSidebarHidden([])).rejects.toMatchObject({ offline: true });
  down = false;
  setOnline(true);
  expect((await withStore((s) => s.listOutbox())).map((o) => o.path)).toEqual(['a.md', 'b.md']);
});
