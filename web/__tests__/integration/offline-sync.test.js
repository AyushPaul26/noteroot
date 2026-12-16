/**
 * Integration test for #153: the sync engine wired into the app. The real
 * store runs on fake-indexeddb; the server is a fake fetch. An edit queued
 * offline is replayed when the app is back online, once, with the operation
 * id as Idempotency-Key and its base sha as If-Match.
 */
import { jest } from '@jest/globals';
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
let down = false;
let putMode = 'ok'; // ok | html | conflict
let sessionUser = null; // the signed-in account the session endpoint reports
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
  const method = (init.method || 'GET').toUpperCase();
  if (down && method !== 'GET') throw new TypeError('Failed to fetch');
  const u = new URL(url, 'http://x');
  const route = `${method} ${u.pathname}`;
  switch (route) {
    case 'GET /api/v1/auth/session': return respond(200, { mode: 'forward', authenticated: true, user: sessionUser });
    case 'GET /api/v1/notebooks': return respond(200, { notebooks: [{ slug: 'nb' }] });
    case 'GET /n/nb/tree': return respond(200, { name: '', path: '', isDir: true, children: [{ name: 'a.md', path: 'a.md', isDir: false, size: 1 }] });
    case 'GET /n/nb/note': return respond(200, { path: 'a.md', html: '<p>server copy</p>', sha: 's1', title: 'plain' });
    case 'GET /n/nb/raw': return respond(200, RAW, { ETag: '"s1"' });
    case 'GET /n/nb/encryption': return respond(200, { enabled: false });
    case 'PUT /n/nb/note': {
      puts.push({ path: u.searchParams.get('path'), body: init.body, headers: init.headers, redirect: init.redirect });
      if (putMode === 'html') {
        return { ...respond(200, '<html>login</html>', { 'Content-Type': 'text/html' }), json: async () => { throw new SyntaxError('html'); } };
      }
      if (putMode === 'conflict' && u.searchParams.get('path') === 'a.md') return respond(412, { error: 'changed', currentSha: 'remote9' }, { 'Content-Type': 'application/json' });
      return respond(200, { sha: `new-${puts.length}` }, { 'Content-Type': 'application/json' });
    }
    default: return respond(200, {});
  }
}

const $ = (id) => document.getElementById(id);
const sleep = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function until(cond, label = 'condition') {
  for (let i = 0; i < 400; i += 1) {
    if (await cond()) return;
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

let saveNote;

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
  window.caches = { delete: jest.fn(async () => true) };
  jest.spyOn(console, 'info').mockImplementation(() => {});
  global.__warns = [];
  jest.spyOn(console, 'warn').mockImplementation((...a) => { global.__warns.push(a.map(String).join(' ')); });
  localStorage.setItem('nr.editorPref', 'textarea');
  await import('../../app.js');
  ({ saveNote } = await import('../../lib/notes-api.js'));
  await until(() => $('tree').querySelectorAll('.node').length > 0, 'initial tree');
  $('tree').querySelector('[data-path="a.md"]').click(); // an online open proves the notebook is plain
  await until(() => $('note').textContent.includes('server copy'), 'note read');
  await sleep(50);
});

afterAll(() => setOnline(true));

// The test setup clears localStorage between tests: the online open above
// proved the notebook plain, so the marker it left is put back.
beforeEach(() => localStorage.setItem('nr.offline.plain', JSON.stringify(['nb'])));

async function goOffline() {
  down = true;
  setOnline(false);
}

