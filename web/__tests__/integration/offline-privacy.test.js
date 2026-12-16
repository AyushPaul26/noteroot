/**
 * Integration test for #158: what the app does with the local note store
 * and outbox (#150) on sign-out, notebook lock and notebook delete, and
 * which notebooks it refuses to keep offline. The real offline-store runs
 * against fake-indexeddb; the server is a fake fetch.
 */
import { jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { IDBFactory } from 'fake-indexeddb';
import { openOfflineStore } from '../../lib/offline-store.js';
import { isOfflineEligible } from '../../lib/offline-policy.js';

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '..', '..', 'index.html'), 'utf8');

const requests = [];
const respond = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  statusText: String(status),
  headers: { get: () => null },
  json: async () => body,
  clone() { return respond(status, body); },
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

async function fakeFetch(url, init = {}) {
  const u = new URL(url, 'http://x');
  const route = `${(init.method || 'GET').toUpperCase()} ${u.pathname}`;
  requests.push(route);
  switch (route) {
    case 'GET /api/v1/auth/session': return respond(200, { mode: 'login', authenticated: true, user: 'admin' });
    case 'POST /api/v1/auth/logout': return respond(204, null);
    // The sync engine (#153) would send the seeded edit; the server being unreachable keeps it queued.
    case 'PUT /n/nb/note': throw new TypeError('Failed to fetch');
    case 'GET /api/v1/notebooks': return respond(200, { notebooks: [{ slug: 'nb' }, { slug: 'lk', locked: true }] });
    case 'GET /n/nb/tree': return respond(200, { name: '', path: '', isDir: true, children: [] });
    case 'GET /api/v1/integrations/status': return respond(200, { slink: false, karakeep: false, s3: false });
    default: return respond(200, {});
  }
}

const $ = (id) => document.getElementById(id);
const q = (sel) => document.querySelector(sel);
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

// One unsynced edit in `nb` and one clean copy in `other`.
const seed = () => withStore(async (s) => {
  await s.clear();
  await s.enqueue({ type: 'update', slug: 'nb', path: 'a.md' }, { note: { content: 'edit', dirty: true } });
  await s.putNote('other', 'b.md', { content: 'keep' });
});
const counts = () => withStore(async (s) => ({
  nb: (await s.listNotes('nb')).length + (await s.listOutbox()).filter((o) => o.slug === 'nb').length,
  other: (await s.listNotes('other')).length,
}));

const dialogText = () => q('.dialog')?.textContent || '';
async function answer(ok, label) {
  await until(() => q('.dialog form'), label);
  if (ok) q('.dialog form').dispatchEvent(new Event('submit', { cancelable: true }));
  else [...document.querySelectorAll('.dialog .dialog-buttons button')].find((b) => b.textContent === 'Cancel').click();
  await until(() => !q('.dialog form'), `${label} closed`);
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
  window.caches = { delete: async () => true };
  localStorage.setItem('nr.editorPref', 'textarea');
  await import('../../app.js');
  await until(() => [...$('notebooks').options].some((o) => o.value === 'lk'), 'notebook list');
});

beforeEach(() => { requests.length = 0; });

test('a notebook the list shows as locked is refused for offline editing; others are fine', () => {
  expect(isOfflineEligible('lk', 'x.md')).toBe(false);
  expect(isOfflineEligible('nb', 'x.md')).toBe(true);
});

describe('sign-out', () => {
  test('with unsynced changes it asks first, and declining signs nobody out or clears anything', async () => {
    await seed();
    $('signout').click();
    await until(() => q('.dialog form'), 'confirmation');
    expect(dialogText()).toContain('1 unsaved note copy, 1 queued change');
    await answer(false, 'confirmation');
    await sleep(20);
    expect(requests).not.toContain('POST /api/v1/auth/logout');
    expect(await counts()).toEqual({ nb: 2, other: 1 });
  });

  test('confirming signs out and empties the local note store and outbox', async () => {
    const err = jest.spyOn(console, 'error').mockImplementation(() => {}); // jsdom: reload is not implemented
    localStorage.setItem('nr.offline.plain', '["nb"]');
    $('signout').click();
    await answer(true, 'confirmation');
    await until(() => requests.includes('POST /api/v1/auth/logout'), 'logout request');
    await sleep(50);
    expect(await counts()).toEqual({ nb: 0, other: 0 });
    // the "checked, not protected" marker goes too (#158): proven again online
    expect(localStorage.getItem('nr.offline.plain')).toBeNull();
    err.mockRestore();
  });

  test('with nothing unsynced it signs out without a question', async () => {
    const err = jest.spyOn(console, 'error').mockImplementation(() => {});
    await withStore((s) => s.clear());
    $('signout').disabled = false; // the page would have reloaded
    $('signout').click();
    await until(() => requests.includes('POST /api/v1/auth/logout'), 'logout request');
    expect(q('.dialog form')).toBeNull();
    err.mockRestore();
  });
});

describe('notebook lock', () => {
  test('warns about unsynced changes, then clears that notebook only and stops keeping it', async () => {
    await seed();
    $('lock-notebook').click();
    await until(() => q('.dialog [name="password"]'), 'lock dialog');
    q('.dialog [name="password"]').value = 'long enough pw';
    q('.dialog [name="confirm"]').value = 'long enough pw';
    q('.dialog form').dispatchEvent(new Event('submit', { cancelable: true }));
    await until(() => dialogText().includes('queued change'), 'warning');
    expect(requests).not.toContain('PUT /n/nb/contentlock');
    await answer(true, 'warning');
    await until(() => requests.includes('PUT /n/nb/contentlock'), 'lock request');
    await until(() => !isOfflineEligible('nb', 'a.md'), 'exclusion');
    await sleep(50);
    expect(await counts()).toEqual({ nb: 0, other: 1 });
  });

  test('declining the warning leaves the notebook unlocked and its copies in place', async () => {
    await seed();
    $('lock-notebook').click();
    await until(() => q('.dialog [name="password"]'), 'lock dialog');
    q('.dialog [name="password"]').value = 'another long pw';
    q('.dialog [name="confirm"]').value = 'another long pw';
    q('.dialog form').dispatchEvent(new Event('submit', { cancelable: true }));
    await answer(false, 'warning');
    await sleep(20);
    expect(requests).not.toContain('PUT /n/nb/contentlock');
    expect(await counts()).toEqual({ nb: 2, other: 1 });
  });
});

describe('notebook delete', () => {
  test('removes the notebook\'s local records after the delete succeeds', async () => {
    await seed();
    const sel = $('notebooks');
    sel.value = '__delete__';
    sel.dispatchEvent(new Event('change'));
    await answer(true, 'delete confirmation');
    await until(() => dialogText().includes('being deleted'), 'unsynced warning');
    await answer(true, 'unsynced warning');
    await until(() => requests.includes('DELETE /api/v1/notebooks/nb'), 'delete request');
    await sleep(50);
    expect(await counts()).toEqual({ nb: 0, other: 1 });
  });
});
