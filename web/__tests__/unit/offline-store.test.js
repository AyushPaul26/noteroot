/**
 * IndexedDB local note store and outbox (#150).
 */
import { jest } from '@jest/globals';
import { IDBFactory, IDBObjectStore, IDBDatabase } from 'fake-indexeddb';
import {
  openOfflineStore, tryOpenOfflineStore, MIGRATIONS, DB_NAME,
  OfflineStoreError, OfflineStoreQuotaError, OfflineStoreUnavailableError, identityCodec,
} from '../../lib/offline-store.js';

const quiet = { debug() {}, warn() {} };

function memStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    has: (k) => m.has(k),
  };
}

let idb;
let counter;
const open = (extra = {}) => openOfflineStore({
  indexedDB: idb, log: quiet, storage: memStorage(), newId: () => `id${++counter}`, ...extra,
});

beforeEach(() => {
  idb = new IDBFactory();
  counter = 0;
});

describe('schema', () => {
  test('an empty database gets the current schema and readable stores', async () => {
    const s = await open();
    expect(await s.schemaVersion()).toBe(1);
    expect(await s.listOutbox()).toEqual([]);
    expect(await s.listNotes('work')).toEqual([]);
    s.close();
  });

  test('an older database upgrades in place and keeps its records', async () => {
    const v2 = { ...MIGRATIONS, 2(db, tx) { tx.objectStore('notes').createIndex('extra', 'updatedAt'); } };
    const a = await open();
    await a.putNote('work', 'a.md', { content: 'one', dirty: true });
    a.close();
    const b = await open({ schema: { version: 2, migrations: v2 } });
    expect((await b.getNote('work', 'a.md')).content).toBe('one');
    b.close();
  });

  test('a failing upgrade step reports the store as unavailable', async () => {
    const bad = { 1() { throw new Error('boom'); } };
    await expect(open({ schema: { version: 1, migrations: bad } })).rejects.toBeInstanceOf(OfflineStoreUnavailableError);
  });

  test('an older code version against a newer schema is unavailable', async () => {
    const v2 = { ...MIGRATIONS, 2() {} };
    (await open({ schema: { version: 2, migrations: v2 } })).close();
    await expect(open()).rejects.toMatchObject({ kind: 'newer_schema' });
  });

  test('missing IndexedDB is unavailable', async () => {
    await expect(openOfflineStore({ indexedDB: null })).rejects.toMatchObject({ kind: 'no_indexeddb' });
  });

  test('an open() that throws is unavailable', async () => {
    const throwing = { open() { throw new Error('denied'); } };
    await expect(open({ indexedDB: throwing })).rejects.toMatchObject({ kind: 'open_failed' });
  });

  test('a blocked open is unavailable', async () => {
    const blocked = { open() { const r = {}; setTimeout(() => r.onblocked()); return r; } };
    await expect(open({ indexedDB: blocked })).rejects.toMatchObject({ kind: 'blocked' });
  });

  test('tryOpenOfflineStore degrades to null and informs once per call', async () => {
    const onUnavailable = jest.fn();
    const warn = jest.fn();
    expect(await tryOpenOfflineStore({ indexedDB: null, onUnavailable, log: { warn } })).toBeNull();
    expect(onUnavailable).toHaveBeenCalledWith('no_indexeddb');
    expect(warn).toHaveBeenCalled();
    expect(await tryOpenOfflineStore({ indexedDB: null })).toBeNull();
  });

  test('tryOpenOfflineStore opens normally and rethrows other errors', async () => {
    const s = await tryOpenOfflineStore({ indexedDB: idb, storage: memStorage(), log: quiet });
    expect(await s.schemaVersion()).toBe(1);
    s.close();
    const failing = { seal: async () => { throw new Error('seal'); }, open: async (v) => v };
    const storage = memStorage({ 'nr.pad.work.a.md': JSON.stringify({ content: 'x' }) });
    await expect(tryOpenOfflineStore({ indexedDB: idb, storage, codec: failing, log: quiet })).rejects.toThrow('seal');
  });
});

