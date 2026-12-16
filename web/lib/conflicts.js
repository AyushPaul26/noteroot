/**
 * Conflicts of queued edits (#154, ADR 0009 "Conflict handling").
 *
 * v1 is the conflict copy: when a replayed edit meets a changed remote, the
 * remote stays and the local text is saved as `<name> (conflict
 * YYYY-MM-DD).md` next to it, with an entry in the `conflicts` store holding
 * both versions until the user decides. Nothing is merged and no text is
 * dropped without an explicit choice; a forced overwrite is only ever sent
 * from {@link createConflictApi}'s `useLocal`, after the caller confirmed.
 *
 * The pure helpers name and save the copy (the sync engine uses them); the
 * store-backed API lists the entries and carries out the user's choices:
 * keep both (the default, already done by the copy), use local, use remote,
 * delete anyway / keep (for a local delete that met a remote edit) and
 * dismiss. Every change fires `nr:conflicts-changed` with `{count}`.
 *
 * Logs carry entry ids and kinds only, never note text or paths.
 */

import { saveNote, getSource, deleteNote } from './notes-api.js';

export const CONFLICTS_CHANGED_EVENT = 'nr:conflicts-changed';
/** edit-edit: 412 on update; edit-delete: remote gone (also a renamed original); create-create; delete-edit. */
export const CONFLICT_KINDS = ['edit-edit', 'edit-delete', 'create-create', 'delete-edit'];
export const MAX_COPY_NAMES = 100;

/** A conflict problem the caller can tell apart by `code`. */
export class ConflictError extends Error {
  constructor(message, code, status) {
    super(message);
    this.name = 'ConflictError';
    this.code = code;
    if (status) this.status = status;
  }
}

