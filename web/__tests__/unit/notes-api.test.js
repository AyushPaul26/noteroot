import { jest } from '@jest/globals';
import {
  getTree, createNote, deleteNote, moveNote, createFolder, moveFolder,
  deleteFolder, getFolderPrefs, setFolderPref, listTrash, restoreTrash, getNote, getSource, getRaw,
  deleteTrashEntry, setTrashRetention, purgeTrash,
  restoreTrashFolder, deleteTrashFolder,
  saveNote, replayUpdate, replayCreate, exportNotebook, exportSelection, importNotebook, createBackup, resourceStats,
  createNotebook, renameNotebook, deleteNotebook,
  listResources, deleteResource, verifyResource, listResourceRefs, fetchResourceFromUrl, listTags, listKarakeepBookmarks,
  lockStatus, setLock, removeLock, unlock, relock,
  createExportJob, exportJobStatus, exportJobDownloadUrl, cancelExportJob, exportNotebookReady,
  createImportJob, importJobStatus, cancelImportJob, importNotebookResumable,
  uploadImportArchive, completeImportJob,
  getSidebarHidden, putSidebarHidden,
} from '../../lib/notes-api.js';
import { setOnline, isOnline, OFFLINE_CACHE_NAME } from '../../lib/offline.js';
import { resetExclusions, isOfflineEligible, excludeScope } from '../../lib/offline-policy.js';
import { IDBFactory } from 'fake-indexeddb';
import { openOfflineStore } from '../../lib/offline-store.js';
import { configureOfflineWrites, PLAIN_MARKER_KEY } from '../../lib/offline-writes.js';

afterEach(() => setOnline(true));

function mockFetch(responses) {
  const calls = [];
  const f = jest.fn(async (url, init) => {
    calls.push({ url, init });
    const next = responses.shift() ?? { status: 200, body: {} };
    if (next.throwError) throw next.throwError;
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      statusText: next.statusText || '',
      headers: { get: () => '' },
      json: async () => { if (next.body === undefined) throw new Error('no body'); return next.body; },
      clone() { return this; },
    };
  });
  f.calls = calls;
  return f;
}

test('getTree', async () => {
  const f = mockFetch([{ status: 200, body: { children: [] } }]);
  expect(await getTree('my nb', f)).toEqual({ children: [] });
  expect(f.calls[0].url).toBe('/n/my%20nb/tree');
  expect(f.calls[0].init.method).toBe('GET');
  expect(f.calls[0].init.body).toBeUndefined();
});

test('createNote is create-only markdown', async () => {
  const f = mockFetch([{ status: 200, body: { sha: 's' } }]);
  await createNote('nb', 'a b/c.md', '# c', f);
  const { url, init } = f.calls[0];
  expect(url).toBe('/n/nb/note?path=a%20b%2Fc.md');
  expect(init.method).toBe('PUT');
  expect(init.body).toBe('# c');
  expect(init.headers['If-None-Match']).toBe('*');
  expect(init.headers['Content-Type']).toMatch(/markdown/);
});

test('createNote surfaces 412 as an error with status', async () => {
  const f = mockFetch([{ status: 412, body: { error: 'precondition failed', currentSha: 'abc' } }]);
  await expect(createNote('nb', 'a.md', 'x', f)).rejects.toMatchObject({
    message: 'precondition failed', status: 412, currentSha: 'abc',
  });
});

test('deleteNote fetches the sha then sends If-Match', async () => {
  const f = mockFetch([{ status: 200, body: { sha: 'deadbeef' } }, { status: 200, body: { trashed: ['t'] } }]);
  expect(await deleteNote('nb', 'a.md', f)).toEqual({ trashed: ['t'] });
  expect(f.calls[0].url).toBe('/n/nb/note?path=a.md');
  expect(f.calls[1].init.method).toBe('DELETE');
  expect(f.calls[1].init.headers['If-Match']).toBe('"deadbeef"');
  expect(f.calls[1].init.headers['Content-Type']).toBe('application/json');
});

test('deleteNote with a baseSha skips the lookup and guards with it', async () => {
  const f = mockFetch([{ status: 200, body: { trashed: ['t'] } }]);
  await deleteNote('nb', 'a.md', f, { baseSha: 'known' });
  expect(f).toHaveBeenCalledTimes(1);
  expect(f.calls[0].init.method).toBe('DELETE');
  expect(f.calls[0].init.headers['If-Match']).toBe('"known"');
});

test('deleteNote stops when the lookup fails', async () => {
  const f = mockFetch([{ status: 404, body: { error: 'not found' } }]);
  await expect(deleteNote('nb', 'ghost.md', f)).rejects.toMatchObject({ status: 404 });
  expect(f).toHaveBeenCalledTimes(1);
});

test('moveNote / moveFolder / createFolder send JSON bodies', async () => {
  const f = mockFetch([{ status: 200, body: {} }, { status: 200, body: {} }, { status: 201, body: {} }]);
  await moveNote('nb', 'a.md', 'b.md', f);
  await moveFolder('nb', 'a', 'b', f);
  await createFolder('nb', 'x/y', f);
  expect(f.calls.map((c) => [c.init.method, c.url])).toEqual([
    ['PATCH', '/n/nb/note'], ['PATCH', '/n/nb/folder'], ['POST', '/n/nb/folder'],
  ]);
  expect(JSON.parse(f.calls[0].init.body)).toEqual({ from: 'a.md', to: 'b.md' });
  expect(JSON.parse(f.calls[1].init.body)).toEqual({ from: 'a', to: 'b' });
  expect(JSON.parse(f.calls[2].init.body)).toEqual({ path: 'x/y' });
  for (const c of f.calls) expect(c.init.headers['Content-Type']).toBe('application/json');
});

test('deleteFolder uses the path query', async () => {
  const f = mockFetch([{ status: 200, body: { trashed: [] } }]);
  await deleteFolder('nb', 'a b', f);
  expect(f.calls[0].url).toBe('/n/nb/folder?path=a%20b');
  expect(f.calls[0].init.method).toBe('DELETE');
});

describe('folder prefs (server-side icon/color)', () => {
  test('getFolderPrefs GETs and unwraps prefs, defaulting to {}', async () => {
    const f = mockFetch([
      { status: 200, body: { prefs: { work: { emoji: '💼', color: '#aabbcc' } } } },
      { status: 200, body: {} },
    ]);
    expect(await getFolderPrefs('my nb', f)).toEqual({ work: { emoji: '💼', color: '#aabbcc' } });
    expect(f.calls[0].url).toBe('/n/my%20nb/folder-prefs');
    expect(f.calls[0].init.method).toBe('GET');
    expect(await getFolderPrefs('nb', f)).toEqual({});
  });

  test('setFolderPref PUTs path/emoji/color as JSON, defaulting unset parts', async () => {
    const f = mockFetch([{ status: 200, body: {} }, { status: 200, body: {} }]);
    await setFolderPref('nb', 'work', { emoji: '💼', color: '#aabbcc' }, f);
    expect(f.calls[0].url).toBe('/n/nb/folder-prefs');
    expect(f.calls[0].init.method).toBe('PUT');
    expect(f.calls[0].init.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(f.calls[0].init.body)).toEqual({ path: 'work', emoji: '💼', color: '#aabbcc' });

    await setFolderPref('nb', 'work', {}, f); // clearing: no emoji/color given
    expect(JSON.parse(f.calls[1].init.body)).toEqual({ path: 'work', emoji: '', color: '' });
  });

  test('setFolderPref surfaces a server error', async () => {
    const f = mockFetch([{ status: 400, body: { error: 'path is required' } }]);
    await expect(setFolderPref('nb', '', { emoji: 'x' }, f)).rejects.toMatchObject({
      status: 400, message: 'path is required',
    });
  });
});