describe('notes', () => {
  test('put, get, list, replace and remove', async () => {
    const s = await open();
    const n = await s.putNote('work', 'a.md', { content: 'x', baseSha: 's1' });
    expect(n).toMatchObject({ slug: 'work', path: 'a.md', content: 'x', baseSha: 's1', dirty: false });
    await s.putNote('work', 'a.md', { content: 'y', dirty: true });
    const got = await s.getNote('work', 'a.md');
    expect(got).toMatchObject({ content: 'y', baseSha: 's1', dirty: true, id: n.id });
    await s.putNote('other', 'a.md', { content: 'z' });
    expect(await s.listNotes('work')).toHaveLength(1);
    expect(await s.getNote('work', 'nope.md')).toBeNull();
    expect(await s.removeNote('work', 'a.md')).toBe(true);
    expect(await s.removeNote('work', 'a.md')).toBe(false);
    s.close();
  });

  test('records keep paths and content inside the sealed field only', async () => {
    const s = await open();
    await s.putNote('work', 'secret/path.md', { content: 'TOP SECRET' });
    s.close();
    const raw = await new Promise((resolve) => {
      const r = idb.open(DB_NAME);
      r.onsuccess = () => {
        const g = r.result.transaction('notes').objectStore('notes').getAll();
        g.onsuccess = () => resolve(g.result);
      };
    });
    const clear = { ...raw[0] };
    delete clear.sealed;
    expect(JSON.stringify(clear)).not.toMatch(/TOP SECRET|path\.md/);
  });

  test('a codec seals and opens every payload', async () => {
    const codec = {
      seal: jest.fn(async (v) => ({ box: JSON.stringify(v) })),
      open: jest.fn(async (v) => JSON.parse(v.box)),
    };
    const s = await open({ codec });
    await s.putNote('work', 'a.md', { content: 'x' });
    expect((await s.getNote('work', 'a.md')).content).toBe('x');
    expect(codec.seal).toHaveBeenCalled();
    expect(await identityCodec.seal(1)).toBe(1);
    expect(await identityCodec.open(2)).toBe(2);
  });
});

describe('outbox', () => {
  test('operations come back in enqueue order with unique ids', async () => {
    const s = await open();
    for (const p of ['a', 'b', 'c']) await s.enqueue({ type: 'update', slug: 'work', path: `${p}.md`, baseSha: 's' });
    const ops = await s.listOutbox();
    expect(ops.map((o) => o.path)).toEqual(['a.md', 'b.md', 'c.md']);
    expect(new Set(ops.map((o) => o.opId)).size).toBe(3);
    expect(ops[0]).toMatchObject({ state: 'pending', attempts: 0, type: 'update', baseSha: 's' });
  });

  test('an operation may carry its note copy in the same transaction', async () => {
    const s = await open();
    await s.enqueue({ type: 'update', slug: 'work', path: 'a.md' }, { note: { fields: { content: 'v', dirty: true } } });
    expect((await s.getNote('work', 'a.md')).content).toBe('v');
    await s.enqueue({ type: 'create', slug: 'work', path: 'b.md' }, { note: { path: 'b.md', content: 'w', dirty: true } });
    expect((await s.getNote('work', 'b.md')).content).toBe('w');
  });

  test('bad operations are rejected', async () => {
    const s = await open();
    await expect(s.enqueue({ type: 'zap', slug: 'w', path: 'a' })).rejects.toBeInstanceOf(TypeError);
    await expect(s.enqueue({ type: 'update', path: 'a' })).rejects.toBeInstanceOf(TypeError);
    await expect(s.enqueue(null)).rejects.toBeInstanceOf(TypeError);
  });

  test('updateOp changes state and fields, a missing op is null', async () => {
    const s = await open();
    const { seq } = await s.enqueue({ type: 'update', slug: 'work', path: 'a.md' });
    const next = await s.updateOp(seq, { state: 'failed', attempts: 2, lastError: { kind: 'http', status: 400 } });
    expect(next).toMatchObject({ state: 'failed', attempts: 2 });
    expect((await s.listOutbox())[0]).toMatchObject({ state: 'failed', lastError: { status: 400 }, seq });
    expect(await s.updateOp(999, { state: 'paused' })).toBeNull();
  });

  test('completeOp drops the op and stores the note result together', async () => {
    const s = await open();
    const { seq } = await s.enqueue({ type: 'update', slug: 'work', path: 'a.md' }, { note: { content: 'v', dirty: true } });
    await s.completeOp(seq, { note: { path: 'a.md', fields: { baseSha: 'new', dirty: false } } });
    expect(await s.listOutbox()).toEqual([]);
    expect(await s.getNote('work', 'a.md')).toMatchObject({ baseSha: 'new', dirty: false, content: 'v' });
    const b = await s.enqueue({ type: 'delete', slug: 'work', path: 'b.md' });
    await s.completeOp(b.seq);
    await s.completeOp(12345, { note: { path: 'x.md', content: 'ignored' } });
    expect(await s.listOutbox()).toEqual([]);
  });
});

