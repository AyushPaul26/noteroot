/**
 * Local note store and outbox in IndexedDB (#150, ADR 0009).
 *
 * Holds what offline editing needs on this device: a per-note local copy
 * (`notes`), the ordered operations still to be replayed (`outbox`), and the
 * `tree`, `conflicts` and `meta` stores later tickets fill. It does no
 * network work (replay is #153) and has no UI (#155).
 *
 * Records keep only what lookups need in clear (random id, slug, dirty
 * flag, state, timestamps). Everything else (path, content, shas, names)
 * sits in a `sealed` field produced by an injectable codec. The default
 * codec is the identity; #158 supplies one that encrypts. Because sealing
 * is async, it always runs before a transaction opens: an IndexedDB
 * transaction commits as soon as the event loop turns on anything that is
 * not an IDB request.
 *
 * A write is one transaction, so a quota error leaves nothing partial and
 * surfaces as a typed {@link OfflineStoreQuotaError}. When IndexedDB is
 * missing or cannot be opened (private mode, blocked, newer schema than
 * this code) {@link tryOpenOfflineStore} returns null after one
 * informational callback and the app keeps today's online-only behaviour.
 *
 * Logs carry operation ids, types and counts only, never note content,
 * paths or tokens.
 */

import { listDrafts } from './prefs.js';

export const DB_NAME = 'noteroot-offline';
export const DB_VERSION = 1;

export const OP_TYPES = ['create', 'update', 'rename', 'move', 'delete'];
export const OP_STATES = ['pending', 'inflight', 'paused', 'conflict', 'failed'];

/** Base class: callers can `instanceof` it to tell store problems apart. */
export class OfflineStoreError extends Error {
  constructor(message, kind, cause) {
    super(message);
    this.name = 'OfflineStoreError';
    this.kind = kind;
    if (cause) this.cause = cause;
  }
}

/** The browser refused a write for lack of space; nothing was stored. */
export class OfflineStoreQuotaError extends OfflineStoreError {
  constructor(cause) {
    super('Not enough browser storage for offline changes.', 'quota', cause);
    this.name = 'OfflineStoreQuotaError';
  }
}

/** IndexedDB is missing, blocked, or holds a newer schema than this code. */
export class OfflineStoreUnavailableError extends OfflineStoreError {
  constructor(reason, cause) {
    super('Offline storage is not available in this browser.', reason, cause);
    this.name = 'OfflineStoreUnavailableError';
  }
}

/** Default codec: stores payloads as they are (replaced by #158). */
export const identityCodec = {
  seal: async (value) => value,
  open: async (value) => value,
};

/**
 * One function per schema version, run in order from the stored version up
 * (records of earlier versions are never touched unless a step does it).
 */
export const MIGRATIONS = {
  1(db) {
    const notes = db.createObjectStore('notes', { keyPath: 'id' });
    notes.createIndex('slug', 'slug');
    notes.createIndex('dirty', 'dirty');
    db.createObjectStore('tree', { keyPath: 'slug' });
    const outbox = db.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true });
    outbox.createIndex('state', 'state');
    outbox.createIndex('opId', 'opId', { unique: true }); // the Idempotency-Key must be unique
    db.createObjectStore('conflicts', { keyPath: 'id' });
    const meta = db.createObjectStore('meta', { keyPath: 'name' });
    meta.put({ name: 'schemaVersion', value: 1 });
  },
};

function defaultLog() {
  return {
    debug: (...a) => console.debug('[offline-store]', ...a),
    warn: (...a) => console.warn('[offline-store]', ...a),
  };
}