test('listTrash returns entries with the notebook retention', async () => {
  const f = mockFetch([
    { status: 200, body: { entries: [{ name: 'n' }], retentionDays: 30 } },
    { status: 200, body: {} },
    { status: 200, body: { entries: [], retentionDays: 'nonsense' } },
  ]);
  expect(await listTrash('nb', f)).toEqual({ entries: [{ name: 'n' }], retentionDays: 30 });
  // A server that says nothing means "never purge", not "purge today".
  expect(await listTrash('nb', f)).toEqual({ entries: [], retentionDays: 0 });
  expect(await listTrash('nb', f)).toEqual({ entries: [], retentionDays: 0 });
});

test('deleteTrashEntry removes one entry by name', async () => {
  const f = mockFetch([{ status: 200, body: { deleted: 'a.md' } }]);
  expect(await deleteTrashEntry('nb', 'a b.md', f)).toEqual({ deleted: 'a.md' });
  expect(f.calls[0].url).toBe('/n/nb/trash?name=a%20b.md');
  expect(f.calls[0].init.method).toBe('DELETE');
  expect(f.calls[0].init.headers['Content-Type']).toBe('application/json');
});

test('setTrashRetention PUTs the day count as JSON', async () => {
  const f = mockFetch([
    { status: 200, body: { retentionDays: 7, purged: 2 } },
    { status: 200, body: { retentionDays: 0, purged: 0 } },
  ]);
  expect(await setTrashRetention('nb', 7, f)).toEqual({ retentionDays: 7, purged: 2 });
  await setTrashRetention('nb', '0', f); // a select hands over strings
  expect(f.calls[0].url).toBe('/n/nb/trash/settings');
  expect(f.calls[0].init.method).toBe('PUT');
  expect(JSON.parse(f.calls[0].init.body)).toEqual({ retentionDays: 7 });
  expect(JSON.parse(f.calls[1].init.body)).toEqual({ retentionDays: 0 });
});

test('purgeTrash sweeps by retention, or empties with all', async () => {
  const f = mockFetch([
    { status: 200, body: { purged: 1 } },
    { status: 200, body: { purged: 9 } },
    { status: 200, body: { purged: 0 } },
  ]);
  expect(await purgeTrash('nb', {}, f)).toEqual({ purged: 1 });
  await purgeTrash('nb', { all: true }, f);
  await purgeTrash('nb', undefined, f);
  expect(f.calls.map((c) => c.url)).toEqual([
    '/n/nb/trash/purge', '/n/nb/trash/purge?all=1', '/n/nb/trash/purge',
  ]);
  expect(f.calls[0].init.method).toBe('POST');
});

test('restoreTrash posts the entry name', async () => {
  const f = mockFetch([{ status: 200, body: { path: 'a.md' } }]);
  expect(await restoreTrash('nb', 'x y', f)).toEqual({ path: 'a.md' });
  expect(f.calls[0].url).toBe('/n/nb/trash/restore?name=x%20y');
  expect(f.calls[0].init.method).toBe('POST');
});

test('error falls back to statusText, then a generic message; non-JSON bodies are fine', async () => {
  const f = mockFetch([
    { status: 500, statusText: 'Server Error', body: undefined },
    { status: 502, statusText: '', body: undefined },
  ]);
  await expect(createFolder('nb', 'a', f)).rejects.toThrow('Server Error');
  await expect(createFolder('nb', 'a', f)).rejects.toThrow('request failed (502)');
});

test('success with an empty body returns {}', async () => {
  const f = mockFetch([{ status: 204, body: undefined }]);
  expect(await moveNote('nb', 'a', 'b', f)).toEqual({});
});

test('uses the global fetch by default', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = mockFetch([{ status: 200, body: { children: [] } }]);
  try {
    expect(await getTree('nb')).toEqual({ children: [] });
  } finally {
    globalThis.fetch = real;
  }
});

test('getNote fetches the rendered view', async () => {
  const f = mockFetch([{ status: 200, body: { html: '<p>', sha: 's', title: 't' } }]);
  expect(await getNote('nb', 'a b.md', f)).toEqual({ html: '<p>', sha: 's', title: 't' });
  expect(f.calls[0].url).toBe('/n/nb/note?path=a%20b.md');
  expect(f.calls[0].init.method).toBe('GET');
});

describe('getSource / getRaw', () => {
  const raw = (over = {}) => jest.fn(async () => ({
    ok: true,
    status: 200,
    headers: { get: (n) => ({ ETag: 'W/"abc123"', 'Last-Modified': 'Wed, 21 Oct 2026 07:28:00 GMT' })[n] },
    text: async () => 'body text',
    clone() { return this; },
    ...over,
  }));

  test('reads text, ETag sha and Last-Modified from one response', async () => {
    const f = raw();
    expect(await getSource('nb', 'a b.md', f)).toEqual({
      text: 'body text',
      sha: 'abc123',
      modified: Date.parse('Wed, 21 Oct 2026 07:28:00 GMT'),
    });
    expect(f.mock.calls[0][0]).toBe('/n/nb/raw?path=a%20b.md');
  });

  test('missing or unusable headers yield nulls, not errors', async () => {
    const f = jest.fn(async () => ({ ok: true, status: 200, text: async () => 'x', clone() { return this; } }));
    expect(await getSource('nb', 'a.md', f)).toEqual({ text: 'x', sha: null, modified: null });
    const g = jest.fn(async () => ({ ok: true, status: 200, headers: { get: () => '' }, text: async () => 'y', clone() { return this; } }));
    expect(await getSource('nb', 'a.md', g)).toEqual({ text: 'y', sha: null, modified: null });
  });

  test('a non-ok response throws with status and message', async () => {
    const f = jest.fn(async () => ({ ok: false, status: 404, statusText: 'Not Found', json: async () => ({ error: 'missing' }) }));
    await expect(getSource('nb', 'x.md', f)).rejects.toMatchObject({ status: 404, message: 'missing' });
  });

  test('getRaw returns just the text', async () => {
    const f = raw();
    expect(await getRaw('nb', 'a.md', f)).toBe('body text');
  });
});

describe('saveNote guards', () => {
  test('baseSha sends If-Match and no force', async () => {
    const f = mockFetch([{ status: 200, body: { sha: 'next' } }]);
    await saveNote('nb', 'a.md', 'x', { baseSha: 'old' }, f);
    expect(f.calls[0].url).toBe('/n/nb/note?path=a.md');
    expect(f.calls[0].init.headers['If-Match']).toBe('"old"');
    expect(f.calls[0].init.headers['If-None-Match']).toBeUndefined();
  });
  test('force appends force=1; createOnly sets If-None-Match', async () => {
    const f = mockFetch([{ status: 200, body: {} }]);
    await saveNote('nb', 'a.md', 'x', { force: true, createOnly: true }, f);
    expect(f.calls[0].url).toBe('/n/nb/note?path=a.md&force=1');
    expect(f.calls[0].init.headers['If-None-Match']).toBe('*');
  });
});