describe('failures', () => {
  test('a quota error is typed and leaves nothing partial', async () => {
    const s = await open();
    await s.putNote('work', 'a.md', { content: 'old' });
    const proto = IDBObjectStore.prototype;
    const realAdd = proto.add;
    proto.add = function add() {
      throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
    };
    try {
      await expect(s.enqueue({ type: 'update', slug: 'work', path: 'a.md' }, { note: { content: 'new', dirty: true } }))
        .rejects.toBeInstanceOf(OfflineStoreQuotaError);
    } finally {
      proto.add = realAdd;
    }
    expect(await s.listOutbox()).toEqual([]);
    expect((await s.getNote('work', 'a.md')).content).toBe('old');
  });

  test('other errors pass through; a closed database is unavailable', async () => {
    const s = await open({ codec: { seal: async () => { throw new Error('seal'); }, open: async (v) => v } });
    await expect(s.putNote('work', 'a.md', { content: 'x' })).rejects.toThrow('seal');
    const t = await open();
    t.close();
    await expect(t.listOutbox()).rejects.toBeInstanceOf(OfflineStoreUnavailableError);
    expect(new OfflineStoreQuotaError() instanceof OfflineStoreError).toBe(true);
  });

  test('a transaction that aborts without an error still rejects', async () => {
    const s = await open();
    const spy = jest.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function put() {
      this.transaction.abort();
      return {};
    });
    try {
      await expect(s.putNote('work', 'a.md', { content: 'x' })).rejects.toBeDefined();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('crash pad import', () => {
  const pad = (o) => JSON.stringify({ tab: 't', baseSha: 'sha', savedAt: 1, ...o });

  test('pads become dirty copies and their keys go only after the copy reads back', async () => {
    const storage = memStorage({
      'nr.pad.work.a.md': pad({ content: 'draft' }),
      'nr.pad.work.dir/b.md': pad({ content: 'two', baseSha: undefined }),
      'unrelated': 'x',
    });
    const s = await open({ storage });
    expect(await s.getNote('work', 'a.md')).toMatchObject({ content: 'draft', baseSha: 'sha', dirty: true });
    expect((await s.getNote('work', 'dir/b.md')).content).toBe('two');
    expect(storage.has('nr.pad.work.a.md')).toBe(false);
    expect(storage.has('unrelated')).toBe(true);
  });

  test('corrupt pads, pads without a path and notes already dirty are left in place', async () => {
    const storage = memStorage({
      'nr.pad.work.bad.md': '{',
      'nr.pad.work.nocontent.md': pad({ content: 5 }),
      'nr.pad.work': pad({ content: 'no path' }),
      'nr.pad.work.keep.md': pad({ content: 'pad' }),
    });
    const first = await open({ storage: memStorage() });
    await first.putNote('work', 'keep.md', { content: 'local', dirty: true });
    first.close();
    const s = await open({ storage });
    expect(storage.has('nr.pad.work.bad.md')).toBe(true);
    expect(storage.has('nr.pad.work.nocontent.md')).toBe(true);
    expect(storage.has('nr.pad.work')).toBe(true);
    expect(storage.has('nr.pad.work.keep.md')).toBe(true);
    expect((await s.getNote('work', 'keep.md')).content).toBe('local');
  });

  test('a pad is kept when the copy does not read back equal', async () => {
    const storage = memStorage({ 'nr.pad.work.a.md': pad({ content: 'draft' }) });
    const codec = { seal: async (v) => ({ ...v, content: 'altered' }), open: async (v) => v };
    const s = await open({ storage, codec });
    expect(storage.has('nr.pad.work.a.md')).toBe(true);
    expect(await s.importCrashPad(storage)).toEqual({ imported: 0, skipped: 1 });
  });

  test('a pad imported twice is not duplicated and storage-less opens skip the import', async () => {
    const s = await open({ storage: null });
    const storage = memStorage({ 'nr.pad.work.a.md': pad({ content: 'draft' }) });
    expect(await s.importCrashPad(storage)).toEqual({ imported: 1, skipped: 0 });
    expect(await s.importCrashPad(storage)).toEqual({ imported: 0, skipped: 0 });
    expect(await s.listNotes('work')).toHaveLength(1);
  });

  test('an accept filter keeps refused drafts in place and counts them as skipped', async () => {
    const storage = memStorage({
      'nr.pad.work.a.md': pad({ content: 'ok' }),
      'nr.pad.locked.b.md': pad({ content: 'protected' }),
    });
    const accept = jest.fn((slug) => slug === 'work');
    const s = await open({ storage, accept });
    expect(accept).toHaveBeenCalledWith('locked', 'b.md');
    expect((await s.getNote('work', 'a.md')).content).toBe('ok');
    expect(await s.getNote('locked', 'b.md')).toBeNull();
    expect(storage.has('nr.pad.locked.b.md')).toBe(true);
    expect(storage.has('nr.pad.work.a.md')).toBe(false);
  });

  test('the default storage is localStorage', async () => {
    localStorage.setItem('nr.pad.work.ls.md', pad({ content: 'from ls' }));
    const s = await openOfflineStore({ indexedDB: idb, log: quiet, newId: () => `i${++counter}` });
    expect((await s.getNote('work', 'ls.md')).content).toBe('from ls');
    expect(localStorage.getItem('nr.pad.work.ls.md')).toBeNull();
  });
});

describe('listing dirty copies (#151)', () => {
  test('returns the unsynced copies of every notebook and no clean ones', async () => {
    const s = await open();
    await s.putNote('work', 'a.md', { content: 'a', dirty: true });
    await s.putNote('home', 'b.md', { content: 'b', dirty: true });
    await s.putNote('work', 'clean.md', { content: 'c' });
    const dirty = await s.listDirty();
    expect(dirty.map((n) => [n.slug, n.path, n.content]).sort()).toEqual([['home', 'b.md', 'b'], ['work', 'a.md', 'a']]);
    await s.putNote('work', 'a.md', { dirty: false });
    expect((await s.listDirty()).map((n) => n.path)).toEqual(['b.md']);
  });
});

describe('persistence', () => {
  test('pending operations and dirty copies survive a reopen', async () => {
    const a = await open();
    await a.enqueue({ type: 'update', slug: 'work', path: 'a.md' }, { note: { content: 'v', dirty: true } });
    a.close();
    const b = await open();
    expect(await b.listOutbox()).toHaveLength(1);
    expect((await b.getNote('work', 'a.md')).dirty).toBe(true);
  });

  test('default id and clock work without injection', async () => {
    const s = await openOfflineStore({ indexedDB: idb, storage: null, log: undefined });
    const n = await s.putNote('work', 'a.md', { content: 'x' });
    expect(n.id).toMatch(/^[0-9a-f]{32}$/);
    expect(n.updatedAt).toBeGreaterThan(0);
  });
});

describe('defaults', () => {
  test('the default log writes debug lines to the console', async () => {
    const dbg = jest.spyOn(console, 'debug').mockImplementation(() => {});
    const s = await openOfflineStore({ indexedDB: idb, storage: null });
    await s.enqueue({ type: 'delete', slug: 'work', path: 'a.md' });
    expect(dbg).toHaveBeenCalledWith('[offline-store]', 'operation queued', expect.not.objectContaining({ path: expect.anything() }));
    dbg.mockRestore();
  });

  test('a localStorage that throws on access means no crash-pad import', async () => {
    const desc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('denied'); } });
    try {
      const s = await openOfflineStore({ indexedDB: idb, log: quiet });
      expect(await s.listNotes('work')).toEqual([]);
    } finally {
      if (desc) Object.defineProperty(globalThis, 'localStorage', desc);
      else delete globalThis.localStorage;
    }
  });

  test('the version change of another tab closes this connection', async () => {
    const s = await openOfflineStore({ indexedDB: idb, storage: null, log: quiet });
    const v2 = { ...MIGRATIONS, 2() {} };
    const t = await openOfflineStore({ indexedDB: idb, storage: null, log: quiet, schema: { version: 2, migrations: v2 } });
    await expect(s.listOutbox()).rejects.toBeInstanceOf(OfflineStoreUnavailableError);
    t.close();
  });
});

describe('edge cases', () => {
  test('a rejected request aborts the transaction and surfaces the error', async () => {
    const s = await open();
    const { seq } = await s.enqueue({ type: 'update', slug: 'work', path: 'a.md' });
    await expect(s.enqueue({ type: 'update', slug: 'work', path: 'b.md', seq })).rejects.toBeDefined();
    expect(await s.listOutbox()).toHaveLength(1);
  });

  test('completeOp stores a note given without a fields wrapper', async () => {
    const s = await open();
    const { seq } = await s.enqueue({ type: 'update', slug: 'work', path: 'a.md' });
    await s.completeOp(seq, { note: { path: 'a.md', content: 'q', baseSha: 'n' } });
    expect(await s.getNote('work', 'a.md')).toMatchObject({ content: 'q', baseSha: 'n' });
  });

  test('tryOpenOfflineStore without options reports missing IndexedDB', async () => {
    expect(await tryOpenOfflineStore()).toBeNull();
  });
});

describe('concurrency and uniqueness', () => {
  test('concurrent writes to one note keep a single record', async () => {
    const s = await open();
    await Promise.all([
      s.putNote('work', 'a.md', { content: 'one' }),
      s.putNote('work', 'a.md', { content: 'two', dirty: true }),
    ]);
    const all = await s.listNotes('work');
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ content: 'two', dirty: true });
  });

  test('concurrent patches of one operation are all applied', async () => {
    const s = await open();
    const { seq } = await s.enqueue({ type: 'update', slug: 'work', path: 'a.md' });
    await Promise.all([s.updateOp(seq, { attempts: 5 }), s.updateOp(seq, { state: 'paused' })]);
    expect((await s.listOutbox())[0]).toMatchObject({ attempts: 5, state: 'paused' });
  });

  test('an update cannot revive an operation that completed meanwhile', async () => {
    const s = await open();
    const { seq } = await s.enqueue({ type: 'update', slug: 'work', path: 'a.md' });
    await Promise.all([s.completeOp(seq), s.updateOp(seq, { attempts: 1 })]);
    expect(await s.listOutbox()).toEqual([]);
  });

  test('a serialized write that fails does not block the next one', async () => {
    const s = await open();
    await expect(s.enqueue({ type: 'bad', slug: 'work', path: 'a.md' })).rejects.toBeInstanceOf(TypeError);
    await expect(s.enqueue({ type: 'delete', slug: 'work', path: 'a.md' })).resolves.toMatchObject({ seq: 1 });
  });

  test('a caller-supplied duplicate operation id is rejected', async () => {
    const s = await open();
    await s.enqueue({ type: 'delete', slug: 'work', path: 'a.md', opId: 'same' });
    await expect(s.enqueue({ type: 'delete', slug: 'work', path: 'b.md', opId: 'same' })).rejects.toBeDefined();
    expect(await s.listOutbox()).toHaveLength(1);
  });

  test('a failing crash-pad import closes the connection and rethrows', async () => {
    const storage = memStorage({ 'nr.pad.work.a.md': JSON.stringify({ content: 'x' }) });
    const failing = { seal: async () => { throw new Error('seal'); }, open: async (v) => v };
    const close = jest.spyOn(IDBDatabase.prototype, 'close');
    await expect(openOfflineStore({ indexedDB: idb, storage, codec: failing, log: quiet })).rejects.toThrow('seal');
    expect(close).toHaveBeenCalled();
    close.mockRestore();
  });
});