test('an edit queued offline is sent once when the app is back online, with its key and base sha, then leaves the outbox', async () => {
  await goOffline();
  expect(await saveNote('nb', 'a.md', 'edited offline', { baseSha: 's1' })).toMatchObject({ queued: true });
  const [queued] = await withStore((s) => s.listOutbox());
  expect(queued).toMatchObject({ type: 'update', baseSha: 's1', state: 'pending' });
  puts.length = 0;
  expect(puts).toEqual([]);

  down = false;
  setOnline(true);
  await until(async () => (await withStore((s) => s.listOutbox())).length === 0, 'outbox drained');
  expect(puts).toHaveLength(1);
  expect(puts[0]).toMatchObject({ path: 'a.md', body: 'edited offline', redirect: 'manual' });
  expect(puts[0].headers['Idempotency-Key']).toBe(queued.opId);
  expect(puts[0].headers['If-Match']).toBe('"s1"');
  const copy = await withStore((s) => s.getNote('nb', 'a.md'));
  expect(copy).toMatchObject({ content: 'edited offline', dirty: false, baseSha: 'new-1' });
});

test('a login page in answer to a replayed edit pauses the engine; the outbox is untouched; after sign-in it continues', async () => {
  await goOffline();
  await saveNote('nb', 'a.md', 'second edit', { baseSha: 'new-1' });
  puts.length = 0;
  putMode = 'html';
  const finished = [];
  window.addEventListener('nr:replay-finished', (e) => finished.push(e.detail));
  down = false;
  setOnline(true);
  await until(() => finished.some((d) => d.outcome === 'needs-sign-in'), 'sign-in pause');
  const ops = await withStore((s) => s.listOutbox());
  expect(ops).toHaveLength(1);
  expect(ops[0]).toMatchObject({ state: 'pending', attempts: 0 });
  expect(puts).toHaveLength(1);

  putMode = 'ok';
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  document.dispatchEvent(new Event('visibilitychange')); // back in the tab after signing in
  await until(async () => (await withStore((s) => s.listOutbox())).length === 0, 'resumed');
  expect(puts).toHaveLength(2);
  expect(puts[1].headers['Idempotency-Key']).toBe(ops[0].opId); // the same operation, same key
});

test('a 412 on replay keeps the remote, saves the local text as a conflict copy and records a conflict entry (#154)', async () => {
  await goOffline();
  await saveNote('nb', 'a.md', 'will conflict', { baseSha: 'new-2' });
  puts.length = 0;
  putMode = 'conflict';
  const finished = [];
  window.addEventListener('nr:replay-finished', (e) => finished.push(e.detail));
  const changed = [];
  window.addEventListener('nr:conflicts-changed', (e) => changed.push(e.detail.count));
  down = false;
  setOnline(true);
  await until(() => finished.some((d) => d.outcome === 'drained'), 'run finished');
  expect(await withStore((s) => s.listOutbox())).toEqual([]);
  const [entry] = await withStore((s) => s.listConflicts());
  expect(entry).toMatchObject({
    slug: 'nb', path: 'a.md', kind: 'edit-edit', localText: 'will conflict', remoteText: RAW, remoteSha: 's1',
  });
  expect(entry.copyPath).toMatch(/^a \(conflict \d{4}-\d{2}-\d{2}\)\.md$/);
  const copyPut = puts.find((p) => p.path === entry.copyPath);
  expect(copyPut).toMatchObject({ body: 'will conflict' });
  expect(copyPut.headers['If-None-Match']).toBe('*');
  expect(copyPut.headers['If-Match']).toBeUndefined();
  // The local copy is the remote text again, clean; the conflict is counted.
  expect(await withStore((s) => s.getNote('nb', 'a.md'))).toMatchObject({ content: RAW, dirty: false, baseSha: 's1' });
  expect(changed).toContain(1);
  putMode = 'ok';
});

const pressButton = async (label) => {
  await until(() => [...document.querySelectorAll('button')].some((b) => b.textContent === label), `button ${label}`);
  [...document.querySelectorAll('button')].find((b) => b.textContent === label).click();
};
const dialogText = () => document.body.textContent;