describe('saveNote offline (#151)', () => {
  let store;
  let storage;
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

  beforeEach(async () => {
    resetExclusions();
    const m = new Map([[PLAIN_MARKER_KEY, JSON.stringify(['nb'])]]);
    storage = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
    store = await openOfflineStore({ indexedDB: new IDBFactory(), storage: null, log: { debug() {}, warn() {} } });
    configureOfflineWrites({
      getStore: async () => store, storage, fetchEncryptionStatus: async () => ({ enabled: false }),
      log: { debug() {}, warn() {} },
    });
  });
  afterEach(() => {
    configureOfflineWrites(null);
    store.close();
    warn.mockClear();
  });

  test('offline: nothing is sent, the edit is kept locally and queued with its base sha', async () => {
    setOnline(false);
    const f = mockFetch([]);
    const res = await saveNote('nb', 'a.md', 'edited', { baseSha: 'sha0' }, f);
    expect(res).toEqual({ queued: true, path: 'a.md', sha: null });
    expect(f).not.toHaveBeenCalled();
    expect((await store.listOutbox())[0]).toMatchObject({ type: 'update', path: 'a.md', baseSha: 'sha0' });
    expect((await store.getNote('nb', 'a.md')).content).toBe('edited');
  });

  test('offline saves coalesce into one update with the original base sha', async () => {
    setOnline(false);
    await saveNote('nb', 'a.md', 'one', { baseSha: 'sha0' });
    await saveNote('nb', 'a.md', 'two', { baseSha: 'sha0' });
    const ops = await store.listOutbox();
    expect(ops).toHaveLength(1);
    expect(ops[0].baseSha).toBe('sha0');
    expect((await store.getNote('nb', 'a.md')).content).toBe('two');
  });

  test('a network error on an online-believed save queues it instead of losing it', async () => {
    const f = mockFetch([{ throwError: new TypeError('Failed to fetch') }]);
    const res = await saveNote('nb', 'a.md', 'edited', { baseSha: 'sha0' }, f);
    expect(res.queued).toBe(true);
    expect(f.calls[0].init.headers['If-Match']).toBe('"sha0"');
    expect(isOnline()).toBe(true);
    expect(await store.listOutbox()).toHaveLength(1);
  });

  test.each([[412, { currentSha: 'x' }], [500, {}], [403, {}], [404, {}]])('a %i answer is the server\'s refusal and is never queued', async (status, body) => {
    const f = mockFetch([{ status, body }]);
    await expect(saveNote('nb', 'a.md', 'x', { baseSha: 's' }, f)).rejects.toMatchObject({ status });
    expect(await store.listOutbox()).toEqual([]);
  });

  test('online behaviour is unchanged: headers, result and the 412 currentSha', async () => {
    const ok = mockFetch([{ status: 200, body: { path: 'a.md', sha: 'n1' } }]);
    expect(await saveNote('nb', 'a.md', 'x', { baseSha: 'old' }, ok)).toEqual({ path: 'a.md', sha: 'n1' });
    expect(ok.calls[0].init).toEqual({
      method: 'PUT', body: 'x',
      headers: { Accept: 'application/json', 'Content-Type': 'text/markdown; charset=utf-8', 'If-Match': '"old"' },
    });
    const bad = mockFetch([{ status: 412, body: { error: 'changed', currentSha: 'cur' } }]);
    await expect(saveNote('nb', 'a.md', 'x', { baseSha: 'old' }, bad)).rejects.toMatchObject({ status: 412, currentSha: 'cur' });
  });

  test('createOnly and force are never queued: offline they fail as before, a network error propagates', async () => {
    setOnline(false);
    await expect(saveNote('nb', 'new.md', 'x', { createOnly: true })).rejects.toMatchObject({ offline: true });
    await expect(saveNote('nb', 'a.md', 'x', { baseSha: 's', force: true })).rejects.toMatchObject({ offline: true });
    setOnline(true);
    const f = mockFetch([{ throwError: new TypeError('Failed to fetch') }]);
    await expect(saveNote('nb', 'new.md', 'x', { createOnly: true }, f)).rejects.toBeInstanceOf(TypeError);
    expect(await store.listOutbox()).toEqual([]);
  });

  test('an excluded notebook is refused with the explanation, offline and on a network error', async () => {
    excludeScope('nb', '', 'encryption');
    setOnline(false);
    await expect(saveNote('nb', 'a.md', 'x', { baseSha: 's' })).rejects.toMatchObject({ excluded: true });
    setOnline(true);
    const f = mockFetch([{ throwError: new TypeError('Failed to fetch') }]);
    await expect(saveNote('nb', 'a.md', 'x', { baseSha: 's' }, f)).rejects.toMatchObject({ excluded: true });
    expect(await store.listOutbox()).toEqual([]);
  });

  test('a background write can opt out of queueing', async () => {
    setOnline(false);
    await expect(saveNote('nb', 'a.md', 'x', { baseSha: 's', queueOffline: false })).rejects.toMatchObject({ offline: true });
    setOnline(true);
    const f = mockFetch([{ throwError: new TypeError('Failed to fetch') }]);
    await expect(saveNote('nb', 'a.md', 'x', { baseSha: 's', queueOffline: false }, f)).rejects.toBeInstanceOf(TypeError);
    expect(await store.listOutbox()).toEqual([]);
  });

  test('other mutations still refuse offline', async () => {
    setOnline(false);
    await expect(createFolder('nb', 'f')).rejects.toMatchObject({ offline: true });
    await expect(setTrashRetention('nb', 3)).rejects.toMatchObject({ offline: true });
  });

  test('an online save supersedes a queued edit of the same note', async () => {
    setOnline(false);
    await saveNote('nb', 'a.md', 'offline', { baseSha: 'sha0' });
    setOnline(true);
    const f = mockFetch([{ status: 200, body: { sha: 'sha1' } }]);
    await saveNote('nb', 'a.md', 'online', { baseSha: 'sha0' }, f);
    expect(await store.listOutbox()).toEqual([]);
    expect(await store.getNote('nb', 'a.md')).toMatchObject({ content: 'online', baseSha: 'sha1', dirty: false });
  });

  test('a failure while reconciling does not fail an online save that went through', async () => {
    setOnline(false);
    await saveNote('nb', 'a.md', 'offline', { baseSha: 'sha0' });
    setOnline(true);
    jest.spyOn(store, 'listOutbox').mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'Boom' }));
    const f = mockFetch([{ status: 200, body: { sha: 'sha1' } }]);
    expect(await saveNote('nb', 'a.md', 'online', { baseSha: 'sha0' }, f)).toEqual({ sha: 'sha1' });
    expect(warn).toHaveBeenCalledWith('[notes-api] a queued edit could not be reconciled with the saved note', 'Boom');
  });

  test('getSource prefers the unsynced local edit and keeps the sha it started from', async () => {
    setOnline(false);
    await saveNote('nb', 'a.md', 'mine', { baseSha: 'sha0' });
    setOnline(true);
    const f = jest.fn();
    expect(await getSource('nb', 'a.md', f)).toEqual({ text: 'mine', sha: 'sha0', modified: expect.any(Number), local: true });
    expect(f).not.toHaveBeenCalled();
    expect(await getRaw('nb', 'a.md', f)).toBe('mine');
  });

  test('getSource can be told to read the server (the "reload, lose mine" path)', async () => {
    setOnline(false);
    await saveNote('nb', 'a.md', 'mine', { baseSha: 'sha0' });
    setOnline(true);
    const f = jest.fn(async () => ({
      ok: true, status: 200, headers: { get: (k) => (k === 'ETag' ? '"srv"' : '') }, text: async () => 'server', clone() { return this; },
    }));
    expect(await getSource('nb', 'a.md', f, { preferLocal: false })).toMatchObject({ text: 'server', sha: 'srv' });
  });
});