// The tree snapshot and conflicts stores have no writers yet (#154, #156):
// the tests put records straight into the database.
function rawPut(storeName, rec) {
  return new Promise((resolve, reject) => {
    const o = idb.open(DB_NAME);
    o.onsuccess = () => {
      const db = o.result;
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(rec);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
    o.onerror = () => reject(o.error);
  });
}

async function seed(s) {
  for (const slug of ['work', 'home']) {
    await s.enqueue({ type: 'update', slug, path: 'a.md' }, { note: { content: `${slug} text`, dirty: true } });
    await s.putNote(slug, 'clean.md', { content: 'c' });
    await rawPut('tree', { slug, snapshot: {} });
    await rawPut('conflicts', { id: `c-${slug}`, slug });
  }
}

describe('countUnsynced and clear (#158)', () => {
  test('counts dirty copies, queued operations and conflicts, per notebook or overall', async () => {
    const s = await open();
    await seed(s);
    expect(await s.countUnsynced('work')).toEqual({ dirtyNotes: 1, outbox: 1, conflicts: 1 });
    expect(await s.countUnsynced()).toEqual({ dirtyNotes: 2, outbox: 2, conflicts: 2 });
    expect(await s.countUnsynced('nope')).toEqual({ dirtyNotes: 0, outbox: 0, conflicts: 0 });
  });

  test('clear(slug) removes one notebook everywhere and leaves the others', async () => {
    const s = await open();
    await seed(s);
    await s.clear('work');
    expect(await s.listNotes('work')).toEqual([]);
    expect(await s.countUnsynced('work')).toEqual({ dirtyNotes: 0, outbox: 0, conflicts: 0 });
    expect(await s.listNotes('home')).toHaveLength(2);
    expect((await s.listOutbox()).map((o) => o.slug)).toEqual(['home']);
    expect(await s.countUnsynced('home')).toEqual({ dirtyNotes: 1, outbox: 1, conflicts: 1 });
  });

  test('clear() with no slug empties every store but keeps the schema version', async () => {
    const s = await open();
    await seed(s);
    await s.clear();
    expect(await s.countUnsynced()).toEqual({ dirtyNotes: 0, outbox: 0, conflicts: 0 });
    expect(await s.listNotes('home')).toEqual([]);
    expect(await s.schemaVersion()).toBe(1);
  });

  test('clearing an empty notebook is a no-op', async () => {
    const s = await open();
    await expect(s.clear('work')).resolves.toBeUndefined();
  });
});

describe('completeUpdate and conflict fields (#153)', () => {
  const queue = (s, path, content, baseSha = 's0', slug = 'work') => s.enqueue(
    { type: 'update', slug, path, baseSha },
    { note: { path, fields: { content, dirty: true, baseSha } } },
  );

  test('drops the operation and makes the local copy clean at the response sha, in one go', async () => {
    const s = await open();
    const { seq } = await queue(s, 'a.md', 'text');
    expect(await s.completeUpdate(seq, { sha: 's1', sentContent: 'text' })).toEqual({ requeued: false });
    expect(await s.listOutbox()).toEqual([]);
    expect(await s.getNote('work', 'a.md')).toMatchObject({ content: 'text', baseSha: 's1', dirty: false });
    expect(await s.listDirty()).toEqual([]);
  });

  test('later updates of the note take the new sha as their base and the copy stays dirty', async () => {
    const s = await open();
    const first = await queue(s, 'a.md', 'one');
    await s.updateOp(first.seq, { state: 'inflight' });
    const second = await s.enqueue({ type: 'update', slug: 'work', path: 'a.md', baseSha: 's0' }, { note: { path: 'a.md', fields: { content: 'two', dirty: true } } });
    await queue(s, 'other.md', 'x');
    expect(await s.completeUpdate(first.seq, { sha: 's1', sentContent: 'one' })).toEqual({ requeued: false });
    const ops = await s.listOutbox();
    expect(ops.map((o) => [o.path, o.baseSha, o.seq])).toEqual([['a.md', 's1', second.seq], ['other.md', 's0', ops[1].seq]]);
    expect(await s.getNote('work', 'a.md')).toMatchObject({ content: 'two', baseSha: 's1', dirty: true });
  });

  test('text that changed after the send stays dirty and gets a successor update when none is queued', async () => {
    const s = await open();
    const { seq } = await queue(s, 'a.md', 'sent');
    await s.putNote('work', 'a.md', { content: 'edited meanwhile', dirty: true });
    expect(await s.completeUpdate(seq, { sha: 's1', sentContent: 'sent' })).toEqual({ requeued: true });
    const ops = await s.listOutbox();
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ type: 'update', path: 'a.md', baseSha: 's1', state: 'pending', attempts: 0 });
    expect(ops[0].opId).not.toBe((await queue(s, 'z.md', 'z')).opId);
    expect(await s.getNote('work', 'a.md')).toMatchObject({ content: 'edited meanwhile', dirty: true, baseSha: 's1' });
  });

  test('an answer without a sha clears the base, leaves later updates alone and keeps the old base for a successor', async () => {
    const s = await open();
    const { seq } = await queue(s, 'a.md', 'sent');
    await s.putNote('work', 'a.md', { content: 'newer', dirty: true });
    await s.completeUpdate(seq, { sha: undefined, sentContent: 'sent' });
    expect((await s.listOutbox())[0].baseSha).toBe('s0');
    expect((await s.getNote('work', 'a.md')).baseSha).toBeNull();

    const t = await open({ name: 'other-db' });
    const a = await queue(t, 'a.md', 'one');
    await t.enqueue({ type: 'update', slug: 'work', path: 'a.md', baseSha: 'stale' }, { note: { path: 'a.md', fields: { content: 'two', dirty: true } } });
    await t.completeUpdate(a.seq, { sentContent: 'one' });
    expect((await t.listOutbox())[0].baseSha).toBe('stale');
  });

  test('an operation that is gone (the store was cleared) resolves to null and writes nothing', async () => {
    const s = await open();
    const { seq } = await queue(s, 'a.md', 'text');
    await s.clear();
    expect(await s.completeUpdate(seq, { sha: 's1', sentContent: 'text' })).toBeNull();
    expect(await s.listNotes('work')).toEqual([]);
  });

  test('an operation whose local copy is missing still completes', async () => {
    const s = await open();
    const { seq } = await s.enqueue({ type: 'update', slug: 'work', path: 'a.md', baseSha: 's0' });
    expect(await s.completeUpdate(seq, { sha: 's1', sentContent: 'x' })).toEqual({ requeued: false });
    expect(await s.listOutbox()).toEqual([]);
    expect(await s.listNotes('work')).toEqual([]);
  });

  test('the server sha of a 412 is stored with the operation, readable after a reopen', async () => {
    const s = await open();
    const { seq } = await queue(s, 'a.md', 'text');
    await s.updateOp(seq, { state: 'conflict', currentSha: 'remote-sha', lastError: { kind: 'conflict', status: 412 } });
    s.close();
    const again = await open();
    expect((await again.listOutbox())[0]).toMatchObject({ state: 'conflict', currentSha: 'remote-sha', lastError: { kind: 'conflict', status: 412 } });
  });
});

