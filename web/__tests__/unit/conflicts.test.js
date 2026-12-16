/**
 * Conflict copies and the resolution API (#154, ADR 0009 "Conflict handling").
 */
import { jest } from '@jest/globals';
import {
  conflictDate, conflictCopyPath, pickCopyPath, saveConflictCopy, createConflictApi, ConflictError,
  CONFLICTS_CHANGED_EVENT, MAX_COPY_NAMES, CONFLICT_KINDS,
} from '../../lib/conflicts.js';

const httpError = (status) => Object.assign(new Error(`http ${status}`), { status });

describe('naming', () => {
  test('conflictDate is the local calendar day, zero padded', () => {
    expect(conflictDate(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
    expect(conflictDate(new Date(2026, 11, 16))).toBe('2026-12-16');
    expect(conflictDate()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  test('conflictCopyPath puts the date before the extension and numbers further copies', () => {
    expect(conflictCopyPath('a.md', '2026-01-05')).toBe('a (conflict 2026-01-05).md');
    expect(conflictCopyPath('dir.v2/sub/my note.md', '2026-01-05', 1)).toBe('dir.v2/sub/my note (conflict 2026-01-05).md');
    expect(conflictCopyPath('a.md', '2026-01-05', 2)).toBe('a (conflict 2026-01-05) 2.md');
    expect(conflictCopyPath('a.md', '2026-01-05', 10)).toBe('a (conflict 2026-01-05) 10.md');
    expect(conflictCopyPath('archive.tar.md', 'D')).toBe('archive.tar (conflict D).md');
  });

  test('a path without an extension, or whose only dot is in a folder, keeps its shape', () => {
    expect(conflictCopyPath('README', 'D')).toBe('README (conflict D)');
    expect(conflictCopyPath('v1.0/README', 'D', 2)).toBe('v1.0/README (conflict D) 2');
    expect(conflictCopyPath('.md', 'D')).toBe('.md (conflict D)');
  });

  test('pickCopyPath skips names the existence check reports as taken', async () => {
    const taken = new Set(['a (conflict D).md', 'a (conflict D) 2.md']);
    expect(await pickCopyPath('a.md', 'D', async (p) => taken.has(p))).toBe('a (conflict D) 3.md');
    expect(await pickCopyPath('b.md', 'D', async () => false)).toBe('b (conflict D).md');
  });

  test('pickCopyPath gives up with a typed error when every name is taken', async () => {
    const exists = jest.fn(async () => true);
    await expect(pickCopyPath('a.md', 'D', exists)).rejects.toMatchObject({ code: 'no-free-name', status: 409, name: 'ConflictError' });
    expect(exists).toHaveBeenCalledTimes(MAX_COPY_NAMES);
  });

  test('the kinds are the four ADR collisions', () => {
    expect(CONFLICT_KINDS).toEqual(['edit-edit', 'edit-delete', 'create-create', 'delete-edit']);
  });
});

describe('saveConflictCopy', () => {
  test('creates at the first name and returns its sha', async () => {
    const create = jest.fn(async () => ({ sha: 's1' }));
    expect(await saveConflictCopy({ path: 'a.md', date: 'D', create })).toEqual({ copyPath: 'a (conflict D).md', sha: 's1' });
    expect(create).toHaveBeenCalledWith('a (conflict D).md', 1);
  });

  test('a 412 (name taken) moves on; a response without sha gives null', async () => {
    const create = jest.fn(async (_p, n) => { if (n < 3) throw httpError(412); });
    expect(await saveConflictCopy({ path: 'a.md', date: 'D', create })).toEqual({ copyPath: 'a (conflict D) 3.md', sha: null });
  });

  test('any other failure is passed on and nothing more is tried', async () => {
    const create = jest.fn(async () => { throw httpError(403); });
    await expect(saveConflictCopy({ path: 'a.md', date: 'D', create })).rejects.toMatchObject({ status: 403 });
    expect(create).toHaveBeenCalledTimes(1);
  });

  test('without a status on the failure (network) it is passed on too', async () => {
    await expect(saveConflictCopy({ path: 'a.md', date: 'D', create: async () => { throw new TypeError('x'); } })).rejects.toThrow('x');
    await expect(saveConflictCopy({ path: 'a.md', date: 'D', create: async () => { throw undefined; } })).rejects.toBeUndefined();
  });

  test('all names taken ends in no-free-name', async () => {
    const create = jest.fn(async () => { throw httpError(412); });
    await expect(saveConflictCopy({ path: 'a.md', date: 'D', create })).rejects.toMatchObject({ code: 'no-free-name' });
    expect(create).toHaveBeenCalledTimes(MAX_COPY_NAMES);
  });
});

function memConflictStore(entries = []) {
  const items = new Map(entries.map((e) => [e.id, e]));
  return {
    items,
    listConflicts: async (slug) => [...items.values()].filter((e) => slug === undefined || e.slug === slug),
    getConflict: async (id) => items.get(id) || null,
    countConflicts: async () => items.size,
    removeConflict: async (id) => items.delete(id),
    updateConflict: async (id, fields) => { const cur = items.get(id); if (!cur) return null; items.set(id, { ...cur, ...fields }); return items.get(id); },
  };
}

const entryOf = (extra = {}) => ({
  id: 'c1', slug: 'nb', path: 'a.md', copyPath: 'a (conflict D).md', kind: 'edit-edit', remoteSha: 'r1',
  localText: 'local', remoteText: 'remote', createdAt: 1, ...extra,
});

function setup(entries = [entryOf()], over = {}) {
  const store = memConflictStore(entries);
  const target = new EventTarget();
  const events = [];
  target.addEventListener(CONFLICTS_CHANGED_EVENT, (e) => events.push(e.detail.count));
  const save = jest.fn(async () => ({ sha: 'new' }));
  const read = jest.fn(async () => ({ text: 'remote', sha: 'cur' }));
  const remove = jest.fn(async () => ({}));
  const log = { debug: jest.fn(), info: jest.fn() };
  const api = createConflictApi({ getStore: async () => store, target, save, read, remove, log, ...over });
  return { api, store, events, save, read, remove, log };
}

describe('the resolution API', () => {
  test('list, count and get read the store; keepBoth changes nothing', async () => {
    const { api, store } = setup([entryOf(), entryOf({ id: 'c2', slug: 'other' })]);
    expect((await api.list()).map((e) => e.id)).toEqual(['c1', 'c2']);
    expect((await api.list('other')).map((e) => e.id)).toEqual(['c2']);
    expect(await api.count()).toBe(2);
    expect((await api.get('c1')).path).toBe('a.md');
    expect(await api.get('zzz')).toBeNull();
    expect((await api.keepBoth('c1')).id).toBe('c1');
    expect(store.items.size).toBe(2);
    await expect(api.keepBoth('zzz')).rejects.toMatchObject({ code: 'gone' });
  });

  test('without a store every call says so', async () => {
    const api = createConflictApi({ getStore: async () => null });
    await expect(api.list()).rejects.toMatchObject({ code: 'no-store' });
  });

  test('useLocal needs a confirmation, then overwrites guarded by the remote\'s current sha and clears the entry', async () => {
    const { api, store, save, read, events, log } = setup();
    await expect(api.useLocal('c1')).rejects.toMatchObject({ code: 'confirm-required' });
    await expect(api.useLocal('c1', { confirmed: 'yes' })).rejects.toMatchObject({ code: 'confirm-required' });
    expect(save).not.toHaveBeenCalled();
    await api.useLocal('c1', { confirmed: true });
    // Guarded by the version the entry was recorded against, not one read now.
    expect(read).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith('nb', 'a.md', 'local', { baseSha: 'r1', force: false, queueOffline: false });
    expect(store.items.size).toBe(0);
    expect(events).toEqual([0]);
    expect(log.info).toHaveBeenCalledWith('conflict resolved', { id: 'c1', kind: 'edit-edit', action: 'use-local' });
    expect(JSON.stringify(log.info.mock.calls)).not.toContain('a.md');
  });

  test('useLocal on an entry without a recorded sha reads the current one', async () => {
    const { api, save, read } = setup([entryOf({ remoteSha: null })]);
    await api.useLocal('c1', { confirmed: true });
    expect(read).toHaveBeenCalledWith('nb', 'a.md', undefined, { preferLocal: false });
    expect(save).toHaveBeenCalledWith('nb', 'a.md', 'local', { baseSha: 'cur', force: false, queueOffline: false });
  });

  test('useLocal with a remote that has no sha forces the overwrite the user confirmed', async () => {
    const { api, save } = setup([entryOf({ remoteSha: null })], { read: async () => ({ text: 'r', sha: null }) });
    await api.useLocal('c1', { confirmed: true });
    expect(save).toHaveBeenCalledWith('nb', 'a.md', 'local', { baseSha: null, force: true, queueOffline: false });
  });

  test('useLocal on a remote that is gone creates the note again, create-only', async () => {
    const { api, save } = setup([entryOf({ kind: 'edit-delete', remoteSha: null })], { read: async () => { throw httpError(404); } });
    await api.useLocal('c1', { confirmed: true });
    expect(save).toHaveBeenCalledWith('nb', 'a.md', 'local', { createOnly: true, queueOffline: false });
  });

  test('useLocal that meets another change (412) or any read failure keeps the entry', async () => {
    const a = setup([entryOf({ remoteSha: null })]);
    a.save.mockRejectedValueOnce(httpError(412));
    await expect(a.api.useLocal('c1', { confirmed: true })).rejects.toMatchObject({ code: 'remote-changed', status: 412 });
    expect(a.store.items.size).toBe(1);
    const b = setup([entryOf({ remoteSha: null })], { read: async () => { throw httpError(500); } });
    await expect(b.api.useLocal('c1', { confirmed: true })).rejects.toMatchObject({ status: 500 });
    expect(b.save).not.toHaveBeenCalled();
    expect(b.store.items.size).toBe(1);
  });

  test('a remote that changed after the entry was recorded is never overwritten: the 412 refreshes the entry and nothing is cleared', async () => {
    const { api, store, save, events, log } = setup([entryOf()], { read: async () => ({ text: 'newer remote', sha: 'r2' }) });
    save.mockRejectedValueOnce(httpError(412));
    await expect(api.useLocal('c1', { confirmed: true })).rejects.toMatchObject({ code: 'remote-changed', status: 412 });
    expect(store.items.get('c1')).toMatchObject({ remoteSha: 'r2', remoteText: 'newer remote', localText: 'local' });
    expect(events).toEqual([1]);
    expect(log.info).toHaveBeenCalledWith('conflict entry refreshed, the remote changed again', { id: 'c1', kind: 'edit-edit' });
    // A second try is guarded by the refreshed sha.
    await api.useLocal('c1', { confirmed: true });
    expect(save).toHaveBeenLastCalledWith('nb', 'a.md', 'local', { baseSha: 'r2', force: false, queueOffline: false });
  });

  test('a remote that vanished after the entry was recorded clears the recorded sha; a failed re-read keeps the entry as it was', async () => {
    const a = setup([entryOf()], { read: async () => { throw httpError(404); } });
    a.save.mockRejectedValueOnce(httpError(412));
    await expect(a.api.useLocal('c1', { confirmed: true })).rejects.toMatchObject({ code: 'remote-changed' });
    expect(a.store.items.get('c1')).toMatchObject({ remoteSha: null, remoteText: 'remote' });
    const b = setup([entryOf()], { read: async () => { throw httpError(500); } });
    b.save.mockRejectedValueOnce(httpError(412));
    await expect(b.api.useLocal('c1', { confirmed: true })).rejects.toMatchObject({ code: 'remote-changed' });
    expect(b.store.items.get('c1')).toMatchObject({ remoteSha: 'r1' });
  });

  test('useLocal is not for a local delete; a resolved entry is gone', async () => {
    const { api } = setup([entryOf({ kind: 'delete-edit', copyPath: undefined })]);
    await expect(api.useLocal('c1', { confirmed: true })).rejects.toMatchObject({ code: 'not-applicable' });
    await expect(api.useLocal('nope', { confirmed: true })).rejects.toMatchObject({ code: 'gone' });
  });

  test('useRemote needs a confirmation and moves the conflict copy to the trash', async () => {
    const { api, store, remove, events, log } = setup();
    await expect(api.useRemote('c1')).rejects.toBeInstanceOf(ConflictError);
    expect(remove).not.toHaveBeenCalled();
    await api.useRemote('c1', { confirmed: true });
    expect(remove).toHaveBeenCalledWith('nb', 'a (conflict D).md');
    expect(store.items.size).toBe(0);
    expect(events).toEqual([0]);
    expect(log.info).toHaveBeenCalledWith('conflict resolved', expect.objectContaining({ action: 'use-remote' }));
  });

  test('useRemote can keep the local text as a new note: the copy stays', async () => {
    const { api, store, remove, log } = setup();
    await api.useRemote('c1', { confirmed: true, keepAsNote: true });
    expect(remove).not.toHaveBeenCalled();
    expect(store.items.size).toBe(0);
    expect(log.info).toHaveBeenCalledWith('conflict resolved', expect.objectContaining({ action: 'use-remote-keep' }));
  });

  test('useRemote tolerates a copy that is already gone, but not other failures (the entry stays)', async () => {
    const a = setup();
    a.remove.mockRejectedValueOnce(httpError(404));
    await a.api.useRemote('c1', { confirmed: true });
    expect(a.store.items.size).toBe(0);
    const b = setup();
    b.remove.mockRejectedValueOnce(httpError(500));
    await expect(b.api.useRemote('c1', { confirmed: true })).rejects.toMatchObject({ status: 500 });
    expect(b.store.items.size).toBe(1);
  });

  test('useRemote without a copy path just clears the entry; it is not for a local delete', async () => {
    const a = setup([entryOf({ copyPath: undefined })]);
    await a.api.useRemote('c1', { confirmed: true });
    expect(a.remove).not.toHaveBeenCalled();
    expect(a.store.items.size).toBe(0);
    const b = setup([entryOf({ kind: 'delete-edit' })]);
    await expect(b.api.useRemote('c1', { confirmed: true })).rejects.toMatchObject({ code: 'not-applicable' });
  });

  test('deleteAnyway deletes the changed note after a confirmation, only for a delete conflict', async () => {
    const del = entryOf({ kind: 'delete-edit', copyPath: undefined, localText: undefined });
    const { api, store, remove } = setup([del]);
    await expect(api.deleteAnyway('c1')).rejects.toMatchObject({ code: 'confirm-required' });
    await api.deleteAnyway('c1', { confirmed: true });
    expect(remove).toHaveBeenCalledWith('nb', 'a.md', undefined, { baseSha: 'r1' });
    expect(store.items.size).toBe(0);

    const edit = setup();
    await expect(edit.api.deleteAnyway('c1', { confirmed: true })).rejects.toMatchObject({ code: 'not-applicable' });
  });

  test('deleteAnyway ignores a note that is gone already and keeps the entry on other failures', async () => {
    const del = (extra) => entryOf({ kind: 'delete-edit', copyPath: undefined, ...extra });
    const a = setup([del()]);
    a.remove.mockRejectedValueOnce(httpError(404));
    await a.api.deleteAnyway('c1', { confirmed: true });
    expect(a.store.items.size).toBe(0);
    // Changed again since the entry: nothing is deleted, the entry is refreshed.
    const b = setup([del()], { read: async () => ({ text: 'changed', sha: 'r9' }) });
    b.remove.mockRejectedValueOnce(httpError(412));
    await expect(b.api.deleteAnyway('c1', { confirmed: true })).rejects.toMatchObject({ code: 'remote-changed', status: 412 });
    expect(b.store.items.get('c1')).toMatchObject({ remoteSha: 'r9', remoteText: 'changed' });
    // Without a recorded sha the delete guards with the note's current one.
    const c = setup([del({ remoteSha: null })]);
    await c.api.deleteAnyway('c1', { confirmed: true });
    expect(c.remove).toHaveBeenCalledWith('nb', 'a.md', undefined, undefined);
    expect(c.store.items.size).toBe(0);
  });

  test('dismiss clears an entry whose copy exists, and a delete conflict (keep); never an entry without its copy', async () => {
    const a = setup();
    await a.api.dismiss('c1');
    expect(a.store.items.size).toBe(0);
    expect(a.log.info).toHaveBeenCalledWith('conflict resolved', expect.objectContaining({ action: 'dismiss' }));
    const keep = setup([entryOf({ kind: 'delete-edit', copyPath: undefined })]);
    await keep.api.dismiss('c1');
    expect(keep.store.items.size).toBe(0);
    const none = setup([entryOf({ copyPath: undefined })]);
    await expect(none.api.dismiss('c1')).rejects.toMatchObject({ code: 'no-copy' });
    expect(none.store.items.size).toBe(1);
  });

  test('the default logger and target work without options', async () => {
    const store = memConflictStore([entryOf()]);
    const dbg = jest.spyOn(console, 'info').mockImplementation(() => {});
    const seen = [];
    const on = (e) => seen.push(e.detail.count);
    globalThis.addEventListener(CONFLICTS_CHANGED_EVENT, on);
    await createConflictApi({ getStore: async () => store }).dismiss('c1');
    globalThis.removeEventListener(CONFLICTS_CHANGED_EVENT, on);
    expect(seen).toEqual([0]);
    expect(dbg).toHaveBeenCalledWith('[conflicts]', 'conflict resolved', expect.any(Object));
    dbg.mockRestore();
  });

  test('the default save, read and remove are the notes-api ones', async () => {
    const f = jest.fn(async () => ({
      ok: true, status: 200, headers: { get: (k) => (k === 'ETag' ? '"e1"' : '') }, text: async () => 'remote', json: async () => ({ sha: 'n' }), clone() { return this; },
    }));
    const prev = globalThis.fetch;
    globalThis.fetch = f;
    try {
      const store = memConflictStore([entryOf({ remoteSha: null })]);
      jest.spyOn(console, 'info').mockImplementation(() => {});
      await createConflictApi({ getStore: async () => store }).useLocal('c1', { confirmed: true });
      const methods = f.mock.calls.map((c) => c[1]?.method || 'GET');
      expect(methods).toEqual(['GET', 'PUT']);
      expect(f.mock.calls[1][1].headers['If-Match']).toBe('"e1"');
    } finally {
      globalThis.fetch = prev;
      jest.restoreAllMocks();
    }
  });
});