describe('notebook transfer', () => {
  test('exportNotebook returns the blob and reports failures', async () => {
    const blob = new Blob(['x']);
    const f = jest.fn(async () => ({ ok: true, status: 200, blob: async () => blob }));
    expect(await exportNotebook('nb', f)).toBe(blob);
    expect(f.mock.calls[0][0]).toBe('/n/nb/export');

    const g = jest.fn(async () => ({ ok: false, status: 500, statusText: '', json: async () => ({ error: 'boom' }) }));
    await expect(exportNotebook('nb', g)).rejects.toMatchObject({ message: 'boom', status: 500 });
  });

  test('exportSelection encodes every path and the attachments flag', async () => {
    const blob = new Blob(['x']);
    const f = jest.fn(async () => ({ ok: true, status: 200, blob: async () => blob }));
    expect(await exportSelection('my nb', ['a.md', 'dir/b.md'], {}, f)).toBe(blob);
    expect(f.mock.calls[0][0]).toBe('/n/my%20nb/export/selection?path=a.md&path=dir%2Fb.md');

    await exportSelection('nb', ['a.md'], { attachments: true }, f);
    expect(f.mock.calls[1][0]).toBe('/n/nb/export/selection?path=a.md&attachments=1');

    const g = jest.fn(async () => ({ ok: false, status: 404, statusText: '', json: async () => ({ error: 'nothing to export' }) }));
    await expect(exportSelection('nb', ['a.md'], {}, g)).rejects.toMatchObject({ message: 'nothing to export', status: 404 });
  });

  test('importNotebook posts the file multipart, with an optional dry run', async () => {
    const f = mockFetch([{ status: 200, body: { entries: [] } }, { status: 200, body: { dryRun: true } }]);
    const file = new File(['x'], 'notes.tar.gz', { type: 'application/gzip' });
    await importNotebook('nb', file, { dryRun: true }, f);
    await importNotebook('nb', file, {}, f);
    expect(f.calls[0].url).toBe('/n/nb/import?dry_run=true');
    expect(f.calls[1].url).toBe('/n/nb/import');
    expect(f.calls[0].init.body).toBeInstanceOf(FormData);
    expect(f.calls[0].init.body.get('file').name).toBe('notes.tar.gz');
  });

  test('importNotebook names a file-less upload', async () => {
    const f = mockFetch([{ status: 200, body: {} }]);
    const headless = new File(['x'], '');
    await importNotebook('nb', headless, {}, f);
    expect(f.calls[0].init.body.get('file').name).toBe('import.tar.gz');
  });

  test('createBackup and resourceStats hit the right endpoints', async () => {
    const f = mockFetch([{ status: 200, body: { createdAt: 'x' } }, { status: 200, body: { usedBytes: 1 } }]);
    expect(await createBackup('nb', f)).toEqual({ createdAt: 'x' });
    expect(await resourceStats('nb', f)).toEqual({ usedBytes: 1 });
    expect(f.calls[0].url).toBe('/n/nb/backup');
    expect(f.calls[0].init.method).toBe('POST');
    expect(f.calls[0].init.headers['Content-Type']).toBe('application/json');
    expect(f.calls[1].url).toBe('/n/nb/resources/stats');
    expect(f.calls[1].init.method).toBe('GET');
  });
});

describe('notebook CRUD', () => {
  test('createNotebook POSTs slug and name as JSON', async () => {
    const f = mockFetch([{ status: 201, body: { slug: 'new-nb', name: 'new-nb' } }]);
    expect(await createNotebook('new-nb', 'My Notebook', f)).toEqual({ slug: 'new-nb', name: 'new-nb' });
    expect(f.calls[0].url).toBe('/api/v1/notebooks');
    expect(f.calls[0].init.method).toBe('POST');
    expect(f.calls[0].init.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(f.calls[0].init.body)).toEqual({ slug: 'new-nb', name: 'My Notebook' });
  });

  test('renameNotebook PATCHes the new slug', async () => {
    const f = mockFetch([{ status: 200, body: { slug: 'renamed' } }]);
    expect(await renameNotebook('old', 'renamed', f)).toEqual({ slug: 'renamed' });
    expect(f.calls[0].url).toBe('/api/v1/notebooks/old');
    expect(f.calls[0].init.method).toBe('PATCH');
    expect(f.calls[0].init.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(f.calls[0].init.body)).toEqual({ slug: 'renamed' });
  });

  test('deleteNotebook DELETEs and reports the archive path', async () => {
    const f = mockFetch([{ status: 200, body: { deleted: 'gone', archived: '/d/notebooks/.archive/gone-1' } }]);
    expect(await deleteNotebook('gone', f)).toEqual({
      deleted: 'gone', archived: '/d/notebooks/.archive/gone-1',
    });
    expect(f.calls[0].url).toBe('/api/v1/notebooks/gone');
    expect(f.calls[0].init.method).toBe('DELETE');
    expect(f.calls[0].init.headers['Content-Type']).toBe('application/json');
    expect(f.calls[0].init.body).toBeUndefined();
  });

  test('notebook errors surface status and message', async () => {
    const f = mockFetch([{ status: 409, body: { error: 'already exists' } }]);
    await expect(createNotebook('dup', '', f)).rejects.toMatchObject({
      message: 'already exists', status: 409,
    });
  });
});

test('every client falls back to the global fetch and default options', async () => {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = jest.fn(async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      statusText: '',
      json: async () => ({}),
      text: async () => '',
      blob: async () => new Blob([]),
      headers: { get: () => null },
      clone() { return this; },
    };
  });
  try {
    await getTree('nb');
    await getNote('nb', 'a.md');
    await getRaw('nb', 'a.md');
    await getSource('nb', 'a.md');
    await saveNote('nb', 'a.md', 'x');
    await createNote('nb', 'a.md', 'x');
    await deleteNote('nb', 'a.md');
    await moveNote('nb', 'a.md', 'b.md');
    await createFolder('nb', 'f');
    await moveFolder('nb', 'f', 'g');
    await deleteFolder('nb', 'f');
    await getFolderPrefs('nb');
    await setFolderPref('nb', 'f', { emoji: 'x' });
    await verifyResource('nb', 'a');
    await listResourceRefs('nb', 'a');
    await listTrash('nb');
    await deleteTrashEntry('nb', 'x.md');
    await setTrashRetention('nb', 7);
    await purgeTrash('nb');
    await restoreTrash('nb', 't');
    await exportNotebook('nb');
    await importNotebook('nb', new File(['x'], 'n.tar.gz'));
    await createBackup('nb');
    await resourceStats('nb');
    await createNotebook('nb2');
    await renameNotebook('nb2', 'nb3');
    await deleteNotebook('nb3');
    expect(calls.length).toBeGreaterThan(0);
  } finally {
    globalThis.fetch = real;
  }
});

describe('trash folder bulk actions', () => {
  test('restoreTrashFolder scopes to a folder, all, or the notebook', async () => {
    const f = mockFetch([
      { status: 200, body: { restored: 1 } },
      { status: 200, body: { restored: 2 } },
      { status: 200, body: { restored: 3 } },
    ]);
    expect(await restoreTrashFolder('nb', { path: 'work/deep' }, f)).toEqual({ restored: 1 });
    expect(await restoreTrashFolder('nb', { all: true }, f)).toEqual({ restored: 2 });
    expect(await restoreTrashFolder('nb', {}, f)).toEqual({ restored: 3 });
    expect(f.calls[0].url).toBe('/n/nb/trash/restore-folder?path=work%2Fdeep');
    expect(f.calls[1].url).toBe('/n/nb/trash/restore-folder?all=1');
    expect(f.calls[2].url).toBe('/n/nb/trash/restore-folder');
    for (const c of f.calls) {
      expect(c.init.method).toBe('POST');
      expect(c.init.headers['Content-Type']).toBe('application/json');
    }
  });

  test('deleteTrashFolder deletes one folder path for good', async () => {
    const f = mockFetch([{ status: 200, body: { purged: 4 } }]);
    expect(await deleteTrashFolder('nb', 'work/ideas', f)).toEqual({ purged: 4 });
    expect(f.calls[0].url).toBe('/n/nb/trash/folder?path=work%2Fideas');
    expect(f.calls[0].init.method).toBe('DELETE');
  });
});