describe('owner of the local data (#153)', () => {
  test('is null at first, can be set and changed, and survives reopening', async () => {
    const s = await open();
    expect(await s.getOwner()).toBeNull();
    await s.setOwner('alice');
    expect(await s.getOwner()).toBe('alice');
    await s.setOwner('bob');
    expect(await s.getOwner()).toBe('bob');
    s.close();
    const again = await open();
    expect(await again.getOwner()).toBe('bob');
    again.close();
  });

  test('clearing everything forgets the owner but keeps the schema version; clearing one notebook keeps it', async () => {
    const s = await open();
    await s.setOwner('alice');
    await s.clear('work');
    expect(await s.getOwner()).toBe('alice');
    await s.clear();
    expect(await s.getOwner()).toBeNull();
    expect(await s.schemaVersion()).toBe(1);
  });

  test('a rotated operation id is stored (the unique index sees the new one only)', async () => {
    const s = await open();
    const a = await s.enqueue({ type: 'update', slug: 'work', path: 'a.md', opId: 'old-key' });
    await s.enqueue({ type: 'update', slug: 'work', path: 'b.md', opId: 'other' });
    await s.updateOp(a.seq, { opId: 'new-key' });
    expect((await s.listOutbox()).map((o) => o.opId)).toEqual(['new-key', 'other']);
    await s.enqueue({ type: 'update', slug: 'work', path: 'c.md', opId: 'old-key' }); // the old key is free again
    await expect(s.updateOp(a.seq, { opId: 'other' })).rejects.toBeTruthy(); // never a duplicate
    expect((await s.listOutbox()).map((o) => o.opId)).toEqual(['new-key', 'other', 'old-key']);
  });
});

