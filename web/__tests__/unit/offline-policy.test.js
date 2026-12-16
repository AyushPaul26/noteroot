/**
 * What may be kept in the browser and when it is cleared (#158).
 */
import { jest } from '@jest/globals';
import { IDBFactory } from 'fake-indexeddb';
import { openOfflineStore } from '../../lib/offline-store.js';
import {
  isDeniedResponse, excludeScope, releaseScope, resetExclusions, isOfflineEligible, assertOfflineEligible,
  observeResponse, storeFetchedNote, unsyncedIn, unsyncedAll, describeUnsynced, confirmDiscard,
  clearScope, clearAll, OfflineExcludedError, EXCLUDED_WRITE_MESSAGE, onExclusionChange, listExclusions,
} from '../../lib/offline-policy.js';

const quiet = { debug() {}, warn() {} };
const res = (status, headers = {}) => ({
  status, ok: status >= 200 && status < 300, headers: { get: (k) => headers[k] ?? null },
});
const DENY = { 'X-Noteroot-Offline-Cache': 'deny' };

let store;
beforeEach(async () => {
  resetExclusions();
  store = await openOfflineStore({ indexedDB: new IDBFactory(), log: quiet, storage: null });
});

describe('responses', () => {
  test('a 423 or the deny header marks a response as not for local keeping', () => {
    expect(isDeniedResponse(res(423))).toBe(true);
    expect(isDeniedResponse(res(200, DENY))).toBe(true);
    expect(isDeniedResponse(res(200))).toBe(false);
    expect(isDeniedResponse(res(200, { 'X-Noteroot-Offline-Cache': 'allow' }))).toBe(false);
    expect(isDeniedResponse({ status: 200 })).toBe(false);
    expect(isDeniedResponse(undefined)).toBe(false);
  });

  test('observeResponse excludes a denied note and lifts it again on a normal answer', () => {
    expect(observeResponse('/n/work/note?path=a%2Fb.md', res(423))).toBe('denied');
    expect(isOfflineEligible('work', 'a/b.md')).toBe(false);
    expect(isOfflineEligible('work', 'other.md')).toBe(true);
    expect(observeResponse('/n/work/note?path=a%2Fb.md', res(200))).toBe('allowed');
    expect(isOfflineEligible('work', 'a/b.md')).toBe(true);
  });

  test('a notebook-level answer (tree) covers the whole notebook, and slugs are decoded', () => {
    observeResponse('/n/my%20nb/tree', res(200, DENY));
    expect(isOfflineEligible('my nb', 'any.md')).toBe(false);
    expect(isOfflineEligible('work', 'any.md')).toBe(true);
    observeResponse('/n/my%20nb/tree', res(200));
    expect(isOfflineEligible('my nb', 'any.md')).toBe(true);
  });

  test('other urls and failures change nothing', () => {
    expect(observeResponse('/api/v1/notebooks', res(423))).toBeNull();
    expect(observeResponse('/n/work/note?path=a.md', res(500))).toBeNull();
    expect(observeResponse('/n/work/note?path=a.md', undefined)).toBeNull();
    expect(isOfflineEligible('work', 'a.md')).toBe(true);
  });
});