describe('another account (#153)', () => {
  // The session reads as `user` (the page learns it when a run reads the session).
  const signInAs = async (user) => {
    sessionUser = user;
    down = false;
    setOnline(false);
    setOnline(true); // a run reads the session and makes the user the owner of the data
    await until(async () => (await withStore((st) => st.getOwner())) === user, `owner ${user}`);
    await until(() => (localStorage.getItem('nr.offline.plain') || '').includes('nb'), 'notebook checked again');
  };
  const editOffline = async (path = 'b.md') => {
    await goOffline();
    const res = await saveNote('nb', path, `${sessionUser} wrote ${path}`, { baseSha: 's1' });
    puts.length = 0;
    return res;
  };
  const goOnline = () => { down = false; setOnline(true); };
  const drained = () => until(async () => (await withStore((s) => s.listOutbox())).length === 0, 'outbox drained');

  test('edits queued by one account are not sent under another: the dialog names the account, Discard clears the store and the offline cache and continues', async () => {
    await withStore((s) => s.clear());
    await signInAs('alice');
    expect(await withStore((s) => s.getOwner())).toBe('alice');
    await editOffline();
    sessionUser = 'bob';
    goOnline();
    await until(() => dialogText().includes('Unsynced changes from another account (alice) are stored on this device'), 'the dialog');
    expect(puts).toEqual([]);
    expect(await withStore((s) => s.listOutbox())).toHaveLength(1);
    expect(window.caches.delete).not.toHaveBeenCalled();

    await pressButton('Discard');
    await until(async () => (await withStore((s) => s.listOutbox())).length === 0, 'store cleared');
    expect(puts).toEqual([]); // never sent
    expect(window.caches.delete).toHaveBeenCalledWith('noteroot-offline-v1');
    expect(window.caches.delete).not.toHaveBeenCalledWith(expect.stringContaining('static'));
    await until(async () => (await withStore((s) => s.getOwner())) === 'bob', 'new owner recorded');
  });

  test('the same account replays normally', async () => {
    window.caches.delete.mockClear();
    await signInAs('alice'); // bob left nothing unsynced: the data follows the user
    expect(window.caches.delete).toHaveBeenCalledWith('noteroot-offline-v1'); // the previous account's read cache goes too
    expect(window.caches.delete).toHaveBeenCalledTimes(1);
    expect(await withStore((s) => s.getOwner())).toBe('alice');
    await editOffline();
    goOnline();
    await drained();
    expect(puts).toHaveLength(1);
  });

  test('B signs in after A\'s session expired with nothing queued: B\'s offline edit is queued and replayed as B', async () => {
    await signInAs('bob');
    expect(await withStore((s) => s.getOwner())).toBe('bob');
    expect(await editOffline()).toMatchObject({ queued: true });
    expect(await withStore((s) => s.listOutbox())).toHaveLength(1);
    goOnline();
    await drained();
    expect(puts).toHaveLength(1);
    expect(await withStore((s) => s.getOwner())).toBe('bob');
  });

  test('A\'s unsynced edit is on the device when B signs in: nothing is sent as B, Keep leaves it, and B\'s offline edit is refused', async () => {
    await signInAs('alice');
    await editOffline('b.md'); // alice's unsynced edit
    sessionUser = 'bob';
    goOnline();
    await pressButton('Keep');
    await sleep(50);
    expect(puts).toEqual([]);
    expect(await withStore((s) => s.listOutbox())).toHaveLength(1);

    await goOffline();
    await expect(saveNote('nb', 'c.md', 'bob wrote c', { baseSha: 's1' })).rejects.toMatchObject({
      accountMismatch: true,
      message: 'Unsynced changes from another account are stored on this device. Resolve them before editing offline.',
    });
    expect(await withStore((s) => s.listOutbox())).toHaveLength(1);
    expect(puts).toEqual([]);
  });

  test('Keep, then the account that owns the stored changes signs in again: replay resumes by itself', async () => {
    sessionUser = 'alice';
    down = false;
    document.dispatchEvent(new Event('visibilitychange')); // back in the tab after signing in
    setOnline(true);
    await drained();
    expect(puts).toHaveLength(1);
    expect(puts[0].body).toBe('alice wrote b.md');
  });
});