describe('claimAccount (#153 QA-2.1)', () => {
  test('claims an unowned store, keeps the same user, and reports foreign data with unsynced work untouched', async () => {
    const s = await open();
    expect(await s.claimAccount('alice')).toBe('claimed');
    expect(await s.claimAccount('alice')).toBe('same');
    await s.enqueue({ type: 'update', slug: 'work', path: 'a.md' }, { note: { path: 'a.md', fields: { content: 'x', dirty: true } } });
    expect(await s.claimAccount('bob')).toBe('foreign');
    expect(await s.getOwner()).toBe('alice');
    expect(await s.listOutbox()).toHaveLength(1);
  });

  test('replaces an owner that has nothing unsynced and clears that account\'s copies', async () => {
    const s = await open();
    await s.setOwner('alice');
    await s.putNote('work', 'clean.md', { content: 'alice clean', baseSha: 's' });
    expect(await s.claimAccount('bob')).toBe('replaced');
    expect(await s.getOwner()).toBe('bob');
    expect(await s.listNotes('work')).toEqual([]);
    expect(await s.schemaVersion()).toBe(1);
  });

  test('a dirty copy or a conflict also counts as unsynced work', async () => {
    const s = await open();
    await s.setOwner('alice');
    await s.putNote('work', 'd.md', { content: 'x', dirty: true });
    expect(await s.claimAccount('bob')).toBe('foreign');
    await s.removeNote('work', 'd.md');
    expect(await s.claimAccount('bob')).toBe('replaced');
  });
});