describe('tags', () => {
  test('listTags GETs the notebook tag map', async () => {
    const f = mockFetch([{ status: 200, body: { tags: { a: ['x.md'] } } }]);
    expect(await listTags('my nb', f)).toEqual({ tags: { a: ['x.md'] } });
    expect(f.calls[0].url).toBe('/n/my%20nb/tags');
  });

  test('listTags polls a 202 build answer until the tags arrive and reports each progress', async () => {
    const f = mockFetch([
      { status: 202, body: { building: true, indexed: 10, total: 100 } },
      { status: 202, body: { building: true, indexed: 60, total: 100 } },
      { status: 200, body: { tags: { a: ['x.md'] } } },
    ]);
    const seen = [];
    const sleep = jest.fn(async () => {});
    const out = await listTags('nb', f, { onProgress: (p) => seen.push([p.indexed, p.total]), sleep });
    expect(out).toEqual({ tags: { a: ['x.md'] } });
    expect(seen).toEqual([[10, 100], [60, 100]]);
    expect(f.calls).toHaveLength(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  test('listTags stops polling when the caller no longer wants the answer', async () => {
    const f = mockFetch([
      { status: 202, body: { building: true, indexed: 1, total: 9 } },
      { status: 202, body: { building: true, indexed: 2, total: 9 } },
    ]);
    const out = await listTags('nb', f, { sleep: async () => {}, cancelled: () => true });
    expect(out).toEqual({ tags: {} });
    expect(f.calls).toHaveLength(1);
  });

  test('listTags surfaces a failure while polling', async () => {
    const f = mockFetch([
      { status: 202, body: { building: true, indexed: 1, total: 9 } },
      { status: 500, body: { error: 'index update failed' } },
    ]);
    await expect(listTags('nb', f, { sleep: async () => {} })).rejects.toThrow('index update failed');
  });
});

describe('resource attachments', () => {
  test('listResources scopes the state and limit', async () => {
    const f = mockFetch([{ status: 200, body: { resources: [] } }]);
    expect(await listResources('my nb', undefined, f)).toEqual({ resources: [] });
    expect(f.calls[0].url).toBe('/n/my%20nb/resources?state=committed&limit=500');
    expect(f.calls[0].init.method).toBe('GET');
    await listResources('nb', 'reserved', f);
    expect(f.calls[1].url).toBe('/n/nb/resources?state=reserved&limit=500');
  });

  test('listKarakeepBookmarks GETs the per-notebook listing', async () => {
    const f = mockFetch([{ status: 200, body: { bookmarks: [] } }]);
    expect(await listKarakeepBookmarks('my nb', f)).toEqual({ bookmarks: [] });
    expect(f.calls[0].url).toBe('/n/my%20nb/integrations/karakeep/bookmarks');
    expect(f.calls[0].init.method).toBe('GET');
  });

  test('deleteResource DELETEs by SHA', async () => {
    const f = mockFetch([{ status: 204 }]);
    expect(await deleteResource('my nb', 'a/b', f)).toEqual({});
    expect(f.calls[0].url).toBe('/n/my%20nb/resources/a%2Fb');
    expect(f.calls[0].init.method).toBe('DELETE');
    expect(f.calls[0].init.headers.Accept).toBe('application/json');
  });

  test('deleteResource surfaces a failure', async () => {
    const f = mockFetch([{ status: 404, body: { error: 'no such resource' } }]);
    await expect(deleteResource('nb', 'x', f)).rejects.toThrow('no such resource');
  });

  test('verifyResource GETs the per-sha verify endpoint', async () => {
    const f = mockFetch([{ status: 200, body: { sha: 'a', status: 'ok', size: 10 } }]);
    expect(await verifyResource('my nb', 'a', f)).toEqual({ sha: 'a', status: 'ok', size: 10 });
    expect(f.calls[0].url).toBe('/n/my%20nb/resources/a/verify');
    expect(f.calls[0].init.method).toBe('GET');
  });

  test('listResourceRefs GETs the per-sha refs endpoint', async () => {
    const f = mockFetch([{ status: 200, body: { refs: ['a.md', 'b.md'] } }]);
    expect(await listResourceRefs('my nb', 'a/b', f)).toEqual({ refs: ['a.md', 'b.md'] });
    expect(f.calls[0].url).toBe('/n/my%20nb/resources/a%2Fb/refs');
    expect(f.calls[0].init.method).toBe('GET');
  });

  test('fetchResourceFromUrl POSTs the url as JSON', async () => {
    const f = mockFetch([{ status: 201, body: { sha: 'a', filename: 'x.png', size: 10, mime: 'image/png', created: true } }]);
    const res = await fetchResourceFromUrl('my nb', 'https://example.com/x.png', f);
    expect(res).toEqual({ sha: 'a', filename: 'x.png', size: 10, mime: 'image/png', created: true });
    expect(f.calls[0].url).toBe('/n/my%20nb/resources/fetch');
    expect(f.calls[0].init.method).toBe('POST');
    expect(JSON.parse(f.calls[0].init.body)).toEqual({ url: 'https://example.com/x.png' });
    expect(f.calls[0].init.headers['Content-Type']).toBe('application/json');
  });

  test('fetchResourceFromUrl surfaces a failure', async () => {
    const f = mockFetch([{ status: 502, body: { error: 'fetch failed: refused' } }]);
    await expect(fetchResourceFromUrl('nb', 'https://example.com/x.png', f)).rejects.toThrow('fetch failed: refused');
  });
});

describe('content locks', () => {
  test('lockStatus omits path and kind when not given', async () => {
    const f = mockFetch([{ status: 200, body: { locked: false, unlocked: true } }]);
    expect(await lockStatus('my nb', '', '', f)).toEqual({ locked: false, unlocked: true });
    expect(f.calls[0].url).toBe('/n/my%20nb/contentlock');
    expect(f.calls[0].init.method).toBe('GET');
  });

  test('lockStatus passes path and kind as a query', async () => {
    const f = mockFetch([{ status: 200, body: {} }]);
    await lockStatus('nb', 'a/b.md', 'note', f);
    expect(f.calls[0].url).toBe('/n/nb/contentlock?path=a%2Fb.md&kind=note');
  });

  test('lockStatus encodes a notebook-level path', async () => {
    const f = mockFetch([{ status: 200, body: {} }]);
    await lockStatus('nb', '', 'notebook', f);
    expect(f.calls[0].url).toBe('/n/nb/contentlock?kind=notebook');
  });

  test('setLock PUTs a JSON body', async () => {
    const f = mockFetch([{ status: 200, body: { locked: true } }]);
    await setLock('nb', 'dir', 'folder', 'hunter2', f);
    const { url, init } = f.calls[0];
    expect(url).toBe('/n/nb/contentlock');
    expect(init.method).toBe('PUT');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(init.body)).toEqual({ path: 'dir', kind: 'folder', password: 'hunter2' });
  });

  test('setLock surfaces 423 when the target is already locked', async () => {
    const f = mockFetch([{ status: 423, body: { error: 'locked' } }]);
    await expect(setLock('nb', 'a.md', 'note', 'pw', f)).rejects.toMatchObject({ status: 423 });
  });

  test('removeLock DELETEs with path and kind', async () => {
    const f = mockFetch([{ status: 200, body: { locked: false } }]);
    await removeLock('nb', 'a/b', 'folder', f);
    expect(f.calls[0].url).toBe('/n/nb/contentlock?path=a%2Fb&kind=folder');
    expect(f.calls[0].init.method).toBe('DELETE');
  });

  test('unlock POSTs the password', async () => {
    const f = mockFetch([{ status: 200, body: { unlocked: true } }]);
    await unlock('nb', 'a.md', 'secr3t', 'note', f);
    const { url, init } = f.calls[0];
    expect(url).toBe('/n/nb/contentlock/unlock');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ path: 'a.md', kind: 'note', password: 'secr3t' });
  });

  test('unlock surfaces 401 for a wrong password', async () => {
    const f = mockFetch([{ status: 401, body: { error: 'wrong password' } }]);
    await expect(unlock('nb', 'a.md', 'nope', 'note', f)).rejects.toMatchObject({
      status: 401, message: 'wrong password',
    });
  });

  test('relock POSTs path and kind', async () => {
    const f = mockFetch([{ status: 200, body: { locked: true } }]);
    await relock('nb', '', 'notebook', f);
    expect(f.calls[0].url).toBe('/n/nb/contentlock/lock');
    expect(f.calls[0].init.method).toBe('POST');
    expect(JSON.parse(f.calls[0].init.body)).toEqual({ path: '', kind: 'notebook' });
  });

  // A note read before it was locked sits in the service worker's
  // offline cache (#118); engaging a lock must not leave it there.
  describe('offline copies', () => {
    let store;
    beforeEach(() => {
      store = new Map(['http://localhost/n/nb/note?path=a.md', 'http://localhost/n/other/note?path=a.md']
        .map((u) => [u, { url: u }]));
      const cache = { keys: async () => [...store.values()], delete: async (req) => store.delete(req.url) };
      globalThis.caches = { open: async () => cache };
    });
    afterEach(() => { delete globalThis.caches; });

    test('setLock purges the notebook from the offline cache', async () => {
      await setLock('nb', 'a.md', 'note', 'hunter2', mockFetch([{ status: 200, body: { locked: true } }]));
      expect([...store.keys()]).toEqual(['http://localhost/n/other/note?path=a.md']);
    });

    test('relock purges the notebook from the offline cache and still returns the reply', async () => {
      const reply = await relock('nb', '', 'notebook', mockFetch([{ status: 200, body: { locked: true } }]));
      expect(reply).toEqual({ locked: true });
      expect([...store.keys()]).toEqual(['http://localhost/n/other/note?path=a.md']);
    });

    test('a refused lock purges nothing', async () => {
      const f = mockFetch([{ status: 423, body: { error: 'locked' } }]);
      await expect(setLock('nb', 'a.md', 'note', 'pw', f)).rejects.toMatchObject({ status: 423 });
      expect(store.size).toBe(2);
    });
  });
});