/** The local calendar day as `YYYY-MM-DD`. */
export function conflictDate(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** `dir/name.md` -> `dir/name (conflict DATE).md`; copy `n >= 2` adds ` n` after the date. */
export function conflictCopyPath(path, date, n = 1) {
  const slash = path.lastIndexOf('/') + 1;
  const dot = path.lastIndexOf('.');
  const split = dot > slash ? dot : path.length;
  const suffix = n > 1 ? ` ${n}` : '';
  return `${path.slice(0, split)} (conflict ${date})${suffix}${path.slice(split)}`;
}

/** The first conflict-copy path for which `exists(path)` is false. */
export async function pickCopyPath(path, date, exists) {
  for (let n = 1; n <= MAX_COPY_NAMES; n++) {
    const candidate = conflictCopyPath(path, date, n);
    if (!(await exists(candidate))) return candidate;
  }
  throw new ConflictError('No free name for a conflict copy.', 'no-free-name', 409);
}

/**
 * Save `text` as a new note at the first free conflict-copy name. `create(copyPath,
 * n)` must refuse an existing path with a 412 (create-only), which moves on to
 * the next name; any other failure is passed on. Resolves to `{copyPath, sha}`.
 */
export async function saveConflictCopy({ path, date, create }) {
  for (let n = 1; n <= MAX_COPY_NAMES; n++) {
    const copyPath = conflictCopyPath(path, date, n);
    try {
      const res = await create(copyPath, n);
      return { copyPath, sha: res?.sha ?? null };
    } catch (e) {
      if (e?.status !== 412) throw e;
    }
  }
  throw new ConflictError('No free name for a conflict copy.', 'no-free-name', 409);
}

/**
 * The store-backed resolution API.
 *
 * @param {object} o
 * @param {() => Promise<object|null>} o.getStore
 * @param {EventTarget} [o.target]  gets `nr:conflicts-changed`
 * @param {Function} [o.save]       like notes-api `saveNote`
 * @param {Function} [o.read]       like notes-api `getSource`
 * @param {Function} [o.remove]     like notes-api `deleteNote`
 * @param {{info:Function}} [o.log]
 */
export function createConflictApi({
  getStore,
  target = globalThis,
  save = saveNote,
  read = getSource,
  remove = deleteNote,
  log = { info: (...a) => console.info('[conflicts]', ...a) },
}) {
  async function store() {
    const s = await getStore();
    if (!s) throw new ConflictError('Offline storage is not available.', 'no-store');
    return s;
  }

  async function need(s, id) {
    const entry = await s.getConflict(id);
    if (!entry) throw new ConflictError('That conflict is already resolved.', 'gone');
    return entry;
  }

  function mustConfirm(confirmed) {
    if (confirmed !== true) throw new ConflictError('This choice needs a confirmation.', 'confirm-required');
  }

  async function finish(s, entry, action) {
    await s.removeConflict(entry.id);
    log.info('conflict resolved', { id: entry.id, kind: entry.kind, action });
    target.dispatchEvent(new CustomEvent(CONFLICTS_CHANGED_EVENT, { detail: { count: await s.countConflicts() } }));
  }

  // A remote that is gone (404) is not an error here: the text is written as a new note.
  async function currentRemoteSha(slug, path) {
    try {
      return (await read(slug, path, undefined, { preferLocal: false })).sha;
    } catch (e) {
      if (e?.status === 404) return undefined;
      throw e;
    }
  }

  // The remote changed (or vanished) after the conflict was recorded: the
  // entry takes what is there now so the user decides on what they will
  // overwrite, and nothing is sent.
  async function remoteMoved(s, entry) {
    const fields = {};
    try {
      const now = await read(entry.slug, entry.path, undefined, { preferLocal: false });
      fields.remoteSha = now.sha;
      fields.remoteText = now.text;
    } catch (e) {
      if (e?.status === 404) fields.remoteSha = null;
    }
    await s.updateConflict(entry.id, fields);
    target.dispatchEvent(new CustomEvent(CONFLICTS_CHANGED_EVENT, { detail: { count: await s.countConflicts() } }));
    log.info('conflict entry refreshed, the remote changed again', { id: entry.id, kind: entry.kind });
    return new ConflictError('The note changed again since the conflict. Review it before choosing.', 'remote-changed', 412);
  }

  // Run a guarded write; a 412 means the remote moved on since the entry.
  async function guarded(s, entry, write) {
    try {
      return await write();
    } catch (e) {
      throw e?.status === 412 ? await remoteMoved(s, entry) : e;
    }
  }

  return {
    /** Unresolved conflicts, oldest first (optionally one notebook's). */
    async list(slug) {
      return (await store()).listConflicts(slug);
    },
    async count(slug) {
      return (await store()).countConflicts(slug);
    },
    async get(id) {
      return (await store()).getConflict(id);
    },

    /** The default outcome: both versions exist already. Changes nothing; the entry stays until dismissed. */
    async keepBoth(id) {
      return need(await store(), id);
    },

    /**
     * Force the local text over the remote note, guarded by the remote's
     * current sha (If-Match), so a change made since is a 412 and the entry
     * stays. A remote that is gone gets the text as a new note at its path.
     * Needs `confirmed: true`.
     */
    async useLocal(id, { confirmed } = {}) {
      mustConfirm(confirmed);
      const s = await store();
      const entry = await need(s, id);
      if (entry.kind === 'delete-edit') throw new ConflictError('There is no local text to keep.', 'not-applicable');
      // The guard is the version the entry was recorded against, not whatever
      // is there at click time; an entry without one reads the current sha.
      const sha = entry.remoteSha || await currentRemoteSha(entry.slug, entry.path);
      const opts = sha === undefined ? { createOnly: true } : { baseSha: sha, force: !sha };
      await guarded(s, entry, () => save(entry.slug, entry.path, entry.localText, { ...opts, queueOffline: false }));
      await finish(s, entry, 'use-local');
    },

    /**
     * Keep the remote text and discard the local one: the conflict copy goes to
     * the trash unless `keepAsNote` keeps it as a note. Needs `confirmed: true`.
     */
    async useRemote(id, { confirmed, keepAsNote = false } = {}) {
      mustConfirm(confirmed);
      const s = await store();
      const entry = await need(s, id);
      if (entry.kind === 'delete-edit') throw new ConflictError('There is no remote text to keep.', 'not-applicable');
      if (entry.copyPath && !keepAsNote) {
        try {
          await remove(entry.slug, entry.copyPath);
        } catch (e) {
          if (e?.status !== 404) throw e;
        }
      }
      await finish(s, entry, keepAsNote ? 'use-remote-keep' : 'use-remote');
    },

    /** A local delete that met a remote edit: delete the changed note after all. Needs `confirmed: true`. */
    async deleteAnyway(id, { confirmed } = {}) {
      mustConfirm(confirmed);
      const s = await store();
      const entry = await need(s, id);
      if (entry.kind !== 'delete-edit') throw new ConflictError('Only a delete conflict can delete the note.', 'not-applicable');
      try {
        await guarded(s, entry, () => remove(entry.slug, entry.path, undefined, entry.remoteSha ? { baseSha: entry.remoteSha } : undefined));
      } catch (e) {
        if (e?.status !== 404) throw e;
      }
      await finish(s, entry, 'delete-anyway');
    },

    /** Clear the entry. Only once the text is safe: a copy exists, or the note was never deleted ("keep"). */
    async dismiss(id) {
      const s = await store();
      const entry = await need(s, id);
      if (!entry.copyPath && entry.kind !== 'delete-edit') {
        throw new ConflictError('The conflict copy does not exist, keep the entry.', 'no-copy');
      }
      await finish(s, entry, 'dismiss');
    },
  };
}