describe('claimAccount is atomic (#153 QA-3.2)', () => {
  test('the count, the clear and the owner are one readwrite transaction over every store involved', async () => {
    const s = await open();
    await s.setOwner('alice');
    await s.putNote('work', 'clean.md', { content: 'x', baseSha: 's' });
    const spy = jest.spyOn(IDBDatabase.prototype, 'transaction');
    try {
      expect(await s.claimAccount('bob')).toBe('replaced');
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][0].slice().sort()).toEqual(['conflicts', 'meta', 'notes', 'outbox', 'tree']);
      expect(spy.mock.calls[0][1]).toBe('readwrite');
    } finally {
      spy.mockRestore();
    }
  });

  test('an edit another tab queues around the claim is never wiped: foreign, or kept after the clear', async () => {
    for (let delay = 0; delay < 6; delay += 1) {
      idb = new IDBFactory();
      const tab1 = await open();
      const tab2 = await open();
      await tab1.setOwner('alice');
      await tab1.putNote('work', 'clean.md', { content: 'x', baseSha: 's' });
      const claim = tab1.claimAccount('bob');
      for (let i = 0; i < delay; i += 1) await Promise.resolve();
      const queued = tab2.enqueue({ type: 'update', slug: 'work', path: 'e.md' }, { note: { path: 'e.md', fields: { content: 'edit', dirty: true } } });
      const [result] = await Promise.all([claim, queued]);
      expect(['foreign', 'replaced']).toContain(result);
      expect(await tab1.listOutbox()).toHaveLength(1);
      expect((await tab1.getNote('work', 'e.md'))?.content).toBe('edit');
      expect(await tab1.getOwner()).toBe(result === 'foreign' ? 'alice' : 'bob');
      tab1.close();
      tab2.close();
    }
  });

  test('an edit queued before the claim\'s transaction makes it foreign and nothing is cleared', async () => {
    const tab1 = await open();
    const tab2 = await open();
    await tab1.setOwner('alice');
    await tab2.enqueue({ type: 'update', slug: 'work', path: 'e.md' }, { note: { path: 'e.md', fields: { content: 'edit', dirty: true } } });
    expect(await tab1.claimAccount('bob')).toBe('foreign');
    expect(await tab1.countUnsynced()).toEqual({ dirtyNotes: 1, outbox: 1, conflicts: 0 });
    expect(await tab1.getOwner()).toBe('alice');
    tab1.close();
    tab2.close();
  });
});