describe('resumable export/import jobs', () => {
  test('createExportJob POSTs and returns the job', async () => {
    const f = mockFetch([{ status: 202, body: { id: 'abc', status: 'building' } }]);
    expect(await createExportJob('nb', f)).toEqual({ id: 'abc', status: 'building' });
    expect(f.calls[0]).toMatchObject({ url: '/n/nb/export/jobs', init: { method: 'POST' } });
  });

  test('exportJobStatus GETs the job', async () => {
    const f = mockFetch([{ status: 200, body: { status: 'done', size: 10 } }]);
    expect(await exportJobStatus('nb', 'abc', f)).toEqual({ status: 'done', size: 10 });
    expect(f.calls[0].url).toBe('/n/nb/export/jobs/abc');
  });

  test('exportJobDownloadUrl encodes slug and id', () => {
    expect(exportJobDownloadUrl('my nb', 'abc')).toBe('/n/my%20nb/export/jobs/abc/download');
  });

  test('cancelExportJob DELETEs the job', async () => {
    const f = mockFetch([{ status: 200, body: { deleted: true } }]);
    await cancelExportJob('nb', 'abc', f);
    expect(f.calls[0]).toMatchObject({ url: '/n/nb/export/jobs/abc', init: { method: 'DELETE' } });
  });

  test('exportNotebookReady polls until done and resolves with the download url', async () => {
    const f = mockFetch([
      { status: 202, body: { id: 'abc', status: 'building' } },
      { status: 200, body: { status: 'building' } },
      { status: 200, body: { status: 'done', size: 42 } },
    ]);
    const result = await exportNotebookReady('nb', f, { intervalMs: 1 });
    expect(result).toEqual({ id: 'abc', url: '/n/nb/export/jobs/abc/download', size: 42 });
    expect(f).toHaveBeenCalledTimes(3);
  });

  test('exportNotebookReady rejects when the build fails', async () => {
    const f = mockFetch([
      { status: 202, body: { id: 'abc', status: 'building' } },
      { status: 200, body: { status: 'error', error: 'disk full' } },
    ]);
    await expect(exportNotebookReady('nb', f, { intervalMs: 1 })).rejects.toThrow('disk full');
  });

  test('createImportJob / importJobStatus / cancelImportJob', async () => {
    const f = mockFetch([
      { status: 201, body: { id: 'job1', offset: 0 } },
      { status: 200, body: { id: 'job1', offset: 5 } },
      { status: 200, body: { deleted: true } },
    ]);
    expect(await createImportJob('nb', f)).toEqual({ id: 'job1', offset: 0 });
    expect(await importJobStatus('nb', 'job1', f)).toEqual({ id: 'job1', offset: 5 });
    await cancelImportJob('nb', 'job1', f);
    expect(f.calls[0]).toMatchObject({ url: '/n/nb/import/jobs', init: { method: 'POST' } });
    expect(f.calls[1].url).toBe('/n/nb/import/jobs/job1');
    expect(f.calls[2]).toMatchObject({ url: '/n/nb/import/jobs/job1', init: { method: 'DELETE' } });
  });

  function fakeFile(size) {
    return {
      size,
      slice(start, end) { return { start, end: Math.min(end, size) }; },
    };
  }

  test('importNotebookResumable uploads in chunks and completes', async () => {
    const f = mockFetch([
      { status: 201, body: { id: 'job1', offset: 0 } },
      { status: 200, body: { offset: 10 } },
      { status: 200, body: { offset: 18 } },
      { status: 200, body: { dryRun: false, entries: [{ path: 'a.md', status: 'created' }] } },
    ]);
    const file = fakeFile(18);
    const res = await importNotebookResumable('nb', file, { chunkSize: 10 }, f);
    expect(res.entries).toEqual([{ path: 'a.md', status: 'created' }]);
    expect(f.calls[1]).toMatchObject({
      url: '/n/nb/import/jobs/job1',
      init: { method: 'PATCH', headers: expect.objectContaining({ 'X-Noteroot-Offset': '0' }) },
    });
    expect(f.calls[1].init.body).toEqual({ start: 0, end: 10 });
    expect(f.calls[2].init.headers['X-Noteroot-Offset']).toBe('10');
    expect(f.calls[3]).toMatchObject({ url: '/n/nb/import/jobs/job1/complete', init: { method: 'POST' } });
  });

  test('importNotebookResumable passes dry_run through to complete', async () => {
    const f = mockFetch([
      { status: 201, body: { id: 'job1', offset: 0 } },
      { status: 200, body: { offset: 4 } },
      { status: 200, body: { dryRun: true, entries: [] } },
    ]);
    await importNotebookResumable('nb', fakeFile(4), { dryRun: true }, f);
    expect(f.calls[2].url).toBe('/n/nb/import/jobs/job1/complete?dry_run=true');
  });

  test('importNotebookResumable resyncs to the server offset on a 409', async () => {
    const f = mockFetch([
      { status: 201, body: { id: 'job1', offset: 0 } },
      { status: 409, body: { error: 'offset mismatch', offset: 4 } }, // client thought it was at 0
      { status: 200, body: { offset: 8 } }, // retried from offset 4, chunk covers 4..8
      { status: 200, body: { dryRun: false, entries: [] } },
    ]);
    await importNotebookResumable('nb', fakeFile(8), { chunkSize: 10 }, f);
    expect(f.calls[1].init.headers['X-Noteroot-Offset']).toBe('0');
    expect(f.calls[2].init.headers['X-Noteroot-Offset']).toBe('4');
    expect(f.calls[2].init.body).toEqual({ start: 4, end: 8 });
  });

  test('importNotebookResumable resyncs via a status fetch after a network error', async () => {
    const f = mockFetch([
      { status: 201, body: { id: 'job1', offset: 0 } },
      { throwError: new TypeError('network error') },
      { status: 200, body: { id: 'job1', offset: 5 } }, // status fetch after the failure
      { status: 200, body: { offset: 9 } }, // retried PATCH from the resynced offset
      { status: 200, body: { dryRun: false, entries: [] } },
    ]);
    await importNotebookResumable('nb', fakeFile(9), { chunkSize: 10 }, f);
    expect(f.calls[3].init.headers['X-Noteroot-Offset']).toBe('5');
  });

  test('importNotebookResumable gives up after maxRetries consecutive failures', async () => {
    const f = mockFetch([
      { status: 201, body: { id: 'job1', offset: 0 } },
      { throwError: new Error('boom 1') },
      { status: 200, body: { id: 'job1', offset: 0 } },
      { throwError: new Error('boom 2') },
    ]);
    await expect(importNotebookResumable('nb', fakeFile(5), { chunkSize: 10, maxRetries: 1 }, f))
      .rejects.toThrow('boom 2');
  });

  test('uploadImportArchive uploads and resolves the job id without completing it', async () => {
    const f = mockFetch([
      { status: 201, body: { id: 'job1', offset: 0 } },
      { status: 200, body: { offset: 4 } },
    ]);
    const id = await uploadImportArchive('nb', fakeFile(4), {}, f);
    expect(id).toBe('job1');
    expect(f).toHaveBeenCalledTimes(2); // create + one chunk, no /complete call
  });

  test('completeImportJob posts dry_run and the real apply to the same job', async () => {
    const f = mockFetch([
      { status: 200, body: { dryRun: true, entries: [] } },
      { status: 200, body: { dryRun: false, entries: [{ path: 'a.md', status: 'created' }] } },
    ]);
    const dry = await completeImportJob('nb', 'job1', { dryRun: true }, f);
    expect(dry.dryRun).toBe(true);
    expect(f.calls[0].url).toBe('/n/nb/import/jobs/job1/complete?dry_run=true');

    const real = await completeImportJob('nb', 'job1', { dryRun: false }, f);
    expect(real.entries).toEqual([{ path: 'a.md', status: 'created' }]);
    expect(f.calls[1].url).toBe('/n/nb/import/jobs/job1/complete');
  });

  test('appendImportChunk surfaces a non-409 error status through failure()', async () => {
    const f = mockFetch([
      { status: 201, body: { id: 'job1', offset: 0 } },
      { status: 500, body: { error: 'write failed' } },
      { status: 200, body: { id: 'job1', offset: 0 } },
      { status: 500, body: { error: 'write failed' } },
    ]);
    await expect(importNotebookResumable('nb', fakeFile(5), { chunkSize: 10, maxRetries: 1 }, f))
      .rejects.toMatchObject({ status: 500, message: 'write failed' });
  });
});