describe('eligibility', () => {
  test('a folder exclusion covers what is under it, not a sibling with the same prefix', () => {
    excludeScope('work', 'secret');
    expect(isOfflineEligible('work', 'secret')).toBe(false);
    expect(isOfflineEligible('work', 'secret/a.md')).toBe(false);
    expect(isOfflineEligible('work', 'secretary.md')).toBe(true);
    expect(isOfflineEligible('other', 'secret/a.md')).toBe(true);
  });

  test('the notebook root covers everything; the default path is the root', () => {
    excludeScope('work');
    expect(isOfflineEligible('work')).toBe(false);
    expect(isOfflineEligible('work', 'deep/a.md')).toBe(false);
  });

  test('a scope stays excluded until every reason is released', () => {
    excludeScope('work', '', 'lock');
    excludeScope('work', '', 'encryption');
    releaseScope('work', '', 'lock');
    expect(isOfflineEligible('work')).toBe(false);
    releaseScope('work', '', 'encryption');
    expect(isOfflineEligible('work')).toBe(true);
    releaseScope('work', '', 'encryption'); // already gone
    releaseScope('work'); // never set
  });

  test('assertOfflineEligible refuses with an explanation and a 423 status', () => {
    expect(() => assertOfflineEligible('work', 'a.md')).not.toThrow();
    excludeScope('work');
    let err;
    try { assertOfflineEligible('work', 'a.md'); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(OfflineExcludedError);
    expect(err.message).toBe(EXCLUDED_WRITE_MESSAGE);
    expect(err).toMatchObject({ excluded: true, status: 423, slug: 'work', path: 'a.md' });
    expect(new OfflineExcludedError('w').path).toBe('');
  });
});

describe('storing fetched notes', () => {
  test('an allowed response is stored as a clean copy', async () => {
    expect(await storeFetchedNote(store, 'work', 'a.md', res(200), { content: 'x', baseSha: 's' })).toBe(true);
    expect(await store.getNote('work', 'a.md')).toMatchObject({ content: 'x', baseSha: 's', dirty: false });
  });

  test.each([[res(423)], [res(200, DENY)]])('a denied response stores nothing and excludes the note', async (r) => {
    expect(await storeFetchedNote(store, 'work', 'a.md', r, { content: 'secret' })).toBe(false);
    expect(await store.listNotes('work')).toEqual([]);
    expect(isOfflineEligible('work', 'a.md')).toBe(false);
  });

  test('a denied response evicts an earlier clean copy but keeps unsynced work', async () => {
    await store.putNote('work', 'a.md', { content: 'old' });
    await store.putNote('work', 'b.md', { content: 'mine', dirty: true });
    await storeFetchedNote(store, 'work', 'a.md', res(423), {});
    await storeFetchedNote(store, 'work', 'b.md', res(423), {});
    await storeFetchedNote(store, 'work', 'none.md', res(423), {});
    expect((await store.listNotes('work')).map((n) => n.path)).toEqual(['b.md']);
  });

  test('a failed response and an excluded scope store nothing', async () => {
    expect(await storeFetchedNote(store, 'work', 'a.md', res(500), { content: 'x' })).toBe(false);
    excludeScope('work', '', 'encryption');
    expect(await storeFetchedNote(store, 'work', 'a.md', res(200), { content: 'x' })).toBe(false);
    expect(await store.listNotes('work')).toEqual([]);
  });
});

describe('unsynced work', () => {
  async function seed() {
    await store.enqueue({ type: 'update', slug: 'work', path: 'dir/a.md' }, { note: { content: 'a', dirty: true } });
    await store.enqueue({ type: 'update', slug: 'work', path: 'other.md' }, { note: { content: 'o', dirty: true } });
    await store.enqueue({ type: 'delete', slug: 'home', path: 'dir/h.md' }, { note: { content: 'h', dirty: true } });
    await store.putNote('work', 'dir/clean.md', { content: 'c' });
  }

  test('counts per notebook, per folder and overall', async () => {
    await seed();
    expect(await unsyncedIn(store, 'work')).toEqual({ dirtyNotes: 2, outbox: 2, conflicts: 0, total: 4 });
    expect(await unsyncedIn(store, 'work', 'dir')).toEqual({ dirtyNotes: 1, outbox: 1, conflicts: 0, total: 2 });
    expect(await unsyncedIn(store, 'work', 'dir/nope')).toMatchObject({ total: 0 });
    expect(await unsyncedAll(store)).toMatchObject({ dirtyNotes: 3, outbox: 3, total: 6 });
  });

  test('an operation without a path is not inside a folder', async () => {
    await store.enqueue({ type: 'delete', slug: 'work' });
    expect(await unsyncedIn(store, 'work', 'dir')).toMatchObject({ outbox: 0 });
    await clearScope(store, 'work', 'dir');
    expect(await store.listOutbox()).toHaveLength(1);
  });

  test('describeUnsynced spells out each kind, singular and plural', () => {
    expect(describeUnsynced({ dirtyNotes: 1, outbox: 1, conflicts: 1 }))
      .toBe('1 unsaved note copy, 1 queued change, 1 unresolved conflict');
    expect(describeUnsynced({ dirtyNotes: 2, outbox: 3, conflicts: 4 }))
      .toBe('2 unsaved note copies, 3 queued changes, 4 unresolved conflicts');
    expect(describeUnsynced({ dirtyNotes: 0, outbox: 0, conflicts: 0 })).toBe('');
  });
});

describe('confirmDiscard', () => {
  const none = async () => ({ total: 0 });
  const some = async () => ({ total: 2, dirtyNotes: 1, outbox: 1, conflicts: 0 });

  test('no store or nothing unsynced goes ahead without asking', async () => {
    const ask = jest.fn();
    expect(await confirmDiscard(null, none, ask, { action: 'x' })).toBe(true);
    expect(await confirmDiscard(store, none, ask, { action: 'x' })).toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });

  test('unsynced work asks, naming what would be lost; the answer decides', async () => {
    const ask = jest.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockResolvedValueOnce(undefined);
    expect(await confirmDiscard(store, some, ask, { action: 'Signing out clears this device.' })).toBe(true);
    expect(ask.mock.calls[0][0]).toContain('Signing out clears this device.');
    expect(ask.mock.calls[0][0]).toContain('1 unsaved note copy, 1 queued change');
    expect(await confirmDiscard(store, some, ask, { action: 'x' })).toBe(false);
    expect(await confirmDiscard(store, some, ask, { action: 'x' })).toBe(false);
  });
});

describe('clearing', () => {
  async function seed() {
    for (const slug of ['work', 'home']) {
      await store.enqueue({ type: 'update', slug, path: 'dir/a.md' }, { note: { content: 'a', dirty: true } });
      await store.putNote(slug, 'top.md', { content: 't' });
    }
  }

  test('clearScope(slug) empties one notebook and leaves the other', async () => {
    await seed();
    await clearScope(store, 'work');
    expect(await store.listNotes('work')).toEqual([]);
    expect(await store.listNotes('home')).toHaveLength(2);
    expect((await store.listOutbox()).map((o) => o.slug)).toEqual(['home']);
  });

  test('clearScope(slug, folder) removes notes and operations under it only', async () => {
    await seed();
    await clearScope(store, 'work', 'dir');
    expect((await store.listNotes('work')).map((n) => n.path)).toEqual(['top.md']);
    expect(await store.listNotes('home')).toHaveLength(2);
    expect(await store.listOutbox()).toHaveLength(1);
  });

  test('clearAll empties every notebook; a missing store is fine', async () => {
    await seed();
    await clearAll(store);
    expect(await unsyncedAll(store)).toMatchObject({ total: 0 });
    expect(await store.listNotes('home')).toEqual([]);
    await clearAll(null);
    await clearScope(null, 'work');
  });
});

describe('exclusion changes (#151)', () => {
  test('listeners hear new reasons, releases and resets, but not repeats', () => {
    const seen = [];
    const off = onExclusionChange((c) => seen.push(c));
    excludeScope('work', 'a', 'lock');
    excludeScope('work', 'a', 'lock');
    excludeScope('work', 'a', 'response');
    releaseScope('work', 'a', 'lock');
    releaseScope('work', 'a', 'lock');
    releaseScope('work', 'zzz', 'lock');
    releaseScope('work', 'a', 'response');
    resetExclusions();
    expect(seen).toEqual([
      { type: 'exclude', slug: 'work', path: 'a', reason: 'lock' },
      { type: 'exclude', slug: 'work', path: 'a', reason: 'response' },
      { type: 'release', slug: 'work', path: 'a', reason: 'lock' },
      { type: 'release', slug: 'work', path: 'a', reason: 'response' },
      { type: 'reset' },
    ]);
    off();
    excludeScope('work', 'b', 'lock');
    expect(seen).toHaveLength(5);
  });

  test('the list can be read back, per scope with its reasons', () => {
    excludeScope('work', '', 'lock');
    excludeScope('work', 'dir/x', 'response');
    excludeScope('work', 'dir/x', 'lock');
    expect(listExclusions()).toEqual([
      { slug: 'work', path: '', reasons: ['lock'] },
      { slug: 'work', path: 'dir/x', reasons: ['response', 'lock'] },
    ]);
  });
});

test('a fetched copy never replaces unsynced work', async () => {
  await store.putNote('work', 'a.md', { content: 'mine', dirty: true });
  expect(await storeFetchedNote(store, 'work', 'a.md', res(200), { content: 'server' })).toBe(false);
  expect((await store.getNote('work', 'a.md')).content).toBe('mine');
});