function randomId() {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

function isQuota(e) {
  return e?.name === 'QuotaExceededError' || e?.code === 22;
}

function toStoreError(e) {
  return isQuota(e) ? new OfflineStoreQuotaError(e) : e;
}

/** Wrap an IDBRequest in a promise. */
function req(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function openDb(idb, name, schema) {
  return new Promise((resolve, reject) => {
    let r;
    try {
      r = idb.open(name, schema.version);
    } catch (e) {
      reject(new OfflineStoreUnavailableError('open_failed', e));
      return;
    }
    r.onupgradeneeded = (ev) => {
      const tx = r.transaction;
      try {
        for (let v = ev.oldVersion + 1; v <= schema.version; v++) schema.migrations[v](r.result, tx);
      } catch (e) {
        tx.abort();
        reject(new OfflineStoreUnavailableError('upgrade_failed', e));
      }
    };
    r.onsuccess = () => resolve(r.result);
    r.onblocked = () => reject(new OfflineStoreUnavailableError('blocked'));
    r.onerror = () => {
      const e = r.error;
      reject(new OfflineStoreUnavailableError(e?.name === 'VersionError' ? 'newer_schema' : 'open_failed', e));
    };
  });
}

/**
 * Open (creating or upgrading) the store. Rejects with
 * {@link OfflineStoreUnavailableError} when IndexedDB cannot be used.
 */
export async function openOfflineStore({
  indexedDB = globalThis.indexedDB,
  name = DB_NAME,
  schema = { version: DB_VERSION, migrations: MIGRATIONS },
  codec = identityCodec,
  now = () => Date.now(),
  newId = randomId,
  storage,
  accept,
  log = defaultLog(),
} = {}) {
  if (!indexedDB) throw new OfflineStoreUnavailableError('no_indexeddb');
  const db = await openDb(indexedDB, name, schema);
  db.onversionchange = () => db.close(); // let a newer tab upgrade
  const store = makeStore({ db, codec, now, newId, log });
  const pads = storage === undefined ? defaultStorage() : storage;
  try {
    if (pads) await store.importCrashPad(pads, { accept });
  } catch (e) {
    store.close();
    throw e;
  }
  return store;
}

function defaultStorage() {
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

/**
 * Like {@link openOfflineStore} but never rejects: returns null when the
 * store is unavailable, after calling `onUnavailable(reason)` once.
 */
export async function tryOpenOfflineStore(opts = {}) {
  try {
    return await openOfflineStore(opts);
  } catch (e) {
    if (!(e instanceof OfflineStoreUnavailableError)) throw e;
    (opts.log || defaultLog()).warn('offline storage unavailable', { reason: e.kind });
    opts.onUnavailable?.(e.kind);
    return null;
  }
}

function makeStore({ db, codec, now, newId, log }) {
  // A write reads (decoding the sealed payload, which cannot happen inside a
  // transaction) and then writes. Running writers one after another keeps two
  // calls from both seeing "no such note" or from losing each other's patch.
  let queue = Promise.resolve();
  function serial(fn) {
    const result = queue.then(fn);
    queue = result.catch(() => {});
    return result;
  }

  /** Run `fn(stores)` in one transaction; resolves when it commits. */
  function run(names, mode, fn) {
    return new Promise((resolve, reject) => {
      let tx;
      let value;
      try {
        tx = db.transaction(names, mode);
      } catch (e) {
        reject(new OfflineStoreUnavailableError('closed', e));
        return;
      }
      tx.oncomplete = () => resolve(value);
      tx.onabort = () => reject(toStoreError(tx.error || new Error('transaction aborted')));
      tx.onerror = () => {};
      const stores = Object.fromEntries(names.map((n) => [n, tx.objectStore(n)]));
      Promise.resolve()
        .then(() => fn(stores))
        .then((v) => { value = v; })
        .catch((e) => {
          try { tx.abort(); } catch { /* already finished */ }
          reject(toStoreError(e));
        });
    });
  }

  async function decodeNote(rec) {
    const p = await codec.open(rec.sealed);
    return { id: rec.id, slug: rec.slug, dirty: !!rec.dirty, updatedAt: rec.updatedAt, ...p };
  }

  async function decodeOp(rec) {
    const p = await codec.open(rec.sealed);
    return {
      seq: rec.seq, opId: rec.opId, type: rec.type, slug: rec.slug, state: rec.state,
      attempts: rec.attempts, nextAttemptAt: rec.nextAttemptAt, createdAt: rec.createdAt, ...p,
    };
  }

  const NOTE_PAYLOAD = ['path', 'content', 'baseSha', 'tempId', 'serverId'];
  const CONFLICT_PAYLOAD = ['path', 'copyPath', 'kind', 'remoteSha', 'localText', 'remoteText'];
  // `currentSha`: the server's sha a 412 reported (operations parked before #154).
  const OP_PAYLOAD = ['path', 'newPath', 'tempId', 'baseSha', 'createOnly', 'lastError', 'currentSha'];

  function pick(obj, keys) {
    const out = {};
    for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
    return out;
  }

  async function sealNote(n) {
    return {
      id: n.id, slug: n.slug, dirty: n.dirty ? 1 : 0, updatedAt: n.updatedAt,
      sealed: await codec.seal(pick(n, NOTE_PAYLOAD)),
    };
  }

  async function sealConflict(c) {
    return { id: c.id, slug: c.slug, createdAt: c.createdAt, sealed: await codec.seal(pick(c, CONFLICT_PAYLOAD)) };
  }

  async function decodeConflict(rec) {
    const p = await codec.open(rec.sealed);
    return { id: rec.id, slug: rec.slug, createdAt: rec.createdAt, ...p };
  }

  async function sealOp(o) {
    const rec = {
      opId: o.opId, type: o.type, slug: o.slug, state: o.state,
      attempts: o.attempts, nextAttemptAt: o.nextAttemptAt, createdAt: o.createdAt,
      sealed: await codec.seal(pick(o, OP_PAYLOAD)),
    };
    if (o.seq !== undefined) rec.seq = o.seq;
    return rec;
  }

  /** All notes of a notebook, decoded (the path lookup is in memory, ADR 0009). */
  async function listNotes(slug) {
    const raw = await run(['notes'], 'readonly', ({ notes }) => req(notes.index('slug').getAll(slug)));
    return Promise.all(raw.map(decodeNote));
  }

  async function findNote(slug, path) {
    return (await listNotes(slug)).find((n) => n.path === path) || null;
  }

  /** Build the stored record for an upsert, reusing the id of an existing copy. */
  async function noteRecord(slug, path, fields) {
    const prev = await findNote(slug, path);
    const merged = {
      ...(prev || {}), ...fields, path, slug,
      id: prev?.id || newId(), updatedAt: now(),
      dirty: fields.dirty ?? prev?.dirty ?? false,
    };
    return { merged, rec: await sealNote(merged) };
  }

  function putNote(slug, path, fields) {
    return serial(() => putNoteLocked(slug, path, fields));
  }

  async function putNoteLocked(slug, path, fields) {
    const { merged, rec } = await noteRecord(slug, path, fields);
    await run(['notes'], 'readwrite', ({ notes }) => req(notes.put(rec)));
    return merged;
  }

  function removeNote(slug, path) {
    return serial(() => removeNoteLocked(slug, path));
  }

  async function removeNoteLocked(slug, path) {
    const prev = await findNote(slug, path);
    if (!prev) return false;
    await run(['notes'], 'readwrite', ({ notes }) => req(notes.delete(prev.id)));
    return true;
  }

  /**
   * Append an operation to the outbox, optionally with the note copy it
   * refers to, in one transaction. Returns `{seq, opId}`.
   */
  function enqueue(op, { note } = {}) {
    return serial(() => enqueueLocked(op, { note }));
  }

  async function enqueueLocked(op, { note } = {}) {
    if (!OP_TYPES.includes(op?.type)) throw new TypeError(`unknown outbox operation type: ${op?.type}`);
    if (!op.slug) throw new TypeError('an outbox operation needs a notebook slug');
    const rec = await sealOp({
      ...op, opId: op.opId || newId(), state: 'pending', attempts: 0, nextAttemptAt: 0, createdAt: now(),
    });
    let noteRec = null;
    if (note) noteRec = (await noteRecord(op.slug, note.path ?? op.path, note.fields ?? note)).rec;
    const seq = await run(['outbox', 'notes'], 'readwrite', async ({ outbox, notes }) => {
      if (noteRec) await req(notes.put(noteRec));
      return req(outbox.add(rec));
    });
    log.debug('operation queued', { opId: rec.opId, type: rec.type, seq });
    return { seq, opId: rec.opId };
  }

  /** Every dirty note copy of every notebook, decoded (unsynced work, #151). */
  async function listDirty() {
    const raw = await run(['notes'], 'readonly', ({ notes }) => req(notes.index('dirty').getAll(1)));
    return Promise.all(raw.map(decodeNote));
  }

  /** Pending operations in enqueue order. */
  async function listOutbox() {
    const raw = await run(['outbox'], 'readonly', ({ outbox }) => req(outbox.getAll()));
    return Promise.all(raw.map(decodeOp));
  }

  /** Change fields of a queued operation (state, attempts, lastError, ...). */
  function updateOp(seq, patch) {
    return serial(() => updateOpLocked(seq, patch));
  }

  async function updateOpLocked(seq, patch) {
    const cur = await run(['outbox'], 'readonly', ({ outbox }) => req(outbox.get(seq)));
    if (!cur) return null;
    const next = { ...(await decodeOp(cur)), ...patch, seq };
    const rec = await sealOp(next);
    await run(['outbox'], 'readwrite', ({ outbox }) => req(outbox.put(rec)));
    return next;
  }

  /**
   * An operation finished: drop it and, in the same transaction, store the
   * note copy that records its result (e.g. the new `baseSha`).
   */
  function completeOp(seq, { note } = {}) {
    return serial(() => completeOpLocked(seq, { note }));
  }

  async function completeOpLocked(seq, { note } = {}) {
    let noteRec = null;
    let slug;
    if (note) {
      const cur = await run(['outbox'], 'readonly', ({ outbox }) => req(outbox.get(seq)));
      slug = cur?.slug;
      if (slug) noteRec = (await noteRecord(slug, note.path, note.fields ?? note)).rec;
    }
    await run(['outbox', 'notes'], 'readwrite', async ({ outbox, notes }) => {
      if (noteRec) await req(notes.put(noteRec));
      await req(outbox.delete(seq));
    });
    log.debug('operation completed', { seq });
  }

  /**
   * An `update` was applied on the server (#153), in one transaction: the
   * operation is dropped; the note copy becomes clean at the response `sha`
   * unless it holds text newer than `sentContent`, in which case it stays
   * dirty and a successor update is queued when none is; later updates of
   * the same note take `sha` as their `baseSha` (they were queued while this
   * one was in flight, against the older sha). Resolves to `{requeued}`, or
   * to null when the operation is gone (the store was cleared meanwhile).
   */
  function completeUpdate(seq, { sha, sentContent }) {
    return serial(() => completeUpdateLocked(seq, { sha, sentContent }));
  }

  async function completeUpdateLocked(seq, { sha, sentContent }) {
    const raw = await run(['outbox'], 'readonly', ({ outbox }) => req(outbox.get(seq)));
    if (!raw) return null;
    const op = await decodeOp(raw);
    const later = (await listOutbox())
      .filter((o) => o.seq !== seq && o.type === 'update' && o.slug === op.slug && o.path === op.path);
    const note = await findNote(op.slug, op.path);
    const newer = !!note && note.content !== sentContent;
    const requeue = newer && later.length === 0;
    const noteRec = note
      ? (await noteRecord(op.slug, op.path, { baseSha: sha ?? null, dirty: newer || later.length > 0 })).rec
      : null;
    const laterRecs = sha ? await Promise.all(later.map((o) => sealOp({ ...o, baseSha: sha }))) : [];
    const requeueRec = requeue
      ? await sealOp({
        type: 'update', slug: op.slug, path: op.path, baseSha: sha ?? op.baseSha,
        opId: newId(), state: 'pending', attempts: 0, nextAttemptAt: 0, createdAt: now(),
      })
      : null;
    await run(['outbox', 'notes'], 'readwrite', async ({ outbox, notes }) => {
      await req(outbox.delete(seq));
      if (noteRec) await req(notes.put(noteRec));
      for (const rec of laterRecs) await req(outbox.put(rec));
      if (requeueRec) await req(outbox.add(requeueRec));
    });
    log.debug('update completed', { seq, requeued: requeue });
    return { requeued: requeue };
  }

  /** Unresolved conflicts (#154), oldest first; `slug` limits them to one notebook. */
  async function listConflicts(slug) {
    const raw = await run(['conflicts'], 'readonly', ({ conflicts }) => req(conflicts.getAll()));
    const mine = raw.filter((r) => slug === undefined || r.slug === slug);
    return (await Promise.all(mine.map(decodeConflict))).sort((a, b) => a.createdAt - b.createdAt);
  }

  async function getConflict(id) {
    const rec = await run(['conflicts'], 'readonly', ({ conflicts }) => req(conflicts.get(id)));
    return rec ? decodeConflict(rec) : null;
  }

  /** How many conflicts wait for a decision (no decoding), optionally of one notebook. */
  function countConflicts(slug) {
    return run(['conflicts'], 'readonly', async ({ conflicts }) => {
      if (slug === undefined) return req(conflicts.count());
      return (await req(conflicts.getAll())).filter((r) => r.slug === slug).length;
    });
  }

  function addConflict(entry) {
    return serial(() => addConflictLocked(entry));
  }

  async function addConflictLocked(entry) {
    const rec = await sealConflict({ ...entry, id: newId(), createdAt: entry.createdAt ?? now() });
    await run(['conflicts'], 'readwrite', ({ conflicts }) => req(conflicts.add(rec)));
    log.debug('conflict recorded', { id: rec.id });
    return rec.id;
  }

  /** Change fields of a conflict (the remote moved again). Resolves to the entry, or null when it is gone. */
  function updateConflict(id, fields) {
    return serial(async () => {
      const cur = await getConflict(id);
      if (!cur) return null;
      const next = { ...cur, ...fields, id };
      const rec = await sealConflict(next);
      await run(['conflicts'], 'readwrite', ({ conflicts }) => req(conflicts.put(rec)));
      return next;
    });
  }

  /** Remove a conflict (resolved or dismissed). Resolves to whether it existed. */
  function removeConflict(id) {
    return serial(async () => {
      const had = await run(['conflicts'], 'readwrite', async ({ conflicts }) => {
        const found = await req(conflicts.get(id));
        if (found) await req(conflicts.delete(id));
        return !!found;
      });
      if (had) log.debug('conflict removed', { id });
      return had;
    });
  }

  /**
   * A replayed update met a conflict (#154), settled in one transaction: the
   * conflict entry is recorded, every queued update of the note is dropped
   * (their text is the note copy's, and went into the conflict copy) and the
   * local copy either becomes the clean remote text (`remote`:
   * `{content, sha}`) or goes (the next read fetches it). Resolves to the
   * conflict id, `'stale'` when the copy holds text newer than `sentContent`
   * (the caller goes again; nothing changed), or null when the operation is
   * gone (the store was cleared meanwhile).
   */
  function settleConflict(seq, { entry, sentContent, remote }) {
    return serial(() => settleConflictLocked(seq, { entry, sentContent, remote }));
  }

  async function settleConflictLocked(seq, { entry, sentContent, remote }) {
    const raw = await run(['outbox'], 'readonly', ({ outbox }) => req(outbox.get(seq)));
    if (!raw) return null;
    const op = await decodeOp(raw);
    const note = await findNote(op.slug, op.path);
    if (note && note.content !== sentContent) return 'stale';
    const same = (await listOutbox()).filter((o) => o.slug === op.slug && o.path === op.path && o.type === 'update');
    const rec = await sealConflict({ ...entry, id: newId(), createdAt: entry.createdAt ?? now() });
    const noteRec = note && remote
      ? (await noteRecord(op.slug, op.path, { content: remote.content, baseSha: remote.sha, dirty: false })).rec
      : null;
    await run(['outbox', 'notes', 'conflicts'], 'readwrite', async ({ outbox, notes, conflicts }) => {
      await req(conflicts.add(rec));
      for (const o of same) await req(outbox.delete(o.seq));
      if (noteRec) await req(notes.put(noteRec));
      else if (note) await req(notes.delete(note.id));
    });
    log.debug('conflict settled', { seq, id: rec.id });
    return rec.id;
  }

  /**
   * Move crash-pad drafts (localStorage `nr.pad.<slug>.<path>`) into the
   * store as dirty local copies. A key is removed only after the copy is
   * read back equal. A draft whose note already has a dirty local copy, an
   * unreadable draft and one `accept(slug, path)` refuses (a locked or
   * encrypted notebook, #158) are left where they are.
   */
  async function importCrashPad(pads, { accept } = {}) {
    const out = { imported: 0, skipped: 0 };
    for (const d of listDrafts(pads)) {
      let pad;
      try {
        pad = JSON.parse(pads.getItem(d.key));
      } catch {
        pad = null;
      }
      if (!pad || typeof pad.content !== 'string' || !d.path || (accept && !accept(d.slug, d.path))) {
        out.skipped++;
        continue;
      }
      const prev = await findNote(d.slug, d.path);
      if (prev?.dirty) {
        out.skipped++;
        continue;
      }
      await putNote(d.slug, d.path, { content: pad.content, baseSha: pad.baseSha ?? prev?.baseSha, dirty: true });
      const back = await findNote(d.slug, d.path);
      if (back?.dirty && back.content === pad.content) {
        pads.removeItem(d.key);
        out.imported++;
      } else {
        out.skipped++;
      }
    }
    if (out.imported || out.skipped) log.debug('crash pad import', out);
    return out;
  }

  /**
   * Unsynced work held locally, counted without decoding anything: dirty
   * note copies, queued operations and unresolved conflicts. `slug`
   * limits the count to one notebook; omit it for the whole store.
   */
  function countUnsynced(slug) {
    const mine = (r) => slug === undefined || r.slug === slug;
    return run(['notes', 'outbox', 'conflicts'], 'readonly', async ({ notes, outbox, conflicts }) => {
      const [dirty, ops, conf] = await Promise.all([
        req(notes.index('dirty').getAll(1)), req(outbox.getAll()), req(conflicts.getAll()),
      ]);
      return { dirtyNotes: dirty.filter(mine).length, outbox: ops.filter(mine).length, conflicts: conf.filter(mine).length };
    });
  }

  /**
   * Remove every local record of one notebook (notes, tree snapshot,
   * outbox operations, conflicts), or of all notebooks when `slug` is
   * omitted (sign-out, #158). One transaction: either all of it goes or
   * none. It asks nothing; callers warn about unsynced work first
   * (offline-policy.js).
   */
  function clear(slug) {
    return serial(() => clearLocked(slug));
  }

  async function clearLocked(slug) {
    await run(['notes', 'tree', 'outbox', 'conflicts', 'meta'], 'readwrite', async (st) => {
      if (slug === undefined) {
        // The schema version in `meta` stays; the account the data belongs to goes with it.
        await Promise.all([st.notes, st.tree, st.outbox, st.conflicts].map((s) => req(s.clear())));
        await req(st.meta.delete('owner'));
        return;
      }
      const [noteIds, ops, conf] = await Promise.all([
        req(st.notes.index('slug').getAllKeys(slug)), req(st.outbox.getAll()), req(st.conflicts.getAll()),
      ]);
      await Promise.all([
        ...noteIds.map((id) => req(st.notes.delete(id))),
        req(st.tree.delete(slug)),
        ...ops.filter((o) => o.slug === slug).map((o) => req(st.outbox.delete(o.seq))),
        ...conf.filter((c) => c.slug === slug).map((c) => req(st.conflicts.delete(c.id))),
      ]);
    });
    log.debug('local records cleared', { scope: slug === undefined ? 'all' : 'notebook' });
  }

  /**
   * The account (session user name) the local data belongs to, or null
   * (#153): replay never sends one account's queued edits under another.
   */
  async function getOwner() {
    const rec = await run(['meta'], 'readonly', ({ meta }) => req(meta.get('owner')));
    return rec?.value ?? null;
  }

  function setOwner(user) {
    return serial(() => run(['meta'], 'readwrite', ({ meta }) => req(meta.put({ name: 'owner', value: user }))).then(() => undefined));
  }

  /**
   * Make `user` the account the local data belongs to (#153). Resolves to
   * `'same'` (already theirs), `'claimed'` (no owner was recorded),
   * `'replaced'` (another owner held no unsynced work: dirty copies, queued
   * operations, conflicts. Their clean copies are cleared with the owner, so
   * nothing of that account stays) or `'foreign'` (another owner has
   * unsynced work: nothing is changed).
   */
  function claimAccount(user) {
    // One readwrite transaction over every store involved, in the serialized
    // writer: the count of unsynced work and the clear cannot be separated by
    // an edit another tab queues (IndexedDB orders the two transactions).
    return serial(() => run(['notes', 'tree', 'outbox', 'conflicts', 'meta'], 'readwrite', async (st) => {
      const rec = await req(st.meta.get('owner'));
      const owner = rec?.value ?? null;
      if (owner === user) return 'same';
      if (!owner) {
        await req(st.meta.put({ name: 'owner', value: user }));
        return 'claimed';
      }
      const [dirtyNotes, outbox, conflicts] = await Promise.all([
        req(st.notes.index('dirty').count(1)), req(st.outbox.count()), req(st.conflicts.count()),
      ]);
      if (dirtyNotes || outbox || conflicts) return 'foreign';
      await Promise.all([st.notes, st.tree, st.outbox, st.conflicts].map((s) => req(s.clear())));
      await req(st.meta.put({ name: 'owner', value: user }));
      return 'replaced';
    }));
  }

  async function schemaVersion() {
    const rec = await run(['meta'], 'readonly', ({ meta }) => req(meta.get('schemaVersion')));
    return rec?.value;
  }

  return {
    getNote: findNote, listNotes, listDirty, putNote, removeNote,
    enqueue, listOutbox, updateOp, completeOp, completeUpdate,
    listConflicts, getConflict, countConflicts, addConflict, updateConflict, removeConflict, settleConflict,
    importCrashPad, schemaVersion, countUnsynced, clear, getOwner, setOwner, claimAccount,
    close: () => db.close(),
  };
}