// --- offline read-only mode (#118) ---

describe('offline', () => {
  test('a mutation is refused before touching the network', async () => {
    setOnline(false);
    const f = mockFetch([{ status: 200, body: { sha: 's' } }]);
    await expect(createNote('nb', 'a.md', '# a', f)).rejects.toMatchObject({ name: 'OfflineError', offline: true });
    expect(f).not.toHaveBeenCalled();
  });

  test('a GET is not refused offline — the service worker decides', async () => {
    setOnline(false);
    const f = mockFetch([{ status: 200, body: { children: [] } }]);
    expect(await getTree('nb', f)).toEqual({ children: [] });
  });

  test('a normal response (no offline-cache tag) marks the app online', async () => {
    setOnline(false);
    const f = mockFetch([{ status: 200, body: { children: [] } }]);
    await getTree('nb', f);
    expect(isOnline()).toBe(true);
  });

  test('a response tagged by the service worker marks the app offline', async () => {
    const headers = new Headers({ 'X-Noteroot-Served-From': 'offline-cache' });
    const f = jest.fn(async () => ({ ok: true, status: 200, headers, json: async () => ({ children: [] }), clone() { return this; } }));
    await getTree('nb', f);
    expect(isOnline()).toBe(false);
  });

  test('getSource is not refused offline and syncs state from its response', async () => {
    setOnline(false);
    const headers = new Headers({ ETag: '"abc"' });
    const f = jest.fn(async () => ({ ok: true, headers, text: async () => 'hello', clone() { return this; } }));
    const src = await getSource('nb', 'a.md', f);
    expect(src.text).toBe('hello');
    expect(isOnline()).toBe(true);
  });

  test('appendImportChunk (bypasses the request() chokepoint) is refused offline too', async () => {
    // The job-creation response itself is tagged as served from the
    // offline cache (request()'s own syncOnlineFromResponse would
    // otherwise read the plain response as proof we're online and
    // undo it), so the app is offline by the time the loop reaches its
    // first chunk. maxRetries: 0 skips the GET-based resync a real
    // failure would attempt, so a second fetch call would mean
    // appendImportChunk's own guard, not request()'s, is missing.
    const f = jest.fn(async () => ({
      ok: true,
      status: 201,
      headers: new Headers({ 'X-Noteroot-Served-From': 'offline-cache' }),
      json: async () => ({ id: 'job1', offset: 0 }),
    }));
    const file = { size: 4, slice: (start, end) => ({ start, end }) };
    await expect(uploadImportArchive('nb', file, { maxRetries: 0 }, f)).rejects.toMatchObject({ name: 'OfflineError' });
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe('offline-cache mirroring on a first, uncontrolled load (#125)', () => {
  function fakeCacheStorage() {
    const cache = { put: jest.fn(async () => {}) };
    return { open: jest.fn(async () => cache), cache };
  }
  function withServiceWorker(controller, fn) {
    const real = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
    Object.defineProperty(navigator, 'serviceWorker', { value: controller ? { controller } : undefined, configurable: true });
    return Promise.resolve(fn()).finally(() => {
      if (real) Object.defineProperty(navigator, 'serviceWorker', real);
      else delete navigator.serviceWorker;
    });
  }

  test('getNote mirrors a successful response straight into the offline cache when the page is not yet service-worker controlled', async () => {
    const realCaches = globalThis.caches;
    const storage = fakeCacheStorage();
    globalThis.caches = storage;
    try {
      await withServiceWorker(null, async () => {
        const f = mockFetch([{ status: 200, body: { html: '<p>', sha: 's', title: 't' } }]);
        await getNote('nb', 'a b.md', f);
      });
      expect(storage.open).toHaveBeenCalledWith(OFFLINE_CACHE_NAME);
      expect(storage.cache.put).toHaveBeenCalledWith('/n/nb/note?path=a%20b.md', expect.anything());
    } finally {
      globalThis.caches = realCaches;
    }
  });

  test('getSource mirrors it too, and listTags/getFolderPrefs opt in the same way', async () => {
    const realCaches = globalThis.caches;
    const storage = fakeCacheStorage();
    globalThis.caches = storage;
    try {
      await withServiceWorker(null, async () => {
        const f = jest.fn(async () => ({
          ok: true, status: 200, headers: { get: () => '' }, text: async () => 'hi', clone() { return this; },
        }));
        await getSource('nb', 'a.md', f);
      });
      expect(storage.cache.put).toHaveBeenCalledWith('/n/nb/raw?path=a.md', expect.anything());

      storage.cache.put.mockClear();
      await withServiceWorker(null, () => listTags('nb', mockFetch([{ status: 200, body: {} }])));
      expect(storage.cache.put).toHaveBeenCalledWith('/n/nb/tags', expect.anything());

      storage.cache.put.mockClear();
      await withServiceWorker(null, () => getFolderPrefs('nb', mockFetch([{ status: 200, body: {} }])));
      expect(storage.cache.put).toHaveBeenCalledWith('/n/nb/folder-prefs', expect.anything());
    } finally {
      globalThis.caches = realCaches;
    }
  });

  test('a 202 progress answer is never mirrored into the offline cache', async () => {
    const realCaches = globalThis.caches;
    const storage = fakeCacheStorage();
    globalThis.caches = storage;
    try {
      await withServiceWorker(null, async () => {
        const f = mockFetch([
          { status: 202, body: { building: true, indexed: 1, total: 2 } },
          { status: 200, body: { tags: {} } },
        ]);
        await listTags('nb', f, { sleep: async () => {} });
      });
      expect(storage.cache.put).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.caches = realCaches;
    }
  });

  test('getTree deliberately does not opt in — the hottest, most frequently re-fetched endpoint is left to the service worker alone', async () => {
    const realCaches = globalThis.caches;
    const storage = fakeCacheStorage();
    globalThis.caches = storage;
    try {
      await withServiceWorker(null, () => getTree('nb', mockFetch([{ status: 200, body: {} }])));
      expect(storage.open).not.toHaveBeenCalled();
    } finally {
      globalThis.caches = realCaches;
    }
  });

  test('does nothing once the page is service-worker controlled — its own fetch interception already caches it', async () => {
    const realCaches = globalThis.caches;
    const storage = fakeCacheStorage();
    globalThis.caches = storage;
    try {
      await withServiceWorker({}, async () => {
        await getNote('nb', 'a.md', mockFetch([{ status: 200, body: {} }]));
      });
      expect(storage.open).not.toHaveBeenCalled();
    } finally {
      globalThis.caches = realCaches;
    }
  });

  test('a mutation (not opted into offlineCache) never mirrors into the cache', async () => {
    const realCaches = globalThis.caches;
    const storage = fakeCacheStorage();
    globalThis.caches = storage;
    try {
      await withServiceWorker(null, () => createNote('nb', 'a.md', 'x', mockFetch([{ status: 200, body: { sha: 's' } }])));
      expect(storage.open).not.toHaveBeenCalled();
    } finally {
      globalThis.caches = realCaches;
    }
  });
});

describe('sidebar preference (#277)', () => {
  test('getSidebarHidden reads the list and tolerates a missing one', async () => {
    const f = mockFetch([{ status: 200, body: { hidden: ['tags'] } }, { status: 200, body: {} }]);
    expect(await getSidebarHidden(f)).toEqual(['tags']);
    expect(f.calls[0].url).toBe('/api/v1/user/sidebar');
    expect(await getSidebarHidden(f)).toEqual([]);
  });

  test('putSidebarHidden PUTs the list as JSON and returns what was stored', async () => {
    const f = mockFetch([{ status: 200, body: { hidden: ['tags'] } }]);
    expect(await putSidebarHidden(['tags'], f)).toEqual(['tags']);
    expect(f.calls[0].init.method).toBe('PUT');
    expect(f.calls[0].init.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(f.calls[0].init.body)).toEqual({ hidden: ['tags'] });
  });

  test('putSidebarHidden surfaces the refusal to hide the trash', async () => {
    const f = mockFetch([{ status: 400, body: { error: 'the trash section is always visible and cannot be hidden' } }]);
    await expect(putSidebarHidden(['trash'], f)).rejects.toMatchObject({ status: 400 });
  });
});

describe('offline exclusions learnt from responses (#158)', () => {
  const answer = (status, headers = {}) => jest.fn(async () => ({
    ok: status < 300, status, statusText: '',
    headers: { get: (n) => headers[n] ?? null },
    json: async () => ({}), text: async () => 'body', clone() { return this; },
  }));

  beforeEach(() => resetExclusions());
  afterAll(() => resetExclusions());

  test('a 423 on a note read excludes that note from offline editing', async () => {
    await expect(getNote('nbx', 'a.md', answer(423))).rejects.toMatchObject({ status: 423 });
    expect(isOfflineEligible('nbx', 'a.md')).toBe(false);
    expect(isOfflineEligible('nbx', 'b.md')).toBe(true);
  });

  test('the deny header on a tree read excludes the notebook; a normal one lifts it', async () => {
    await getTree('nbx', answer(200, { 'X-Noteroot-Offline-Cache': 'deny' }));
    expect(isOfflineEligible('nbx', 'any.md')).toBe(false);
    await getTree('nbx', answer(200));
    expect(isOfflineEligible('nbx', 'any.md')).toBe(true);
  });

  test('getSource learns from the response too', async () => {
    await expect(getSource('nbx', 'a.md', answer(423))).rejects.toMatchObject({ status: 423 });
    expect(isOfflineEligible('nbx', 'a.md')).toBe(false);
    await getSource('nbx', 'a.md', answer(200));
    expect(isOfflineEligible('nbx', 'a.md')).toBe(true);
  });
});

describe('replayUpdate (#153)', () => {
  const answer = ({ status = 200, type = 'application/json', body = { sha: 'n1' }, redirected = false, rtype = 'basic', retryAfter } = {}) => ({
    ok: status >= 200 && status < 300,
    status,
    statusText: '',
    type: rtype,
    redirected,
    headers: { get: (k) => (k === 'Content-Type' ? type : k === 'Retry-After' ? retryAfter ?? '' : '') },
    json: async () => { if (body === null) throw new Error('not json'); return body; },
  });
  const fetchOf = (res) => jest.fn(async () => res);
  const run = (f, extra = {}) => replayUpdate('nb', 'a b.md', 'text', { baseSha: 'base', idempotencyKey: 'op-1', ...extra }, f);

  test('sends the same PUT and If-Match as an online save, plus the Idempotency-Key, without following redirects', async () => {
    const f = fetchOf(answer());
    expect(await run(f)).toEqual({ sha: 'n1' });
    const online = mockFetch([{ status: 200, body: {} }]);
    await saveNote('nb', 'a b.md', 'text', { baseSha: 'base' }, online);
    const [url, init] = f.mock.calls[0];
    expect(url).toBe(online.calls[0].url);
    expect(init.method).toBe('PUT');
    expect(init.body).toBe('text');
    expect(init.redirect).toBe('manual');
    expect(init.headers).toEqual({ ...online.calls[0].init.headers, 'Idempotency-Key': 'op-1' });
    expect(init.headers['If-Match']).toBe('"base"');
  });

  test('without a base sha no If-Match is sent', async () => {
    const f = fetchOf(answer());
    await replayUpdate('nb', 'a.md', 'x', { idempotencyKey: 'k' }, f);
    expect(f.mock.calls[0][1].headers['If-Match']).toBeUndefined();
  });

  test.each([
    ['an opaque redirect', { rtype: 'opaqueredirect', status: 0 }],
    ['a followed redirect', { redirected: true }],
    ['a 401', { status: 401, body: { error: 'unauthenticated' } }],
    ['an HTML page', { type: 'text/html; charset=utf-8', body: null }],
    ['an HTML 403 from a proxy', { status: 403, type: 'text/html' }],
    ['a 2xx that is not JSON', { type: '', body: null }],
  ])('%s is a sign-in request, never a success or a failure', async (_n, res) => {
    await expect(run(fetchOf(answer(res)))).rejects.toMatchObject({ authRequired: true, name: 'AuthRequiredError' });
  });

  test('429 and 5xx with a non-JSON body are server trouble, not a sign-in; Retry-After is carried', async () => {
    await expect(run(fetchOf(answer({ status: 503, type: 'text/html', body: null, retryAfter: '12' }))))
      .rejects.toMatchObject({ status: 503, retryAfter: '12' });
    await expect(run(fetchOf(answer({ status: 429, type: 'text/plain', body: null })))).rejects.toMatchObject({ status: 429 });
  });

  test('a 412 keeps currentSha and a JSON 403 is an ordinary refusal', async () => {
    await expect(run(fetchOf(answer({ status: 412, body: { error: 'x', currentSha: 'cur' } })))).rejects.toMatchObject({ status: 412, currentSha: 'cur' });
    await expect(run(fetchOf(answer({ status: 403, body: { error: 'csrf' } })))).rejects.toMatchObject({ status: 403 });
  });

  test('offline it throws OfflineError and never touches the network', async () => {
    setOnline(false);
    const f = fetchOf(answer());
    await expect(run(f)).rejects.toMatchObject({ offline: true });
    expect(f).not.toHaveBeenCalled();
  });
});

describe('replayCreate (#154)', () => {
  const ok = { ok: true, status: 200, statusText: '', type: 'basic', redirected: false, headers: { get: (k) => (k === 'Content-Type' ? 'application/json' : '') }, json: async () => ({ sha: 'c1' }) };

  test('creates only (If-None-Match), with the key, without redirects or queueing', async () => {
    const f = jest.fn(async () => ok);
    expect(await replayCreate('nb', 'a (conflict 2026-01-01).md', 'text', { idempotencyKey: 'op:copy:1' }, f)).toEqual({ sha: 'c1' });
    const [url, init] = f.mock.calls[0];
    expect(url).toContain('path=a%20(conflict%202026-01-01).md');
    expect(init).toMatchObject({ method: 'PUT', body: 'text', redirect: 'manual' });
    expect(init.headers['If-None-Match']).toBe('*');
    expect(init.headers['If-Match']).toBeUndefined();
    expect(init.headers['Idempotency-Key']).toBe('op:copy:1');
  });

  test('a taken path is a 412 and a login page is a sign-in request', async () => {
    const taken = { ...ok, ok: false, status: 412, json: async () => ({ error: 'exists' }) };
    await expect(replayCreate('nb', 'a.md', 'x', { idempotencyKey: 'k' }, jest.fn(async () => taken))).rejects.toMatchObject({ status: 412 });
    const html = { ...ok, headers: { get: () => 'text/html' } };
    await expect(replayCreate('nb', 'a.md', 'x', { idempotencyKey: 'k' }, jest.fn(async () => html))).rejects.toMatchObject({ authRequired: true });
  });
});