describe('conflicts store (#154)', () => {
  const entry = (extra = {}) => ({
    slug: 'work', path: 'a.md', copyPath: 'a (conflict 2026-01-01).md', kind: 'edit-edit',
    remoteSha: 'r1', localText: 'local', remoteText: 'remote', ...extra,
  });

  test('add, list, get, count and remove; the payload is sealed, the index fields are not', async () => {
    const sealed = [];
    const codec = { seal: async (v) => { sealed.push(v); return { box: JSON.stringify(v) }; }, open: async (b) => JSON.parse(b.box) };
    const s = await open({ codec, now: () => 5 });
    const id = await s.addConflict(entry());
    const other = await s.addConflict(entry({ slug: 'play', path: 'b.md' }));
    expect(await s.countConflicts()).toBe(2);
    expect(await s.countConflicts('work')).toBe(1);
    expect(await s.getConflict(id)).toEqual({ id, createdAt: 5, ...entry() });
    expect((await s.listConflicts()).map((c) => c.id)).toEqual([id, other]);
    expect((await s.listConflicts('play')).map((c) => c.path)).toEqual(['b.md']);
    expect(sealed[0]).toMatchObject({ localText: 'local', remoteText: 'remote', path: 'a.md' });
    expect(sealed[0].slug).toBeUndefined();
    expect(await s.removeConflict(id)).toBe(true);
    expect(await s.removeConflict(id)).toBe(false);
    expect(await s.getConflict(id)).toBeNull();
    expect(await s.countUnsynced()).toMatchObject({ conflicts: 1 });
    s.close();
  });

  test('updateConflict changes fields of an entry and keeps the rest sealed; a gone entry resolves null', async () => {
    const s = await open();
    const id = await s.addConflict(entry());
    expect(await s.updateConflict(id, { remoteSha: 'r2', remoteText: 'again' })).toMatchObject({ id, remoteSha: 'r2' });
    expect(await s.getConflict(id)).toMatchObject({ remoteSha: 'r2', remoteText: 'again', localText: 'local', slug: 'work' });
    expect(await s.updateConflict('nope', { remoteSha: 'x' })).toBeNull();
    s.close();
  });

  test('conflicts are listed oldest first, keep a given createdAt and survive reopening', async () => {
    const s = await open();
    await s.addConflict(entry({ path: 'late.md', createdAt: 20 }));
    await s.addConflict(entry({ path: 'early.md', createdAt: 10 }));
    s.close();
    const again = await open();
    expect((await again.listConflicts()).map((c) => c.path)).toEqual(['early.md', 'late.md']);
    await again.clear('work');
    expect(await again.countConflicts()).toBe(0);
    again.close();
  });

  test('settleConflict records the entry, drops the note\'s queued updates and makes the copy the remote text', async () => {
    const s = await open();
    await s.enqueue({ type: 'update', slug: 'work', path: 'a.md', baseSha: 's0' }, { note: { path: 'a.md', fields: { content: 'local', dirty: true } } });
    await s.enqueue({ type: 'update', slug: 'work', path: 'a.md', baseSha: 's0' });
    await s.enqueue({ type: 'update', slug: 'work', path: 'other.md', baseSha: 's0' });
    const [first] = await s.listOutbox();
    const id = await s.settleConflict(first.seq, { entry: entry(), sentContent: 'local', remote: { content: 'remote', sha: 'r1' } });
    expect((await s.listOutbox()).map((o) => o.path)).toEqual(['other.md']);
    expect(await s.getConflict(id)).toMatchObject({ kind: 'edit-edit', localText: 'local' });
    expect(await s.getNote('work', 'a.md')).toMatchObject({ content: 'remote', baseSha: 'r1', dirty: false });
    s.close();
  });

  test('without a remote text the local copy goes (the next read fetches it)', async () => {
    const s = await open();
    await s.enqueue({ type: 'update', slug: 'work', path: 'a.md' }, { note: { path: 'a.md', fields: { content: 'local', dirty: true } } });
    const [op] = await s.listOutbox();
    expect(typeof (await s.settleConflict(op.seq, { entry: entry(), sentContent: 'local', remote: null }))).toBe('string');
    expect(await s.getNote('work', 'a.md')).toBeNull();
    s.close();
  });

  test('without a local copy only the operations and the entry change', async () => {
    const s = await open();
    await s.enqueue({ type: 'update', slug: 'work', path: 'a.md' });
    const [op] = await s.listOutbox();
    expect(typeof (await s.settleConflict(op.seq, { entry: entry(), sentContent: 'x', remote: { content: 'r', sha: 's' } }))).toBe('string');
    expect(await s.getNote('work', 'a.md')).toBeNull();
    expect(await s.listOutbox()).toEqual([]);
    s.close();
  });

  test('text newer than what was sent is stale: nothing changes; a vanished operation resolves null', async () => {
    const s = await open();
    await s.enqueue({ type: 'update', slug: 'work', path: 'a.md' }, { note: { path: 'a.md', fields: { content: 'newer', dirty: true } } });
    const [op] = await s.listOutbox();
    expect(await s.settleConflict(op.seq, { entry: entry(), sentContent: 'older', remote: null })).toBe('stale');
    expect(await s.listOutbox()).toHaveLength(1);
    expect(await s.countConflicts()).toBe(0);
    expect(await s.getNote('work', 'a.md')).toMatchObject({ content: 'newer', dirty: true });
    expect(await s.settleConflict(999, { entry: entry(), sentContent: 'x', remote: null })).toBeNull();
    s.close();
  });
});
