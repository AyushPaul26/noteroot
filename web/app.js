import { VimWasm, checkBrowserCompatibility } from '/vim/vimwasm.js';
import { uploadURL, markdownFor, rewriteImageThumbs, rewriteResourceLinks, presignUpload, thumbURL, resolveAttachmentFilename, MAX_UPLOAD_SIZE, UPLOAD_CHUNK_SIZE, uploadChunked, uploadProgressText } from '/lib/upload.js';
import {
  getVimModeState,
  recordVimFailure,
  shouldUseVim as shouldUseVimCore,
  resetVimCircuitBreaker,
  getEditorPreference,
  setEditorPreference,
} from '/lib/vim-mode.js';
import { fetchPanels, renderPanelChips } from '/lib/panels.js';
import { decidePaste, getHtml, getPlainText } from '/lib/paste.js';
import { createSwUpdater } from '/lib/sw-update.js';
import { getUiPluginEnabled, setUiPluginEnabled, syncUiPlugins, destroyAllUiPlugins, stopUiPlugin } from '/lib/ui-plugins.js';
import { createRegistry } from '/lib/plugin-registry.js';
import { UI_PLUGINS } from '/plugins/index.js';

// Front-end plugins register through the contract (#179); their top bar items
// join the top bar registry while they are registered.
const pluginRegistry = createRegistry({
  topbar: { add: addTopbarItem, remove: removeTopbarItem },
  onChange: (e) => {
    if (e.type !== "unregister") return;
    stopUiPlugin(e.id);
    // its top bar item and Settings rows go with it
    applyTopbarLayout(getTopbarLayout());
    const tb = $("topbar-settings");
    if (tb) renderTopbarSettings(tb, { isAvailable: topbarItemAvailable });
    renderPluginsSection();
  },
});
for (const p of UI_PLUGINS) pluginRegistry.register(p);
import { describeStatus, humanSize } from '/lib/stats.js';
function shouldUseVim() {
  return shouldUseVimCore({ checkCompatibility: () => checkBrowserCompatibility() });
}
import { VimEditor } from '/lib/vim-editor.js';
import {
  normalizeNote, changedRange, readFrontmatter, deriveTitle, firstH1, localDate, localDateTime, isValidId,
  splitFrontmatter, replaceH1, ensureH1, setFrontmatterTitle, setFrontmatterField, removeFrontmatterField,
  yamlString,
} from '/lib/frontmatter.js';
import { formatPipeTables } from '/lib/tables.js';
import { coalesceFrame } from '/lib/frame.js';
import { installGlobalErrorLogging, serverReporter } from '/lib/error-log.js';
installGlobalErrorLogging(window, { send: serverReporter() });
import { indentEdit } from '/lib/textedit.js';
import { trimTrailingSpaces, splitLineForWhitespace, softTabBackspaceRange } from '/lib/whitespace.js';
import {
  formatTreeStatus, folderPaths, parentDir, joinPath, ancestors, isWithin,
  cleanRelPath, resolveChild, newNoteContent, baseName,
  folderChoices, displayName, renameTarget, moveTarget,
  parseHiddenFolders, withoutHiddenFolders,
} from '/lib/tree.js';
import { renderTree } from '/lib/tree-view.js';
import { applyTopbarLayout } from '/lib/topbar.js';
import { initSidebarNav, focusSwitchTarget } from '/lib/sidebar-nav.js';
import { SCRATCH_PATH, SCRATCH_START, thresholdReached, scratchIsEmpty, scratchTitle, scratchFileName, scratchNoteContent } from '/lib/scratchpad.js';
import { luaPluginRow } from '/lib/lua-plugins.js';
import { collapsedMenuItems } from '/lib/topbar-menu.js';
import { renderReport, renderStatus } from '/lib/duplicates.js';
import {
  validateCollection, renderCollectionList, renderCollectionHits, renderHitButton,
} from '/lib/collections.js';
import { tableMenuItems, applyTableEdit, replaceText, cursorLineCol } from '/lib/table-tools.js';
import { editTableAid } from '/lib/table-dialog.js';
import { renderTopbarSettings } from '/lib/topbar-settings.js';
import { applySidebarVisibility, renderSidebarVisibility } from '/lib/sidebar-visibility.js';
import { createDock } from '/lib/sheet-dock.js';
import { createStorageStatus, recovered, STORAGE_BANNER_TEXT } from '/lib/storage-status.js';
import { renderCapabilities } from '/lib/storage-capabilities.js';
import {
  checkStorageChange, confirmStorageChange, readStorageChange, cancelStorageChange,
  renderChangeOptions,
} from '/lib/storage-change.js';
import { noteActionItems, renderSearchResults, debounce } from '/lib/mobile.js';
import { formDialog, confirmDialog, infoDialog, showMenu } from '/lib/dialog.js';
import {
  isValidLinkUrl, buildLinkMarkdown, buildNoteLinkMarkdown,
  collectNotePaths, resolveNotePath, filterNotePaths, bodyInsert, adjacentNote,
} from '/lib/attach.js';
import { extractAttachmentRefs, rewriteAttachmentRef } from '/lib/import-attachments.js';
import * as notesApi from '/lib/notes-api.js';
import { describeEncryption, describeJob, applyKeysWarning, describeEstimate, isEncryptionLocked, MIN_PASSWORD_LEN } from '/lib/encryption.js';
import { isOnline, setOnline, onOfflineChange, whenOnline, OFFLINE_WRITE_MESSAGE, OFFLINE_CACHE_NAME, cachedNoteTimestamps, offlineCacheSize, startHeartbeat, precacheNotes } from '/lib/offline.js';
import {
  excludeScope, releaseScope, resetExclusions, confirmDiscard, unsyncedIn, unsyncedAll, clearScope, clearAll,
  isOfflineEligible, EXCLUDED_WRITE_MESSAGE,
} from '/lib/offline-policy.js';
import {
  configureOfflineWrites, isVerifiedPlain, verifyNotebook, offlineEditBlock, rememberFetched, forgetPlain,
} from '/lib/offline-writes.js';
import { startExclusionSync } from '/lib/exclusion-sync.js';
import { createSyncEngine } from '/lib/sync-engine.js';
import { fetchIntegrationStatus, resetIntegrationStatus, probeIntegration, isIntegrationUsable, integrationHealth, logIntegrationBlocked, karakeepArchive, slinkUpload, isHttpUrl } from '/lib/services.js';
import {
  isTextFile, IMPORT_ACCEPT, classifyImport, describeImportFiles, looksLikeNoterootExport, archiveEntries, describeArchiveImport,
  isMarkdown, exportFileName, selectionFileName, summarizeImport, describeImport, uniquePath, downloadBlob,
  downloadUrl,
} from '/lib/transfer.js';
import { renderHelp, isTypingTarget, shortcutFor } from '/lib/help.js';
import {
  RETENTION_NEVER, normalizeRetention, describeRetention, retentionChoices, daysLeft, sortTrashEntries, trashedNoticeText,
} from '/lib/trash.js';
import { fetchSession, signIn, signOut, createAuthFetch, makeLoginGate } from '/lib/auth.js';
import { renderDailyNotes } from '/lib/daily-notes.js';
import { createInstaller } from '/lib/install.js';
import {
  getTheme, setTheme, nextTheme, applyTheme as applyUserTheme,
  getPlacement, setPlacement, togglePlacement, applyPlacement,
  getCollapsed, setCollapsed, replaceCollapsed,
  moveFolderPrefs, removeFolderPrefs,
  getHomepage, setHomepage,
  getSetting, setSetting, getSettings, STATUS_FIELDS, getStatusFields, setStatusField,
  formatDateTime, formatTime,
  isHelpSeen, markHelpSeen, resetPreferences, clearDrafts,
  exportPreferences, importPreferences,
  getBookmarks, toggleBookmark, removeBookmark,
  getTagsCollapsed, setTagsCollapsed, getCollectionsCollapsed, setCollectionsCollapsed, getDailyNotesCollapsed, setDailyNotesCollapsed, getVimrc, setVimrc,
  getTrashCollapsed, setTrashCollapsed, getTrashSort, setTrashSort,
  getKeybindings, setKeybinding, resetKeybindings, DEFAULT_KEYBINDINGS,
  KEYBINDING_LABELS, matchesBinding,
  SIDEBAR_SECTIONS, getSidebarSectionOrder, setSidebarSectionOrder, getSidebarHidden, setSidebarHidden,
  getLastNotebook, setLastNotebook, getTopbarLayout, addTopbarItem, removeTopbarItem,
} from '/lib/prefs.js';

const $ = (id) => document.getElementById(id);
const q = (sel) => document.querySelector(sel);
const qa = (sel) => [...document.querySelectorAll(sel)];

// --- Login mode (#88, ADR 0005) ---
// The session is an HttpOnly cookie. When the server answers "unauthenticated"
// the sign-in form opens over the page; once the user signs in, the request
// that failed is sent again, so an expired session never loses an edit.

function showLoginForm() {
  return new Promise((resolve) => {
    const modal = $("login-modal");
    const form = $("login-form");
    const err = $("login-error");
    const user = $("login-user");
    const pass = $("login-pass");
    const btn = $("login-submit");
    if (!modal || !form) { resolve(false); return; }
    err.hidden = true;
    modal.hidden = false;
    (user.value ? pass : user).focus();
    const onSubmit = async (e) => {
      e.preventDefault();
      btn.disabled = true;
      const r = await signIn(user.value, pass.value);
      pass.value = "";
      btn.disabled = false;
      if (r.ok) {
        form.removeEventListener("submit", onSubmit);
        err.hidden = true;
        modal.hidden = true;
        console.info("[auth] signed in");
        refreshAccount();
        resumeSyncAfterSignIn();
        resolve(true);
        return;
      }
      console.warn("[auth] sign-in refused", { status: r.status });
      err.textContent = r.message;
      err.hidden = false;
      pass.focus();
    };
    form.addEventListener("submit", onSubmit);
  });
}

const loginGate = makeLoginGate(showLoginForm);
// The wrapper watches every request until the server says which auth mode
// it is in; outside login mode it steps aside and fetch is untouched.
let authWatch = true;
globalThis.fetch = createAuthFetch(globalThis.fetch.bind(globalThis), loginGate, () => authWatch);

// Show who is signed in (Settings → About) when login mode is on.
// The account the session reported last (null: no accounts, or signed out).
// Offline edits are bound to it (#153); it is only replaced by a session read
// that succeeded, so going offline keeps the account that was working.
let sessionUser = null;
async function readIdentity() {
  const session = await fetchSession();
  if (session.mode === "unknown") throw new Error("session unknown");
  sessionUser = session.user ?? null;
  return sessionUser;
}

async function refreshAccount() {
  const s = await fetchSession();
  if (s.mode !== "unknown") sessionUser = s.user ?? null;
  if (s.mode !== "login" && s.mode !== "unknown") authWatch = false;
  const row = $("account-row");
  if (row) row.hidden = !(s.mode === "login" && s.authenticated);
  const who = $("account-user");
  if (who) who.textContent = s.user || "";
  return s;
}

refreshAccount().then((s) => {
  if (s.mode === "login" && !s.authenticated) loginGate();
});

// The local note store and outbox (#150) hold this browser's own copy of
// notes (#158) and the edits made offline (#151). Opened lazily, but only
// once the notebook list has told which notebooks are locked: opening it
// imports the localStorage crash-pad drafts (#151), and a draft of a
// locked, encrypted or never-checked notebook must stay where it is.
let localStorePromise = null;
let exclusionsKnown = () => {};
const exclusionsReady = new Promise((resolve) => { exclusionsKnown = resolve; });
function localStore() {
  localStorePromise ??= exclusionsReady
    .then(() => import('/lib/offline-store.js'))
    .then((m) => m.tryOpenOfflineStore({
      accept: (s, p) => isOfflineEligible(s, p) && isVerifiedPlain(s),
      log: { debug() {}, warn: (...a) => console.info('[offline-store]', ...a) },
    }))
    .catch((e) => {
      console.warn("[offline] local store could not be opened", e);
      return null;
    });
  return localStorePromise;
}

// Offline note updates (#151): notes-api.js queues a save that cannot reach
// the server through this wiring. Every tab shares what it learns about
// locked and encrypted notebooks (memory only, never written to storage).
configureOfflineWrites({
  getStore: localStore,
  storage: (() => { try { return window.localStorage; } catch { return null; } })(),
  fetchEncryptionStatus: (s) => notesApi.encryptionStatus(s),
  currentUser: () => sessionUser,
  // An edit refused for another account's unsynced changes: offer Keep/Discard too.
  onAccountMismatch: () => promptAboutOtherAccount(),
  onAccountReplaced: () => handleAccountReplaced(),
  log: { debug: () => {}, warn: (...a) => console.info('[offline-writes]', ...a) },
});
startExclusionSync();

// Sync engine (#153): replays the outbox when the app is online again (one
// tab at a time; the other tabs follow its state). It starts once the local
// store has opened, i.e. once the notebook list is known, and also runs when
// connectivity returns (the heartbeat, #127, feeds that).
const syncEngine = createSyncEngine({
  getStore: localStore,
  // Queued edits are only ever sent under the account that made them: the
  // session user (null where there are no accounts, then nothing is checked).
  getIdentity: readIdentity,
  onAccountReplaced: () => handleAccountReplaced(),
  log: {
    debug() {},
    info: (...a) => console.info("[sync]", ...a),
    warn: (...a) => console.warn("[sync]", ...a),
    error: (...a) => console.error("[sync]", ...a),
  },
});
localStore().then(async (store) => {
  if (!store) return;
  await syncEngine.claimOwner();
  syncEngine.start();
});

// Edits queued by another account than the one signed in now are never sent.
// Keep leaves them on this device unsent; Discard clears the local store.
let accountPromptShown = false;
// Another account took over an empty local store (the session was read online):
// nothing of the previous account stays, so its read cache goes and the
// notebooks are checked again before they are kept offline.
async function handleAccountReplaced() {
  forgetPlain(null);
  await deleteOfflineCache();
  // The session was read online, so the open notebook can be proven plain again at once.
  if (slug) verifyNotebook(slug).catch(() => {});
}

// True when the stored changes were discarded.
async function askAboutOtherAccount() {
  let owner = null;
  try {
    owner = await (await localStore())?.getOwner();
  } catch { /* the question is asked without the name */ }
  const whose = owner ? `another account (${owner})` : "another account";
  const discard = await formDialog({
    title: "Changes from another account",
    message: `Unsynced changes from ${whose} are stored on this device. Keep them (they stay unsent) or discard them. Discarding also removes this device's offline copies of notes.`,
    okLabel: "Discard",
    cancelLabel: "Keep",
    danger: true,
  });
  if (!discard) {
    console.info("[sync] changes of another account kept on this device, unsent");
    return false;
  }
  await dropLocalCopies(null);
  await deleteOfflineCache(); // everything sign-out clears
  await syncEngine.claimOwner();
  syncEngine.resume();
  return true;
}
// One question at a time; asked again only after the state has been left.
let accountPromptOpen = false;
let wasAccountMismatch = false;
function promptAboutOtherAccount() {
  if (accountPromptOpen || accountPromptShown) return;
  accountPromptOpen = true;
  askAboutOtherAccount()
    // After Keep the question is not asked again in this page lifetime (a refused
    // edit then only shows its message) until the halted engine has left the state.
    .then((discarded) => { accountPromptShown = !discarded; })
    .catch((e) => console.warn("[sync] could not ask about the other account", e))
    .finally(() => { accountPromptOpen = false; });
}
syncEngine.subscribe((state) => {
  const mismatch = state.state === "account-mismatch";
  if (mismatch) promptAboutOtherAccount();
  else if (wasAccountMismatch) accountPromptShown = false;
  wasAccountMismatch = mismatch;
});

// After a sign-in (login form, or coming back to the tab after signing in
// elsewhere) replay continues from the first unsent operation.
async function resumeSyncAfterSignIn() {
  const state = syncEngine.getState().state;
  if (state === "needs-sign-in") {
    syncEngine.resume();
    return;
  }
  if (state !== "account-mismatch") return;
  // After Keep: the account that owns the stored changes signed in again.
  try {
    const user = await readIdentity();
    const owner = await (await localStore())?.getOwner();
    if (user && user === owner) syncEngine.resume();
  } catch { /* the session cannot be read now: stay as it is */ }
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) resumeSyncAfterSignIn(); });

// A replay that sent something: the note on screen may have been showing its
// unsynced edit as source; show the server's formatted version now.
window.addEventListener("nr:replay-finished", (e) => {
  if (e.detail?.sent > 0 && !editing && current && document.getElementById("unsynced-banner")) openNote(current);
});

// Ask before local data with unsynced changes is dropped; true to go ahead.
// A store that cannot be read never blocks the action it guards.
async function confirmLocalDiscard(scopeSlug, path, action) {
  try {
    const store = await localStore();
    return await confirmDiscard(
      store,
      () => (scopeSlug === null ? unsyncedAll(store) : unsyncedIn(store, scopeSlug, path)),
      (message) => confirmDialog({ title: "Unsynced offline changes", message, okLabel: "Discard them", danger: true }),
      { action },
    );
  } catch (e) {
    console.warn("[offline] could not check for unsynced changes", e);
    return true;
  }
}

// The service worker's read cache of server responses (notes, tree, pictures)
// is this browser's plaintext of the notes: sign-out and Discard remove it. The
// static app cache stays.
async function deleteOfflineCache() {
  try {
    if ("caches" in window) await caches.delete(OFFLINE_CACHE_NAME);
  } catch (e) {
    console.warn("[offline] could not clear the offline cache", e);
  }
}

// Remove the local copies of a scope (null slug: everything).
async function dropLocalCopies(scopeSlug, path = "") {
  await syncEngine.stop(); // a replay in progress ends before the records go
  // The "checked, not protected" marker goes with the copies (#158): after a
  // lock, encryption, delete or sign-out it must be proven again online.
  forgetPlain(scopeSlug);
  try {
    const store = await localStore();
    if (scopeSlug === null) await clearAll(store);
    else await clearScope(store, scopeSlug, path);
  } catch (e) {
    console.warn("[offline] could not clear local copies", e);
  }
  // stop() ended the run for every notebook: the other notebooks' queued edits
  // go on now (signing out clears everything, nothing to send).
  if (scopeSlug !== null) syncEngine.restart();
}

$("signout")?.addEventListener("click", async () => {
  const btn = $("signout");
  if (!(await confirmLocalDiscard(null, "", "Signing out clears this browser's offline copies."))) return;
  btn.disabled = true;
  if (!(await signOut())) {
    toast("Could not sign out. Try again.", true);
    btn.disabled = false;
    return;
  }
  await dropLocalCopies(null);
  resetExclusions();
  await deleteOfflineCache();
  console.info("[auth] signed out");
  window.location.reload();
});

// --- Mermaid diagram rendering ---

let mermaidReady = null; // Promise<mermaid module> | null

async function loadMermaid() {
  if (mermaidReady) return mermaidReady;
  mermaidReady = import("https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs")
    .then((mod) => {
      const m = mod.default || mod;
      m.initialize({ startOnLoad: false, theme: "neutral", securityLevel: "strict" });
      return m;
    })
    .catch((e) => {
      console.warn("[mermaid] could not load mermaid from the CDN; diagrams will render as plain code", e);
      return null;
    });
  return mermaidReady;
}

let mermaidSeq = 0;

async function renderMermaid(container) {
  const blocks = container.querySelectorAll("pre > code.language-mermaid");
  if (!blocks.length) return;
  const m = await loadMermaid();
  if (!m) return;
  const darkMode = document.documentElement.dataset.theme === "dark"
    || (document.documentElement.dataset.userTheme === "auto"
        && window.matchMedia("(prefers-color-scheme: dark)").matches);
  for (const code of blocks) {
    const pre = code.parentElement;
    const source = code.textContent;
    const id = `mermaid-${++mermaidSeq}`;
    try {
      const { svg } = await m.render(id, source);
      const div = document.createElement("div");
      div.className = "mermaid-diagram";
      div.innerHTML = svg;
      pre.replaceWith(div);
    } catch (_) {
      pre.classList.add("mermaid-error");
    }
  }
  void darkMode; // unused but kept for future theme-aware rendering
}

let current = null; // path of the note shown in the reader
let view = "empty"; // "empty" | "read" | "edit" — see setView
let slug = null;
let lastNote = null; // {path, sha, id, title, ready: Promise}
let openSeq = 0; // invalidates stale async work after navigation
let serverTimezone = ""; // IANA zone from /healthz, read once at boot (fetchVersion)

// --- syntax highlighting (lazy-loaded highlight.js) ---

let hljsReady = null;
function loadHighlightJS() {
  if (hljsReady) return hljsReady;
  hljsReady = import("https://cdn.jsdelivr.net/npm/highlight.js@11/lib/core.min.js")
    .then((core) => {
      const hljs = core.default || core;
      // Load a curated set of common languages up front (small payload).
      const langs = [
        "bash", "c", "cpp", "csharp", "css", "diff", "go", "graphql",
        "ini", "java", "javascript", "json", "kotlin", "lua", "makefile",
        "markdown", "objectivec", "perl", "php", "plaintext", "python",
        "r", "ruby", "rust", "scss", "shell", "sql", "swift", "typescript",
        "xml", "yaml",
      ];
      return Promise.all(langs.map((lang) =>
        import(`https://cdn.jsdelivr.net/npm/highlight.js@11/lib/languages/${lang}.min.js`)
          .then((m) => { hljs.registerLanguage(lang, m.default || m); })
          .catch(() => {}),
      )).then(() => hljs);
    })
    .catch((e) => {
      // CDN unreachable (offline, blocked): code blocks just render
      // unhighlighted rather than failing the note — but silently, so
      // "highlighting stopped working" otherwise has no lead at all.
      console.warn("[highlight] could not load highlight.js from the CDN; code blocks will render unhighlighted", e);
      return null;
    });
  return hljsReady;
}

async function renderCodeHighlighting(container) {
  const blocks = container.querySelectorAll("pre > code[class*='language-']");
  if (!blocks.length) return;
  // Skip mermaid blocks — they are handled by renderMermaid().
  const targets = [...blocks].filter((c) => !c.classList.contains("language-mermaid"));
  if (!targets.length) return;
  const hljs = await loadHighlightJS();
  if (!hljs) return;
  for (const code of targets) {
    try { hljs.highlightElement(code); } catch (_) { /* leave unhighlighted */ }
  }
}

// --- image lightbox ---
// One shared overlay reused for all images in any rendered note.
function setupImgLightbox() {
  const box = $("img-lightbox");
  const img = $("img-lightbox-img");
  if (!box || !img) return;
  const close = () => { box.hidden = true; img.src = ""; img.onerror = null; };
  $("img-lightbox-close")?.addEventListener("click", close);
  box.addEventListener("click", (e) => { if (e.target === box || e.target === img) close(); });
  document.addEventListener("keydown", (e) => { if (!box.hidden && e.key === "Escape") close(); });
}

setupImgLightbox();

function attachImgLightbox(container) {
  const box = $("img-lightbox");
  const lbImg = $("img-lightbox-img");
  if (!box || !lbImg) return;
  container.querySelectorAll("img").forEach((img) => {
    img.addEventListener("click", () => {
      // Strip thumbnail parameters to load the original resource.
      const thumb = img.src;
      const full = thumb.replace(/\/thumb\?.*$/, "");
      // thumbResource serves a cached thumbnail even once its source
      // blob is gone (old sweep, a vault restored without its store),
      // so the original can 404 for a picture that still renders fine
      // inline. Fall back to the thumbnail already on screen rather
      // than a broken image.
      lbImg.onerror = full === thumb ? null : () => {
        lbImg.onerror = null;
        lbImg.src = thumb;
        toast(isOnline()
          ? "Original image is no longer available; showing the saved thumbnail."
          : "You're offline; showing the saved thumbnail instead of the original.", true);
      };
      lbImg.src = full;
      lbImg.alt = img.alt || "";
      box.hidden = false;
    });
  });
}

// --- broken attachment recovery ---
// A note's <img> pointing at this notebook's own resource storage that
// fails to load (blob deleted, corrupted, or a vault restored without
// its store) gets an inline recovery card instead of a dead icon: a
// link into the attachment manager (pre-filtered to the sha) and a
// "Replace…" file picker that uploads a new file and repoints every
// note across the vault that links to it — the same
// replaceAttachmentEverywhere() the attachment manager's own Replace…
// button uses (#123: a note-scoped rewrite here used to leave other
// referencing notes stuck on the old, now-replaced sha).
const RESOURCE_SHA_RE = /\/resources\/([a-f0-9]{64})/i;

function attachBrokenImageRecovery(container, notePath) {
  if (!notePath) return;
  container.querySelectorAll("img").forEach((img) => {
    const m = RESOURCE_SHA_RE.exec(img.src);
    if (!m) return; // not one of this notebook's own attachments
    const sha = m[1].toLowerCase();
    img.addEventListener("error", () => showBrokenAttachment(img, sha), { once: true });
  });
}

function showBrokenAttachment(img, sha) {
  if (!img.isConnected) return; // the note was already re-rendered/closed
  // Offline, this image simply was never cached (#118) — it isn't
  // actually broken, so skip the "Replace…" card: that would suggest
  // data loss and offer an upload that can't succeed without a network.
  if (!isOnline()) {
    const note = document.createElement("div");
    note.className = "broken-attachment offline";
    note.textContent = "🖼️ Not available offline — this image wasn't opened before going offline.";
    img.replaceWith(note);
    return;
  }
  const card = document.createElement("div");
  card.className = "broken-attachment";
  const msg = document.createElement("div");
  msg.className = "broken-attachment-msg";
  msg.append(document.createTextNode("\u26a0\ufe0f "));
  const strong = document.createElement("strong");
  strong.textContent = "Attachment unavailable.";
  msg.append(strong, document.createTextNode(" The original file is missing or could not be loaded."));

  const acts = document.createElement("div");
  acts.className = "broken-attachment-actions";
  const openBtn = document.createElement("button");
  openBtn.type = "button";
  openBtn.className = "btn small ghost";
  openBtn.textContent = "Open attachment manager";
  openBtn.onclick = () => { closeSettingsModal(); openAttachmentsModal(sha); };

  const replaceBtn = document.createElement("button");
  replaceBtn.type = "button";
  replaceBtn.className = "btn small";
  replaceBtn.textContent = "Replace…";
  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = "image/*";
  fileInput.hidden = true;
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (!file) return;
    replaceBtn.disabled = true;
    replaceBtn.textContent = "Replacing…";
    try {
      const { total, failed, unchanged } = await replaceAttachmentEverywhere(sha, file);
      const { message, isError } = describeReplaceResult(total, failed, unchanged);
      toast(message, isError);
      if (isError) {
        replaceBtn.disabled = false;
        replaceBtn.textContent = "Replace…";
      }
    } catch (e) {
      toast(`Replace failed: ${e.message}`, true);
      replaceBtn.disabled = false;
      replaceBtn.textContent = "Replace…";
    }
  });
  replaceBtn.onclick = () => fileInput.click();
  acts.append(openBtn, replaceBtn, fileInput);
  card.append(msg, acts);
  img.replaceWith(card);
}

/**
 * Toast text + error flag for a replaceAttachmentEverywhere() result,
 * shared by the attachment manager's row Replace… button and the
 * broken-attachment recovery card so both report outcomes identically.
 */
function describeReplaceResult(total, failed, unchanged) {
  if (unchanged) {
    return {
      message: "Nothing to replace — the uploaded file is identical to the current attachment.",
      isError: false,
    };
  }
  if (failed.length) {
    return {
      message: `Replaced in ${total - failed.length} of ${total} note${total === 1 ? "" : "s"}; `
        + `${failed.length} could not be saved (edited elsewhere?) and were left pointing at the old attachment.`,
      isError: true,
    };
  }
  return {
    message: total
      ? `Replaced in ${total} note${total === 1 ? "" : "s"}.`
      : "Uploaded the replacement (the old attachment wasn't linked from any note).",
    isError: false,
  };
}

/**
 * Upload `file` as a new resource, repoint every note across the vault
 * that links to `oldSha` at the new one, and delete `oldSha` once
 * nothing references it anymore (#120's attachment-manager "Replace…",
 * also used by the broken-attachment recovery card, #123). A note that
 * was edited elsewhere since (its save conflicts, 412) is skipped
 * rather than clobbered; the old attachment is only deleted when every
 * referencing note was rewritten, so a partial run always leaves it in
 * place and link-reachable rather than orphaned.
 *
 * When the upload happens to hash to `oldSha` itself (the replacement
 * is byte-identical — e.g. re-uploading the original file to repair a
 * missing/corrupted blob), there is nothing to rewrite: every note
 * already points at this sha. That is success, not failure (#122) — it
 * still uploads so a genuinely missing blob gets restored, and still
 * retries whatever's on screen so a stuck broken-attachment card gets
 * a chance to load, but reports `unchanged: true` instead of throwing.
 *
 * Returns {newSha, total, failed, unchanged}, `failed` listing the
 * paths whose save was skipped.
 */
async function replaceAttachmentEverywhere(oldSha, file) {
  const res = await uploadResource(file);
  const newSha = res?.sha;
  if (!newSha) throw new Error("upload did not return a sha");
  if (newSha === oldSha) {
    if (current) await openNote(current, null);
    if (splitPath) await openInSplit(splitPath);
    return { newSha, total: 0, failed: [], unchanged: true };
  }
  const newMime = res.mime || file.type || "";
  const { refs: paths = [] } = await notesApi.listResourceRefs(slug, oldSha);
  const failed = [];
  for (const path of paths) {
    try {
      const src = await notesApi.getSource(slug, path);
      const rewritten = rewriteResourceLinks(src.text, slug, oldSha, newSha, newMime);
      if (rewritten === src.text) continue;
      await notesApi.saveNote(slug, path, rewritten, { baseSha: src.sha });
      if (current === path) await openNote(path, null);
      if (splitPath === path) await openInSplit(path);
    } catch (e) {
      console.warn(`[attachments] replace skipped for "${path}" (edited elsewhere? offline?)`, e);
      failed.push(path);
    }
  }
  if (failed.length === 0) {
    try {
      await notesApi.deleteResource(slug, oldSha);
    } catch (e) {
      console.warn(`[attachments] cleanup of old attachment ${oldSha} failed`, e);
    }
  }
  return { newSha, total: paths.length, failed, unchanged: false };
}

// Wrap each bare <table> in a .table-scroll div so wide tables scroll
// within their own container rather than forcing the whole article to
// scroll horizontally (which would detach the gutter background).
function wrapTables(container) {
  container.querySelectorAll("table").forEach((t) => {
    if (t.parentElement.classList.contains("table-scroll")) return;
    const wrap = document.createElement("div");
    wrap.className = "table-scroll";
    t.parentNode.insertBefore(wrap, t);
    wrap.append(t);
  });
}

// Read-mode heading folds: a caret on every top-level heading hides
// everything up to the next heading of the same or shallower level.
// State lives only on the DOM (not persisted) — a fresh render always
// starts fully unfolded, same as collapsed-folder state does NOT carry
// over to a note's own headings.
function setupHeadingFolds(container) {
  for (const h of container.querySelectorAll(":scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6")) {
    const caret = document.createElement("button");
    caret.type = "button";
    caret.className = "fold-caret";
    caret.setAttribute("aria-label", "Fold this section");
    caret.setAttribute("aria-expanded", "true");
    caret.textContent = "▾";
    caret.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggleHeadingFold(h, caret);
    });
    h.prepend(caret);
  }
}

// A heading's own text, without the fold caret setupHeadingFolds
// prepends to it — anything that lists headings (the panel's Contents)
// wants the title, not "▾Title".
function headingText(h) {
  const copy = h.cloneNode(true);
  copy.querySelector(".fold-caret")?.remove();
  return copy.textContent.trim();
}

function toggleHeadingFold(heading, caret) {
  const level = Number(heading.tagName[1]);
  const folded = !heading.classList.contains("folded");
  heading.classList.toggle("folded", folded);
  caret.textContent = folded ? "▸" : "▾";
  caret.setAttribute("aria-expanded", String(!folded));
  for (let el = heading.nextElementSibling; el; el = el.nextElementSibling) {
    const m = /^H([1-6])$/.exec(el.tagName);
    if (m && Number(m[1]) <= level) break;
    // The split pane appends its links/backlinks panels as further
    // siblings of the note body — folding the last section must not
    // reach past the note content into those.
    if (el.classList.contains("links-panel")) break;
    el.classList.toggle("fold-hidden", folded);
  }
}

function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// --- tree (collapsible folders, decorations, counts) ---

let treeData = null;
let collapsed = new Set();
let decorations = {};
let selectedFolder = null; // folder chosen for "+ Note" / "+ Folder"

// Per-note offline-cache freshness (#119): path -> cached Last-Modified
// (ms), read from the service worker's Cache Storage. Reading it is
// async (Cache Storage), so drawTree() itself stays synchronous and
// just renders whatever this last resolved to; refreshNoteCacheStatus()
// re-reads it and redraws whenever something could have changed it
// (tree reload, notebook switch, a note just opened and so just
// cached, "Clear offline cache").
let noteCacheTimestamps = new Map();

async function refreshNoteCacheStatus() {
  if (!slug) return;
  const mySlug = slug;
  const map = await cachedNoteTimestamps(mySlug);
  if (slug !== mySlug) return; // switched notebooks while this was in flight
  noteCacheTimestamps = map;
  drawTree();
  drawDailyNotes();
}

// --- sidebar: tags (modal list of the notes carrying a tag) ---

let tagsSeq = 0;

function drawTagsCollapsed() {
  const on = getTagsCollapsed() && !isPhone(); // the phone dock shows it whole (ADR 0011)
  $("tags-list").hidden = on;
  $("tags-caret").textContent = on ? "▸" : "▾";
  $("tags-toggle").setAttribute("aria-expanded", String(!on));
}

// Tags live in note frontmatter, so any save, rename, move, delete or
// restore can change them. Debounced: autosave must not rescan the vault
// on every pause.
let tagsTimer = 0;
function scheduleTags() {
  clearTimeout(tagsTimer);
  tagsTimer = setTimeout(() => { refreshTags(); refreshCollectionView(); }, 800);
}

async function refreshTags() {
  const section = $("tags-section");
  if (!section) return;
  // A locked-and-not-yet-unlocked notebook must not show this section's
  // content: without this check, a fetch started just before the lock
  // state updates (or a debounced scheduleTags() call) can resolve
  // after drawTree() has hidden everything and re-show it regardless.
  if (!slug || (notebookLock.locked && !notebookLock.unlocked)) { section.hidden = true; return; }
  const seq = ++tagsSeq;
  const mine = slug;
  let tags = {};
  try {
    ({ tags = {} } = await notesApi.listTags(mine, undefined, {
      // The first build of a large vault takes many seconds (#222): show
      // how far it is instead of an empty section, and stop polling once
      // a newer refresh or another notebook took over.
      onProgress: (p) => {
        if (seq !== tagsSeq) return;
        const list = $("tags-list");
        list.replaceChildren();
        const msg = document.createElement("p");
        msg.className = "muted small";
        msg.setAttribute("role", "status");
        msg.textContent = `Indexing notes\u2026 ${p.indexed} of ${p.total}`;
        list.append(msg);
      },
      cancelled: () => seq !== tagsSeq || slug !== mine,
    }));
  } catch (e) {
    // Tags are a convenience: a failed scan just leaves the section
    // empty rather than showing an error — still worth a console
    // trace, since a persistently empty tags list otherwise looks
    // like "no tags exist" rather than "the scan keeps failing".
    console.warn(`[tags] scan failed for "${mine}"`, e);
  }
  if (seq !== tagsSeq) return;
  // Re-check: see the matching comment in refreshDailyNotes().
  if (!slug || (notebookLock.locked && !notebookLock.unlocked)) { section.hidden = true; return; }
  const names = Object.keys(tags).sort((a, b) => a.localeCompare(b));
  const list = $("tags-list");
  list.replaceChildren();
  if (!names.length) {
    const p = document.createElement("p");
    p.className = "muted small";
    p.textContent = "No tags yet. Add tags: [a, b] to a note's frontmatter.";
    list.append(p);
  }
  for (const name of names) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "tag-item";
    b.setAttribute("role", "listitem");
    const label = document.createElement("span");
    label.textContent = `#${name}`;
    const count = document.createElement("span");
    count.className = "count";
    count.textContent = String(tags[name].length);
    b.append(label, count);
    b.addEventListener("click", () => showTagNotes(name, tags[name]));
    list.append(b);
  }
  section.hidden = false;
  drawTagsCollapsed();
}

async function showTagNotes(name, paths) {
  const ul = document.createElement("div");
  ul.className = "attach-note-list";
  for (const p of paths) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "attach-note-item";
    item.textContent = p;
    item.addEventListener("click", () => {
      // The dialog's only button is the last one: close it, then open.
      item.closest(".dialog")?.querySelector(".dialog-buttons button:last-child")?.click();
      openNote(p, null);
    });
    ul.append(item);
  }
  await infoDialog({
    title: `#${name} — ${paths.length} note${paths.length === 1 ? "" : "s"}`,
    message: "",
    extra: ul,
    okLabel: "Close",
  });
}

$("tags-toggle")?.addEventListener("click", () => {
  if (isPhone()) return; // the header names the dock view on a phone (ADR 0011)
  setTagsCollapsed(!getTagsCollapsed());
  drawTagsCollapsed();
});

// Near-duplicate report (#263, moved to Settings > Data in #312): asked for
// on demand, so nothing is fetched until the button is used. Reporting only:
// the view offers no merge or delete. The poll ends when the dialog closes
// or the notebook changes.
async function showDuplicates() {
  if (!slug) return;
  if (notebookLock.locked && !notebookLock.unlocked) {
    toast("Unlock this notebook to look for near-duplicate notes.", true);
    return;
  }
  closeSettingsModal();
  const mine = slug;
  const box = document.createElement("div");
  box.className = "dup-box";
  box.append(renderStatus({ kind: "loading" }));
  let closed = false;
  const dialog = infoDialog({
    title: "Near-duplicate notes",
    message: "Notes whose text is almost identical, such as accidental copies. This is not a list of related or linked notes.",
    extra: box,
    okLabel: "Close",
  }).then(() => { closed = true; });
  try {
    const data = await notesApi.listDuplicates(mine, undefined, {
      onProgress: (p) => box.replaceChildren(renderStatus({ kind: "building", indexed: p.indexed, total: p.total })),
      cancelled: () => closed || slug !== mine,
    });
    if (data && !closed) {
      box.replaceChildren(renderReport(data, {
        onOpen: (p) => {
          // The dialog's only button is the last one: close it, then open.
          box.closest(".dialog")?.querySelector(".dialog-buttons button:last-child")?.click();
          openNote(p, null);
        },
      }));
    }
  } catch (e) {
    console.warn(`[duplicates] report failed for "${mine}"`, e);
    if (!closed) box.replaceChildren(renderStatus({ kind: "error", message: e.message }));
  }
  await dialog;
  // The dialog's opener sat in the Settings modal, closed above: give the
  // focus to the control that opens Settings (the ⋮ menu on a phone, where
  // the gear is folded away) rather than letting it drop.
  const back = [$("settingsbtn"), $("morebtn")].find((b) => b && getComputedStyle(b).display !== "none");
  back?.focus();
}

$("dup-open")?.addEventListener("click", () => { showDuplicates(); });

// --- sidebar: collections, saved searches (#260) ---
// A collection is a name and a query kept on the server (#259). Opening
// one lists the notes that query matches right now, in the note pane like
// search results. Nothing is requested while the notebook is locked.

let collectionsSeq = 0;
let collectionViewSeq = 0;
let collectionItems = [];

function drawCollectionsCollapsed() {
  const on = getCollectionsCollapsed() && !isPhone(); // the phone dock shows it whole (ADR 0011)
  $("collections-list").hidden = on;
  $("collections-caret").textContent = on ? "▸" : "▾";
  $("collections-toggle").setAttribute("aria-expanded", String(!on));
}

// The id of the collection whose result list the note pane shows, if any.
function shownCollectionId() {
  return $("note").querySelector(".collection-summary")?.dataset.id ?? null;
}

function drawCollections() {
  renderCollectionList($("collections-list"), collectionItems, {
    onOpen: (c) => { showCollection(c); },
    onEdit: (c) => { editCollection(c); },
    onDelete: (c) => { removeCollection(c); },
    onCreate: () => { createCollectionFromUi(); },
    activeId: shownCollectionId(),
  });
}

function hideCollections() {
  collectionItems = [];
  $("collections-list").replaceChildren();
  $("collections-section").hidden = true;
}

async function refreshCollections() {
  const section = $("collections-section");
  if (!section) return;
  if (!slug || (notebookLock.locked && !notebookLock.unlocked)) { hideCollections(); return; }
  const seq = ++collectionsSeq;
  const mine = slug;
  let failure = null;
  try {
    ({ collections: collectionItems = [] } = await notesApi.listCollections(mine));
  } catch (e) {
    collectionItems = [];
    if (seq !== collectionsSeq) return;
    // An encrypted notebook that is still locked lists nothing, not even names.
    if (isEncryptionLocked(e)) { hideCollections(); return; }
    console.warn(`[collections] load failed for "${mine}"`, e);
    failure = e;
  }
  if (seq !== collectionsSeq || slug !== mine) return;
  // Re-check: the lock state may have changed while the request was out.
  if (notebookLock.locked && !notebookLock.unlocked) { hideCollections(); return; }
  section.hidden = false;
  drawCollectionsCollapsed();
  if (failure) {
    const p = document.createElement("p");
    p.className = "muted small";
    p.setAttribute("role", "alert");
    p.textContent = `Could not load collections: ${failure.message}`;
    $("collections-list").replaceChildren(p);
    return;
  }
  drawCollections();
}

// Fetch a collection's notes into the note pane. `fresh` is a user action
// (scroll to the top, show failures); otherwise it is a quiet refresh that
// leaves what is on screen when the request fails.
async function loadCollectionView(id, { fresh }) {
  const mine = slug;
  const seq = ++collectionViewSeq;
  try {
    const data = await notesApi.collectionNotes(mine, id);
    if (seq !== collectionViewSeq || slug !== mine || view !== "results") return;
    $("note").replaceChildren(renderCollectionHits(data, (p) => openNote(p, null)));
    if (fresh) $("note").scrollTop = 0;
    drawCollections();
  } catch (e) {
    if (seq !== collectionViewSeq || slug !== mine || view !== "results") return;
    if (!fresh) { console.warn(`[collections] refresh failed for "${mine}"`, e); return; }
    $("note").replaceChildren(emptyState({ icon: "⚠️", title: "Collection failed", body: e.message }));
  }
}

async function showCollection(c) {
  if (!slug) return;
  // Results take over the note pane, like search: leave the editor first.
  await flushEditor();
  await closeEditor();
  current = null;
  lastNote = null;
  openSeq += 1;
  document.querySelectorAll(".node.active").forEach((n) => n.classList.remove("active"));
  setStatus("Read", { text: null });
  setView("results");
  await loadCollectionView(c.id, { fresh: true });
}

// A note changed (save, rename, move, delete): the open list may too.
function refreshCollectionView() {
  const id = shownCollectionId();
  if (id && view === "results") loadCollectionView(id, { fresh: false });
}

// The create and edit form. A failed save reopens it with what was typed
// and the reason, so nothing the person wrote is lost.
async function collectionForm({ title, okLabel, values, save }) {
  let { name, query } = values;
  let problem = "";
  for (;;) {
    let extra = null;
    if (problem) {
      extra = document.createElement("p");
      extra.className = "dialog-error";
      extra.setAttribute("role", "alert");
      extra.textContent = problem;
    }
    const r = await formDialog({
      title,
      okLabel,
      extra,
      fields: [
        { name: "name", label: "Name", value: name, placeholder: "Reading list" },
        { name: "query", label: "Search query", value: query, placeholder: "tag:reading", hint: "Runs the same search as the search box." },
      ],
      validate: validateCollection,
    });
    if (!r) return null;
    name = r.name;
    query = r.query;
    try {
      return await save({ name: name.trim(), query: query.trim() });
    } catch (e) {
      console.warn("[collections] save failed", e);
      problem = `Could not save: ${e.message}`;
    }
  }
}

async function createCollectionFromUi() {
  const mine = slug;
  if (!mine) return;
  const made = await collectionForm({
    title: "New collection",
    okLabel: "Create",
    values: { name: "", query: ($("q")?.value ?? "").trim() },
    save: (v) => notesApi.createCollection(mine, v.name, v.query),
  });
  if (!made) return;
  await refreshCollections();
  toast(`Collection \u201c${made.name}\u201d created`);
}

async function editCollection(c) {
  const mine = slug;
  if (!mine) return;
  const saved = await collectionForm({
    title: "Edit collection",
    okLabel: "Save",
    values: { name: c.name, query: c.query },
    save: async (v) => {
      const changes = {};
      if (v.name !== c.name) changes.name = v.name;
      if (v.query !== c.query) changes.query = v.query;
      return Object.keys(changes).length ? notesApi.updateCollection(mine, c.id, changes) : c;
    },
  });
  if (!saved) return;
  await refreshCollections();
  if (shownCollectionId() === c.id) loadCollectionView(c.id, { fresh: false });
}

async function removeCollection(c) {
  const mine = slug;
  if (!mine) return;
  const ok = await confirmDialog({
    title: "Delete collection",
    message: `Delete the collection \u201c${c.name}\u201d? The notes it lists are not deleted.`,
    okLabel: "Delete",
    danger: true,
  });
  if (!ok) return;
  try {
    await notesApi.deleteCollection(mine, c.id);
  } catch (e) {
    console.warn("[collections] delete failed", e);
    toast(`Could not delete the collection: ${e.message}`, true);
    return;
  }
  if (shownCollectionId() === c.id) {
    collectionViewSeq += 1;
    $("note").replaceChildren(emptyState({
      icon: "\u{1F5C2}\uFE0F",
      title: "Collection deleted",
      body: `\u201c${c.name}\u201d was deleted. The notes it listed are still in the notebook.`,
    }));
  }
  await refreshCollections();
}

$("collections-toggle")?.addEventListener("click", () => {
  if (isPhone()) return; // the header names the dock view on a phone (ADR 0011)
  setCollectionsCollapsed(!getCollectionsCollapsed());
  drawCollectionsCollapsed();
});
$("collections-add")?.addEventListener("click", () => { createCollectionFromUi(); });

function drawBookmarks() {
  const section = $("bookmarks-section");
  const list = $("bookmarks-list");
  if (!section || !list) return;
  const pins = slug ? getBookmarks(slug) : [];
  section.hidden = pins.length === 0;
  list.textContent = "";
  for (const path of pins) {
    const item = document.createElement("div");
    item.className = "bookmark-item" + (path === current ? " active" : "");
    const link = document.createElement("a");
    link.href = "#";
    link.className = "bookmark-link";
    link.textContent = baseName(path).replace(/\.md$/i, "");
    link.title = path;
    link.onclick = (e) => { e.preventDefault(); openNote(path, null); };
    const rm = document.createElement("button");
    rm.className = "bookmark-remove btn icon-btn ghost";
    rm.title = "Remove pin";
    rm.textContent = "×";
    rm.onclick = (e) => { e.stopPropagation(); removeBookmark(slug, path); drawBookmarks(); };
    item.append(link, rm);
    list.append(item);
  }
}

// --- sidebar root menu: cache the whole notebook for offline (#144) ---

/** The running "cache all notes" job, if any: one at a time. */
let cacheJob = null;

function cancelCacheJob() {
  if (cacheJob) cacheJob.ctl.abort();
}

/** Why caching cannot start right now, or "" when it can. */
function cacheAllBlocker() {
  if (!isOnline()) return "you are offline";
  if (notebookLock.locked && !notebookLock.unlocked) return "locked";
  if (encryptionState && encryptionState.enabled && encryptionState.locked) return "locked";
  return "";
}

function showRootMenu(x, y) {
  if (!slug) return;
  const items = [];
  if (cacheJob) {
    items.push({
      label: `Stop caching (${cacheJob.done} of ${cacheJob.total})`,
      onSelect: cancelCacheJob,
    });
  } else {
    const why = cacheAllBlocker();
    items.push({
      label: why ? `Cache all notes for offline (${why})` : "Cache all notes for offline",
      disabled: !!why,
      onSelect: cacheAllNotes,
    });
  }
  showMenu(x, y, items);
}

/**
 * Fetch every note the way opening it would (rendered view and source),
 * so the service worker keeps a copy of each and the tree dots turn
 * green. Safe to repeat: a second run just refreshes the copies.
 */
async function cacheAllNotes() {
  if (!slug || cacheJob) return;
  const why = cacheAllBlocker();
  if (why) { toast(`Cannot cache notes: ${why}.`, true); return; }
  const mySlug = slug;
  const paths = notePathsInOrder();
  if (!paths.length) { toast("This notebook has no notes to cache."); return; }

  const ctl = new AbortController();
  const job = { ctl, done: 0, total: paths.length };
  cacheJob = job;
  let refreshedAt = 0;
  toast(`Caching ${paths.length} note${paths.length === 1 ? "" : "s"} for offline…`);
  const res = await precacheNotes(paths, async (p) => {
    if (slug !== mySlug) { ctl.abort(); return; }
    await Promise.all([notesApi.getNote(mySlug, p), notesApi.getSource(mySlug, p)]);
  }, {
    signal: ctl.signal,
    onProgress: ({ done, total }) => {
      job.done = done;
      toast(`Caching for offline… ${done} of ${total}`);
      if (done - refreshedAt >= 10 && slug === mySlug) {
        refreshedAt = done;
        refreshNoteCacheStatus();
      }
    },
  });
  cacheJob = null;
  if (slug === mySlug) {
    await refreshNoteCacheStatus();
    updateOfflineCacheSize();
  }
  const cached = res.done - res.failed;
  if (res.cancelled || ctl.signal.aborted) toast(`Stopped: ${cached} of ${res.total} notes cached.`);
  else if (res.offline) toast(`Went offline: ${cached} of ${res.total} notes cached.`, true);
  else if (res.failed) toast(`Cached ${cached} of ${res.total} notes; ${res.failed} could not be read (locked or removed).`, true);
  else toast(`Cached all ${res.total} notes for offline.`);
}

// --- a trashed note, open for viewing only (#142) ---
//
// The note is not "current": current/lastNote stay null, so every path
// that edits (the Edit button and shortcut, saving, task checkboxes,
// rename, delete-from-tree, refresh-note) has nothing to act on. The
// server has no write route for a trashed note either.

/** Trash entry name of the note on screen, or null. */
let trashedOpen = null;

function syncTrashActive() {
  document.querySelectorAll("#trash-sidebar-list .trash-item").forEach((el) => {
    el.classList.toggle("active", el.dataset.name === trashedOpen);
  });
}

function trashBanner(en) {
  const bar = document.createElement("div");
  bar.className = "trash-banner";
  bar.setAttribute("role", "status");
  const text = document.createElement("span");
  text.className = "trash-banner-text";
  text.textContent = trashedNoticeText(en);
  const restore = document.createElement("button");
  restore.type = "button";
  restore.className = "btn small";
  restore.id = "trash-banner-restore";
  restore.textContent = "Restore";
  restore.onclick = () => guarded(async () => {
    const res = await notesApi.restoreTrash(slug, en.name);
    toast(`Restored ${res.path}`);
    await refreshTree();
    await refreshTrashSection();
    await openNote(res.path, null);
  });
  const forget = document.createElement("button");
  forget.type = "button";
  forget.className = "btn small danger";
  forget.id = "trash-banner-delete";
  forget.textContent = "Delete permanently";
  forget.onclick = () => guarded(async () => {
    const ok = await confirmDialog({
      title: "Delete permanently",
      message: `Delete “${en.origPath || en.name}” for good? This cannot be undone.`,
      okLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    await notesApi.deleteTrashEntry(slug, en.name);
    toast(`Deleted ${en.origPath || en.name}`);
    closeNote();
    await refreshTrashSection();
  });
  bar.append(text, restore, forget);
  return bar;
}

async function openTrashedNote(en) {
  if (!slug) return;
  if (editing) {
    const left = editing.path;
    if (!(await flushEditor())) toast(`Could not save “${left}”; your changes are kept as a draft in this browser.`, true);
    closeEditorNow();
  }
  const seq = ++openSeq;
  let n;
  try {
    n = await notesApi.getTrashedNote(slug, en.name);
  } catch (e) {
    if (seq === openSeq) toast(e.message, true);
    return;
  }
  if (seq !== openSeq) return;

  current = null;
  lastNote = null;
  document.querySelectorAll(".node.active").forEach((el) => el.classList.remove("active"));
  const body = document.createElement("div");
  body.className = "trash-note-body";
  body.innerHTML = rewriteImageThumbs(n.html || "", slug, { maxWidth: 800, maxHeight: 600 });
  // Task-list boxes render disabled; they stay that way (no activateTaskCheckboxes).
  body.querySelectorAll("input[type=checkbox]").forEach((c) => { c.disabled = true; });
  $("note").replaceChildren(trashBanner(en), body);
  applyExternalLinkTargets(body);
  renderMermaid(body);
  renderCodeHighlighting(body);
  wrapTables(body);
  attachImgLightbox(body);
  setupHeadingFolds(body);
  trashedOpen = en.name;
  setView("trash");
  syncTrashActive();
  $("note").scrollTop = 0;
  document.title = `${n.title || en.origPath || en.name} (trash) — noteroot`;
  setStatus("Read", { text: null });
  if (isPhone()) setDrawer(false);
}

// --- sidebar: daily notes ---

// What the last refresh fetched, so a cache-status change (or opening
// another note) can redraw the list without another tree request.
let dailyNotesData = { folder: "daily", notes: [] };

/**
 * Daily notes are regular notes, so their rows carry what tree rows
 * carry: the offline-cache dot (#143) and the same actions menu, which
 * is where Delete lives.
 */
function drawDailyNotes() {
  const list = $("daily-notes-list");
  if (!list) return;
  renderDailyNotes(list, dailyNotesData.notes, {
    folder: dailyNotesData.folder,
    current,
    cacheTimestamps: noteCacheTimestamps,
    onOpen: (note) => openNote(note.path, null),
    onMenu: showNodeMenu,
  });
}

async function refreshDailyNotes() {
  const section = $("daily-notes-section");
  const list = $("daily-notes-list");
  if (!section || !list) return;
  // See the matching comment in refreshTags(): a locked-and-unopened
  // notebook must never show this section's content, even if a fetch
  // in flight resolves after drawTree() has already hidden it.
  if (!slug || (notebookLock.locked && !notebookLock.unlocked)) { section.hidden = true; return; }

  const folder = getSetting('dailyNotesFolder').trim() || 'daily';
  let notes = [];
  try {
    const tree = await notesApi.getTree(slug);
    function collect(node) {
      if (node.isDir) {
        for (const c of node.children || []) collect(c);
      } else if (node.path.startsWith(folder + '/') && node.path.endsWith('.md')) {
        notes.push(node);
      }
    }
    collect(tree);
  } catch (e) {
    console.warn(`[daily-notes] tree fetch failed for "${slug}"`, e);
    section.hidden = true;
    return;
  }
  // Re-check: the notebook can have been locked while that fetch was
  // in flight (racing refreshNotebookLock() on the same boot/switch).
  if (!slug || (notebookLock.locked && !notebookLock.unlocked)) { section.hidden = true; return; }

  // Sort by date (newest first)
  notes.sort((a, b) => b.path.localeCompare(a.path));

  $("daily-notes-label").textContent = `Daily Notes - ${folder}`;
  $("daily-notes-count").textContent = `(${notes.length})`;

  dailyNotesData = { folder, notes };
  drawDailyNotes();
  section.hidden = false;
  drawDailyNotesCollapsed();
}

// Mirrors drawTagsCollapsed() (#96: "exactly displayed as how Tags
// section is") — same persisted-across-reload fold state, not just the
// same look.
function drawDailyNotesCollapsed() {
  const on = getDailyNotesCollapsed() && !isPhone(); // the phone dock shows it whole (ADR 0011)
  $("daily-notes-list").hidden = on;
  $("daily-notes-caret").textContent = on ? "▸" : "▾";
  $("daily-notes-toggle").setAttribute("aria-expanded", String(!on));
}

$("daily-notes-toggle")?.addEventListener("click", () => {
  if (isPhone()) return; // the header names the dock view on a phone (ADR 0011)
  setDailyNotesCollapsed(!getDailyNotesCollapsed());
  drawDailyNotesCollapsed();
});

// --- sidebar section reordering (#115) ---
//
// Pins and the notebook tree are fixed; Daily Notes/Tags/Trash can be
// dragged by their title into a different order, gated behind a lock
// setting (default on) so a stray drag never rearranges the sidebar by
// accident. Dragging is native HTML5 DnD on each section's header
// element — a plain click (no pointer movement) still toggles that
// section's fold as before, since dragstart only fires once the
// pointer actually moves while held down.

const SIDEBAR_DRAG_HANDLE = { "daily-notes": "daily-notes-toggle", tags: "tags-toggle", collections: "collections-toggle", trash: "trash-toggle" };

let sidebarDragKey = null;

// Reinserts the three movable sections, in the saved order, right
// before #tree-status (their fixed lower boundary) — Pins and #tree
// above are never touched.
function applySidebarSectionOrder() {
  const anchor = $("tree-status");
  if (!anchor) return;
  for (const key of getSidebarSectionOrder()) {
    const el = $(SIDEBAR_SECTIONS.includes(key) ? `${key}-section` : "");
    if (el) anchor.parentNode.insertBefore(el, anchor);
  }
}

function persistSidebarSectionOrder() {
  const order = qa("#sidebar [data-sidebar-section]").map((el) => el.dataset.sidebarSection);
  setSidebarSectionOrder(order);
}

for (const [key, handleId] of Object.entries(SIDEBAR_DRAG_HANDLE)) {
  const handle = $(handleId);
  if (!handle) continue;
  handle.addEventListener("dragstart", (e) => {
    if (getSetting("sidebarSectionsLocked") !== "off") { e.preventDefault(); return; }
    sidebarDragKey = key;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", key);
    $(`${key}-section`)?.classList.add("sidebar-section-dragging");
  });
  handle.addEventListener("dragend", () => {
    $(`${key}-section`)?.classList.remove("sidebar-section-dragging");
    if (sidebarDragKey) persistSidebarSectionOrder();
    sidebarDragKey = null;
  });
}

for (const section of qa("#sidebar .sidebar-section")) {
  section.addEventListener("dragover", (e) => {
    if (!sidebarDragKey) return;
    e.preventDefault();
    const dragged = $(`${sidebarDragKey}-section`);
    if (!dragged || dragged === section) return;
    const rect = section.getBoundingClientRect();
    const before = e.clientY < rect.top + rect.height / 2;
    section.parentNode.insertBefore(dragged, before ? section : section.nextSibling);
  });
  section.addEventListener("drop", (e) => {
    if (!sidebarDragKey) return;
    e.preventDefault();
  });
}

// --- sidebar multi-select (Ctrl/Cmd-click, Shift-click for a range) ---

function notePathsInOrder() {
  const out = [];
  const walk = (node) => {
    for (const child of node.children || []) {
      if (child.isDir) walk(child);
      else out.push(child.path);
    }
  };
  if (treeData) walk(treeData);
  return out;
}

function updateMultiBar() {
  const bar = $("multi-bar");
  if (!bar) return;
  const n = multiSelected.size;
  bar.hidden = n === 0;
  // Icons, not words (#84 follow-up): the bar must always fit the
  // sidebar's fixed width, which "N selected" / "Move…" / "Download" /
  // "Delete" as text could not guarantee once N grew past one digit.
  const count = $("multi-count");
  count.textContent = String(n);
  count.setAttribute("aria-label", `${n} selected`);
  const names = [...multiSelected];
  bar.title = names.slice(0, 10).join("\n") + (names.length > 10 ? "\n…" : "");
}

function toggleMultiNote(path) {
  if (multiSelected.has(path)) multiSelected.delete(path);
  else multiSelected.add(path);
  multiAnchor = path;
  drawTree();
}

function selectMultiRange(from, to) {
  const order = notePathsInOrder();
  const a = order.indexOf(from);
  const b = order.indexOf(to);
  if (a < 0 || b < 0) return;
  const [lo, hi] = a <= b ? [a, b] : [b, a];
  for (const p of order.slice(lo, hi + 1)) multiSelected.add(p);
  drawTree();
}

function clearMultiNotes() {
  if (multiSelected.size === 0) return;
  multiSelected.clear();
  multiAnchor = null;
  drawTree();
}

// Plan a bulk move for every selected note before anything is written:
// resolves each destination, rejects same-name collisions and occupied
// targets up front (a partial move is worse than no move), and orders the
// moves so a note that must vacate a name goes before the one taking it.
function multiMovePlan(paths, dest, newFolder) {
  let dir = dest;
  if (String(newFolder ?? "").trim()) {
    const sub = resolveChild(dest, newFolder);
    if (!sub.ok) return { error: sub.error };
    dir = sub.path;
  }
  const live = new Set(notePathsInOrder());
  const moves = [];
  const targets = new Map(); // target path -> source path
  for (const from of paths) {
    if (parentDir(from) === dir) continue; // already there
    const to = cleanRelPath(joinPath(dir, baseName(from)));
    if (!to.ok) return { error: to.error };
    if (to.path === from) continue;
    const clash = targets.get(to.path);
    if (clash) {
      return { error: `Two selected notes are both named \u201c${baseName(from)}\u201d; rename one first.` };
    }
    targets.set(to.path, from);
    moves.push({ from, to: to.path });
  }
  if (!moves.length) return { error: "Every selected note is already in that folder." };
  const sources = new Set(moves.map((m) => m.from));
  for (const m of moves) {
    if (live.has(m.to) && !sources.has(m.to)) {
      return { error: `${m.to} already exists in the destination.` };
    }
  }
  // Execute in an order where each target is free by the time it is used;
  // a cycle (notes swapping names) cannot be done without a temp name.
  const occupied = new Set(live);
  const remaining = moves.slice();
  const order = [];
  while (remaining.length) {
    const i = remaining.findIndex((m) => !occupied.has(m.to));
    if (i < 0) {
      return { error: "Those moves would overwrite each other; move one note first." };
    }
    const m = remaining.splice(i, 1)[0];
    occupied.delete(m.from);
    occupied.add(m.to);
    order.push(m);
  }
  return { dir, moves: order };
}

async function moveMultiNotes() {
  const paths = [...multiSelected];
  if (paths.length === 0) return;
  if (paths.some((p) => editorBlocks(p, false))) return;
  const choices = folderChoices(treeData).map((c) => ({
    value: c.value,
    label: `${"\u2003".repeat(c.depth)}${c.label}`,
  }));
  const r = await formDialog({
    title: `Move ${paths.length} note${paths.length === 1 ? "" : "s"}`,
    message: `Where should ${paths.length === 1 ? `"${paths[0]}"` : `these ${paths.length} notes`} go?`,
    fields: [
      { name: "dest", label: "Destination folder", type: "select", options: choices, value: "" },
      { name: "newFolder", label: "\u2026or a new folder there", placeholder: "archive", hint: "Leave empty to use the folder above." },
    ],
    okLabel: "Move",
    wide: false,
    preview: (v) => {
      const p = multiMovePlan(paths, v.dest, v.newFolder);
      if (p.error) return p.error;
      const names = p.moves.slice(0, 3).map((m) => baseName(m.to)).join(", ");
      const more = p.moves.length > 3 ? ", \u2026" : "";
      return `${p.moves.length} note${p.moves.length === 1 ? "" : "s"} \u2192 ${p.dir || "notebook root"} (${names}${more})`;
    },
    validate: (v) => multiMovePlan(paths, v.dest, v.newFolder).error || null,
  });
  if (!r) return;
  const plan = multiMovePlan(paths, r.dest, r.newFolder);
  if (plan.error) { toast(plan.error, true); return; }
  await guarded(async () => {
    if (String(r.newFolder ?? "").trim()) {
      try { await notesApi.createFolder(slug, plan.dir); } catch (e) { if (e.status !== 409) throw e; }
    }
    let done = 0;
    const failed = [];
    for (const m of plan.moves) {
      try {
        await notesApi.moveNote(slug, m.from, m.to);
        followMove(m.from, m.to, false);
        done += 1;
      } catch (e) {
        failed.push(`${baseName(m.from)}: ${e.message}`);
      }
    }
    clearMultiNotes();
    ensureExpanded(plan.dir);
    await refreshTree();
    if (failed.length) {
      toast(`Moved ${done} of ${plan.moves.length} notes. Failed \u2014 ${failed.join("; ")}`, true);
    } else if (done) {
      toast(`Moved ${done} note${done === 1 ? "" : "s"}.`);
    }
  });
}

async function deleteMultiNotes() {
  const paths = [...multiSelected];
  if (paths.length === 0) return;
  if (paths.some((p) => editorBlocks(p, false))) return;
  const ok = await confirmDialog({
    title: paths.length === 1 ? "Delete note" : `Delete ${paths.length} notes`,
    message: `Move ${paths.length === 1 ? "\u201c" + paths[0] + "\u201d" : paths.length + " notes"} to the trash?`,
    okLabel: "Delete",
    danger: true,
  });
  if (!ok) return;
  await guarded(async () => {
    let done = 0;
    for (const path of paths) {
      try {
        await notesApi.deleteNote(slug, path);
        done += 1;
        clearViewIfGone(path, false);
      } catch (e) {
        toast(`Could not delete ${path}: ${e.message}`, true);
      }
    }
    clearMultiNotes();
    await refreshTree();
    refreshTrashSection();
    if (done) toast(`Moved ${done} note${done === 1 ? "" : "s"} to the trash.`);
  });
}

// Downloads a sidebar selection (notes and/or whole folders — the server
// expands a folder path to every note beneath it) as a .zip. Shared by
// the multi-bar's Download button, its attachments submenu, and the
// per-node context menu's Download entry, so there is exactly one place
// that decides the filename and success toast.
async function actionDownloadSelection(paths, attachments) {
  if (!slug || paths.length === 0) return;
  await guarded(async () => {
    const blob = await notesApi.exportSelection(slug, paths, { attachments });
    downloadBlob(blob, selectionFileName(slug, paths));
    toast(`Downloaded ${paths.length} item${paths.length === 1 ? "" : "s"}${attachments ? " with attachments" : ""}.`);
  });
}

/** The attachments-or-not choice, popped at (x, y) — same two options from the sidebar icon and every context menu entry. */
function actionDownloadSelectionMenu(paths, x, y) {
  showMenu(x, y, [
    { label: "Download", onSelect: () => actionDownloadSelection(paths, false) },
    { label: "Download with attachments", onSelect: () => actionDownloadSelection(paths, true) },
  ]);
}

/** Return a shallow-copied root whose top-level children have the daily journal folder removed. */
function treeWithoutDailyFolder(root) {
  const dailyFolder = getSetting('dailyNotesFolder').trim() || 'daily';
  return {
    ...root,
    children: (root.children || []).filter((c) => !(c.isDir && c.path === dailyFolder)),
  };
}

// Tracks whether the last drawTree() call found the notebook
// locked-and-hidden, so the transition back to unlocked can be told
// apart from "already unlocked" — only the transition needs the daily
// notes/tags sections re-fetched; every other drawTree() call (folder
// toggle, multi-select, decorations, …) would otherwise redo that fetch
// for nothing.
let wasLockHidden = false;

function drawTree() {
  if (!treeData) return;
  // When the notebook is locked and not yet unlocked in this session,
  // hide the whole tree and show the lock placeholder instead.
  const treeLocked = $("tree-locked");
  const treeEl = $("tree");
  if (notebookLock.locked && !notebookLock.unlocked) {
    wasLockHidden = true;
    if (treeLocked) treeLocked.hidden = false;
    if (treeEl) treeEl.hidden = true;
    $("tree-tools")?.setAttribute("hidden", "");
    $("bookmarks-section")?.setAttribute("hidden", "");
    $("daily-notes-section")?.setAttribute("hidden", "");
    $("tags-section")?.setAttribute("hidden", "");
    $("collections-section")?.setAttribute("hidden", "");
    $("trash-section")?.setAttribute("hidden", "");
    return;
  }
  if (treeLocked) treeLocked.hidden = true;
  if (treeEl) treeEl.hidden = false;
  $("tree-tools")?.removeAttribute("hidden");
  if (wasLockHidden) {
    // Just unlocked: the sections above were force-hidden and need
    // their content fetched again, not just un-hidden.
    wasLockHidden = false;
    refreshDailyNotes();
    scheduleTags();
    refreshCollections();
    refreshTrashSection();
  }
  drawBookmarks();
  const displayData = withoutHiddenFolders(
    treeWithoutDailyFolder(treeData), parseHiddenFolders(getSetting('hiddenFolders')),
    [current, splitOpen ? splitPath : null]);
  const totals = renderTree($("tree"), displayData, {
    current,
    splitPath: splitOpen ? splitPath : null,
    multi: multiSelected,
    selected: selectedFolder,
    collapsed,
    decorations,
    cacheTimestamps: noteCacheTimestamps,
    onOpen: (path, el, ev) => {
      if (ev && (ev.metaKey || ev.ctrlKey)) {
        ev.preventDefault();
        toggleMultiNote(path);
        return;
      }
      if (ev && ev.shiftKey && multiAnchor) {
        ev.preventDefault();
        selectMultiRange(multiAnchor, path);
        return;
      }
      // Once multi-select is active (long-press, or ctrl/shift-click),
      // a plain click/tap adds/removes notes from the selection for a
      // subsequent bulk action — it must not silently exit multi-select
      // by opening the note instead. Only "Clear" (clearMultiNotes)
      // leaves multi-select mode (#84 follow-up).
      if (multiSelected.size > 0) {
        if (ev) ev.preventDefault();
        toggleMultiNote(path);
        return;
      }
      selectedFolder = null;
      clearMultiNotes();
      openNote(path, el);
    },
    onToggle: (path, isCollapsed) => {
      selectedFolder = path;
      collapsed = setCollapsed(slug, path, isCollapsed);
      drawTree();
    },
    onMenu: showNodeMenu,
    onRootMenu: showRootMenu,
    onDropNote: async (notePath, folderPath) => {
      await guarded(async () => {
        const r = cleanRelPath(joinPath(folderPath, baseName(notePath)));
        if (!r.ok) return;
        const dest = r.path;
        if (dest === notePath) return;
        await notesApi.moveNote(slug, notePath, dest);
        followMove(notePath, dest, false);
        ensureExpanded(folderPath);
        await refreshTree();
        toast(`Moved to ${folderPath || "/"}`);
      });
    },
    // Same drag/long-press gesture as a note (#112): dropping a folder
    // onto another folder (or the root zone) moves it and everything
    // under it — moveFolder is one atomic server-side rename of the
    // whole directory (vault.RenameDir), so every child note and
    // subfolder comes along without this UI doing anything extra.
    onDropFolder: async (folderPath, destPath) => {
      await guarded(async () => {
        const t = moveTarget(folderPath, true, destPath);
        if (!t.ok) return; // self/descendant or already there — silently ignored, same as onDropNote's no-op cases
        await notesApi.moveFolder(slug, folderPath, t.path);
        moveFolderPrefs(slug, folderPath, t.path);
        collapsed = getCollapsed(slug);
        decorations = await notesApi.getFolderPrefs(slug);
        if (selectedFolder && isWithin(selectedFolder, folderPath)) selectedFolder = t.path + selectedFolder.slice(folderPath.length);
        followMove(folderPath, t.path, true);
        ensureExpanded(t.path);
        await refreshTree();
        toast(`Moved to ${t.path || "/"}`);
      });
    },
    onLongPress: (path) => toggleMultiNote(path),
  });
  $("tree-status").textContent = formatTreeStatus(totals);
  updateMultiBar();
}

async function refreshTree() {
  if (!slug) return;
  try {
    treeData = await notesApi.getTree(slug);
  } catch (e) {
    if (!isEncryptionLocked(e)) throw e;
    // A locked encrypted notebook lists nothing, not even names: show an
    // empty tree and ask for the password. Unlocking refreshes everything.
    treeData = { name: "", path: "", isDir: true, children: [] };
    drawTree();
    promptEncryptionUnlock();
    return;
  }
  const live = new Set(notePathsInOrder());
  for (const p of multiSelected) if (!live.has(p)) multiSelected.delete(p);
  if (multiAnchor && !live.has(multiAnchor)) multiAnchor = null;
  drawTree();
  scheduleTags();
  refreshDailyNotes();
  refreshNoteCacheStatus();
}

/** Full UI refresh: re-fetch the tree and update every sidebar section. */
// Start/stop the UI plugins, then bring the top bar in line: their buttons
// are mounted by the plugins, so the saved layout, the Settings > Top bar
// list all depend on what is running (#168).
async function syncPlugins(s) {
  await syncUiPlugins(s, pluginRegistry.list());
  applyTopbarLayout(getTopbarLayout());
  const tb = $("topbar-settings");
  if (tb) renderTopbarSettings(tb, { isAvailable: topbarItemAvailable });
}

function topbarItemAvailable(item) {
  const owner = pluginRegistry.pluginForTopbarItem(item.id);
  return !owner || Boolean(slug && getUiPluginEnabled(slug, owner.id));
}

$("morebtn")?.addEventListener("click", (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  showMenu(r.left, r.bottom + 4, collapsedMenuItems());
});

async function globalRefresh() {
  if (!slug) return;
  await refreshTree();
  refreshTrashSection();
  refreshNotebookLock();
  refreshEncryption();
  refreshPluginPanels(slug);
  syncPlugins(slug);
}

function findNode(root, path) {
  if (!root) return null;
  for (const c of root.children || []) {
    if (c.path === path) return c;
    const hit = c.isDir ? findNode(c, path) : null;
    if (hit) return hit;
  }
  return null;
}

// Calendar date of a file's last change, for a note missing `created`.
function fileDate(path) {
  const node = findNode(treeData, path);
  return node && node.modTime ? localDateTime(new Date(node.modTime * 1000)) : "";
}

// --- reader ---

function emptyState({ icon, title, body, action, actions }) {
  const card = document.createElement("div");
  card.className = "empty-state";
  const ic = document.createElement("div");
  ic.className = "empty-icon";
  ic.textContent = icon;
  const h = document.createElement("h2");
  h.textContent = title;
  const p = document.createElement("p");
  p.textContent = body;
  card.append(ic, h, p);
  const btns = actions || (action ? [action] : []);
  if (btns.length) {
    const row = document.createElement("div");
    row.className = "actions";
    for (const b of btns) row.append(b);
    card.append(row);
  }
  return card;
}

function actionButton(label, onClick) {
  const b = document.createElement("button");
  b.className = "btn primary";
  b.textContent = label;
  b.onclick = onClick;
  return b;
}

function showNoNotebooks() {
  $("note").replaceChildren(emptyState({
    icon: "📓",
    title: "Welcome to noteroot",
    body: "Create your first notebook, or import an existing one, to get started.",
    actions: [
      actionButton("Create notebook\u2026", () => actionNewNotebook()),
      actionButton("Import notebook\u2026", () => actionImportNotebook()),
    ],
  }));
  setView("empty");
}

function showNoSelection() {
  const locked = notebookLock.locked && !notebookLock.unlocked;
  $("note").replaceChildren(emptyState({
    icon: "🗒",
    title: "Nothing open",
    body: locked ? "Pick a note from the list." : "Pick a note from the list, or start a new one.",
    action: locked ? null : actionButton("New note", () => actionNewScratch()),
  }));
  setView("empty");
}

/**
 * Open the notebook's homepage when one is configured and still exists;
 * otherwise the empty state. Called after the tree loads (boot, notebook
 * switch) and when a note closes, so the homepage works as a dashboard:
 * its wikilinks navigate through the normal note-open path.
 */
// The configured homepage may lack ".md", differ in case or carry stray
// slashes; map it onto a real note path in the tree, or "" if none.
function resolveHomepage(configured) {
  const want = String(configured || "").trim().replace(/^\/+/, "");
  if (!want || !treeData) return "";
  for (const cand of [want, `${want}.md`]) {
    const n = findNode(treeData, cand);
    if (n && !n.isDir) return n.path;
  }
  const lower = want.toLowerCase().replace(/\.md$/, "");
  let hit = "";
  (function walk(n) {
    for (const c of n.children || []) {
      if (hit) return;
      if (c.isDir) walk(c);
      else if (c.path.toLowerCase().replace(/\.md$/, "") === lower) hit = c.path;
    }
  })(treeData);
  return hit;
}

async function openHomepage() {
  if (!slug) return;
  const configured = getHomepage(slug);
  const home = resolveHomepage(configured);
  if (configured && !home) toast(`Startpage note not found: ${configured}`, true);
  if (home) {
    // Pass the tree node so the homepage is highlighted like a click.
    // Attribute-selector quoting is enough: vault paths never contain
    // double quotes (and jsdom lacks CSS.escape).
    const el = document.querySelector(`#tree .node[data-path="${home}"]`);
    await openNote(home, el ?? undefined);
    return;
  }
  showNoSelection();
}

/**
 * The one place that decides what the content pane shows and which
 * buttons go with it. Every transition — opening a note, opening or
 * closing the editor, a note disappearing under us, search results —
 * goes through here, so Edit/Save/Done can never disagree with what is
 * actually on screen.
 *
 *   "empty"   nothing open: the pane explains itself, no note actions
 *   "read"    a rendered note: Edit and the ⋯ menu
 *   "edit"    the editor: Save/Done in its own toolbar, no Edit button
 *   "results" search hits: no note is open
 *   "trash"   the trash, or a trashed note: actions live in the pane
 *
 * @param {"empty"|"read"|"edit"|"results"|"trash"} next
 */
function setView(next) {
  view = next;
  const editingView = next === "edit";
  $("note").hidden = editingView;
  $("editor").hidden = !editingView;
  $("content").classList.toggle("editing", editingView);
  // Edit belongs to reading only: while the editor is open, Done is the
  // way out, and nothing else on screen is an editable note.
  // On a phone, Copy / History / Edit fold into the one dropdown (#83).
  const inline = next === "read" && !isPhone();
  $("editbtn").hidden = !inline;
  $("historybtn").hidden = !inline;
  $("copybtn").hidden = !inline;
  $("noteactionsbtn").hidden = !(next === "read" && isPhone());
  $("notereloadbtn").hidden = next !== "read";
  $("note-bar").hidden = next !== "read";
  if (next === "read") $("note-path").textContent = current || "";
  $("notemenu").hidden = next !== "read" && next !== "edit";
  // The panel describes the open note; anything else leaves it empty.
  if (next !== "read") clearReadPane();
  // A trashed note is on screen only in the "trash" view.
  if (next !== "trash" && trashedOpen) { trashedOpen = null; syncTrashActive(); }
}

async function openNote(path, btn) {
  if (!slug) return;
  // Picking the note you are editing keeps you in the editor.
  if (editing && editing.path === path) return;
  if (editing?.scratch && !(await flushEditor(true))) return; // Save cancelled: stay
  // Going anywhere else ends the editing session: save, then close it.
  // A session left running behind the reader still counted as "open
  // for editing": Edit did nothing, and Rename/Delete refused.
  if (editing) {
    const left = editing.path;
    if (!(await flushEditor())) toast(`Could not save “${left}”; your changes are kept as a draft in this browser.`, true);
    closeEditorNow();
  }
  current = path;
  drawBookmarks();
  const seq = ++openSeq;
  if (btn !== undefined) {
    document.querySelectorAll(".node.active").forEach((n) => n.classList.remove("active"));
    btn?.classList.add("active");
  }
  setStatus("Read", { text: null });
  revealPath(path);
  try {
    // An edit made offline and not yet synced is the newest text there is:
    // show it, not the server's or the cached copy (#151).
    // The server reads start at once; a local draft, when there is one, wins.
    const fetched = Promise.all([notesApi.getNote(slug, path), notesApi.getSource(slug, path, undefined, { preferLocal: false })]);
    fetched.catch(() => {}); // handled below, or deliberately ignored when a draft wins
    const draft = notesApi.mayHaveLocalDraft(slug, path) ? await notesApi.getLocalDraft(slug, path) : null;
    if (seq !== openSeq) return;
    if (draft) {
      showLocalDraft(path, draft);
      return;
    }
    const [n, src] = await fetched;
    if (seq !== openSeq) return;
    // Keep what was read as a clean local copy so it can be edited offline.
    rememberFetched(slug, path, src.text, src.sha).catch((e) => console.warn("[offline] could not keep a local copy", e?.name));
    lastNote = { path, sha: src.sha, id: n.id || "", title: n.title || path, ready: Promise.resolve() };
    document.title = (n.title || path) + " — noteroot";
    renderRead(n);
    setView("read");
    if (isPhone()) setDrawer(false);
    setStatus("Read", { text: src.text });
    lastNote.ready = ensureFrontmatter(path, n, src, seq);
    // Reading the note just (re-)cached it for offline use (sw.js);
    // refresh the tree's cache-status dots to reflect that (#119).
    refreshNoteCacheStatus();
    applyOfflineUI();
  } catch (e) {
    if (seq !== openSeq) return;
    lastNote = null;
    document.title = "noteroot";
    if (isEncryptionLocked(e)) {
      promptEncryptionUnlock().then((ok) => { if (ok) openNote(path, null); });
      $("note").replaceChildren(emptyState({
        icon: "🔐",
        title: "This notebook is encrypted",
        body: "Enter its password in Settings → Encryption to open it.",
      }));
      setView("empty");
      return;
    }
    if (e.status === 423) {
      showLockedState(path);
      return;
    }
    $("note").replaceChildren(offlineAware(path) || emptyState({
      icon: "⚠️",
      title: "Could not open this note",
      body: e.message,
    }));
    setView("empty");
  }
}

/**
 * The read view of a note with an unsynced local edit (#151). There is no
 * client-side markdown renderer (the server renders), so the text is shown
 * as source in a labelled preformatted view; the formatted view returns
 * once the edit has synced.
 */
function showLocalDraft(path, draft) {
  const fm = readFrontmatter(draft.content);
  const n = {
    path,
    id: fm.id || "",
    title: fm.title || baseName(path),
    html: `<pre class="local-source">${esc(draft.content)}</pre>`,
    unsynced: true,
  };
  lastNote = { path, sha: draft.baseSha, id: n.id, title: n.title, ready: Promise.resolve() };
  document.title = n.title + " — noteroot";
  renderRead(n);
  setView("read");
  if (isPhone()) setDrawer(false);
  setStatus("Read", { text: draft.content });
  applyOfflineUI();
}

/**
 * When a read fails while offline, say so plainly instead of showing
 * whatever generic network-error text the browser gave the failed
 * fetch() — this note simply was never opened while online, so it was
 * never saved for offline reading (#118). Returns null when online, so
 * callers can fall back to their normal error state.
 */
function offlineAware(path) {
  if (isOnline()) return null;
  return emptyState({
    icon: "📡",
    title: "You're offline",
    body: `“${path}” hasn't been opened before in this browser, so it isn't saved for offline reading.`,
  });
}

// The pane shown when a note is behind an unopened lock: an explicit
// unlock button rather than an error, plus the honest caveat.
function showLockedState(path) {
  // Determine kind from the tree if possible so the unlock dialog says the
  // right thing for a locked folder or notebook-covered path.
  let kind = "note";
  const node = findNode(treeData, path);
  if (node) {
    kind = node.isDir ? "folder" : "note";
  } else if (path === "") {
    kind = "notebook";
  }
  $("note").replaceChildren(emptyState({
    icon: "🔒",
    title: kind === "notebook" ? "This notebook is locked" : kind === "folder" ? "This folder is locked" : "This note is locked",
    body: "Enter the password to read it in this browser. (A content lock hides the note in the app; it does not encrypt the file.)",
    action: (() => {
      const b = actionButton("Unlock…", async () => {
        if (await promptUnlock(path, kind)) await openNote(path, null);
      });
      return b;
    })(),
  }));
  setView("empty");
}


function applyExternalLinkTargets(container) {
  const openNew = getSetting("linkTarget") !== "same-tab";
  for (const a of container.querySelectorAll("a[href]")) {
    if (a.classList.contains("wikilink")) continue;
    const href = a.getAttribute("href") || "";
    if (!/^https?:\/\//i.test(href)) continue;
    if (openNew) {
      a.target = "_blank";
      a.rel = "noopener noreferrer";
    } else {
      a.removeAttribute("target");
      a.removeAttribute("rel");
    }
  }
}

// Tag chips shown above a note in read mode; a click lists the notes that
// share the tag (same modal as the sidebar).
function tagChips(tags) {
  const list = (tags || []).map((t) => String(t).replace(/^#/, "")).filter(Boolean);
  if (!list.length) return null;
  const box = document.createElement("div");
  box.className = "note-tags";
  box.setAttribute("aria-label", "Tags");
  for (const t of list) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "tag-chip";
    b.textContent = `#${t}`;
    b.addEventListener("click", async () => {
      try {
        const { tags = {} } = await notesApi.listTags(slug);
        showTagNotes(t, tags[t] || []);
      } catch (e) {
        toast(e.message, true);
      }
    });
    box.append(b);
  }
  return box;
}

function renderRead(n) {
  const parts = [];
  if (n.unsynced) parts.push(`<div class="warn" id="unsynced-banner" role="status">Showing your unsynced edit. It is saved on this device and will sync when you are back online; the formatted view returns after that.</div>`);
  if (n.frontmatterError) parts.push(`<div class="warn">frontmatter: ${esc(n.frontmatterError)}</div>`);
  if (n.renderError) parts.push(`<div class="warn">render: ${esc(n.renderError)}</div>`);
  parts.push(rewriteImageThumbs(n.html || "", slug, { maxWidth: 800, maxHeight: 600 }));
  $("note").innerHTML = parts.join("");
  applyExternalLinkTargets($("note"));
  renderMermaid($("note"));
  renderCodeHighlighting($("note"));
  wrapTables($("note"));
  attachImgLightbox($("note"));
  attachBrokenImageRecovery($("note"), n.path || current);
  setupHeadingFolds($("note"));
  activateTaskCheckboxes($("note"), n);
  // The note body stays the note: contents, tags and links live in the
  // panel beside it.
  renderReadPane(n);
  $("note").scrollTop = 0;
  document.dispatchEvent(new CustomEvent("noteread", { detail: { note: n } }));
}

/**
 * Make goldmark's disabled task checkboxes interactive: toggling one
 * fetches the raw markdown, flips the nth `[ ]`/`[x]` occurrence that
 * matches this checkbox's position, and saves back.
 */
function activateTaskCheckboxes(container, n) {
  const boxes = container.querySelectorAll('input[type="checkbox"]');
  if (!boxes.length) return;
  boxes.forEach((cb, idx) => {
    cb.removeAttribute("disabled");
    cb.addEventListener("change", async () => {
      const checked = cb.checked;
      try {
        const { text, sha } = await notesApi.getSource(slug, n.path);
        const updated = toggleNthCheckbox(text, idx, checked);
        if (updated === text) return;
        const saved = await notesApi.saveNote(slug, n.path, updated, { baseSha: sha });
        if (saved.queued) toast(SAVED_OFFLINE_TEXT + ".");
        // Refresh the read pane silently (don't re-render scrolling position)
        const fresh = await notesApi.getNote(slug, n.path);
        if (fresh) {
          Object.assign(n, fresh);
          const newBoxes = container.querySelectorAll('input[type="checkbox"]');
          if (newBoxes[idx]) {
            // Swap the inner HTML rather than re-calling renderRead to
            // avoid losing scroll position; the state is already correct.
            newBoxes[idx].checked = checked;
          }
        }
      } catch (e) {
        console.error(`[checkbox] save failed for "${n.path}"`, e);
        cb.checked = !checked; // revert on error
        toast("Could not save checkbox change.", true);
      }
    });
  });
}

/**
 * Toggle the `idx`-th markdown task-list checkbox pattern in `src`.
 * Handles `- [ ]`, `* [ ]`, `1. [ ]` and their checked variants.
 */
function toggleNthCheckbox(src, idx, checked) {
  const pattern = /^([ \t]*(?:[-*]|\d+\.)\s+)\[([ xX])\]/gm;
  let count = 0;
  return src.replace(pattern, (match, prefix, mark) => {
    if (count++ === idx) return `${prefix}[${checked ? "x" : " "}]`;
    return match;
  });
}

// --- read-mode side panel: contents, tags, links -----------------------
//
// A hideable panel beside the main pane holding the table of contents,
// the note's tags and its outgoing/backlink lists, so the reading
// column itself carries nothing but the note. Toggled from the top bar
// and from Settings, and parked on either side. Phones have no room to
// spare: the panel starts closed there and only opens on request.

let phonePaneOpen = false;

function readPaneWanted() {
  if (isPhone()) return phonePaneOpen;
  return getSetting("readPane") === "on";
}

function applyReadPane() {
  const on = readPaneWanted();
  const left = getSetting("readPaneSide") === "left";
  const content = $("content");
  if (!content) return;
  content.classList.toggle("pane-on", on);
  content.classList.toggle("pane-left", on && left);
  $("readpanebtn")?.setAttribute("aria-pressed", String(on));
  if ($("readpane")) $("readpane").hidden = !on;
}

function clearReadPane() {
  const pane = $("readpane");
  if (!pane) return;
  for (const sec of pane.querySelectorAll(".rp-sec")) sec.hidden = true;
  for (const list of pane.querySelectorAll(".rp-toc, .rp-tags, .rp-list, .rp-frontmatter")) list.replaceChildren();
  const link = pane.querySelector(".rp-source-link");
  if (link) { link.textContent = ""; link.removeAttribute("href"); }
  const empty = pane.querySelector(".rp-empty");
  if (empty) empty.hidden = false;
}

/** Fill the panel for the note on screen; null clears it. */
function renderReadPane(n) {
  const pane = $("readpane");
  if (!pane) return;
  if (!n) {
    clearReadPane();
    return;
  }
  const art = $("note");

  // Source — the note's url: frontmatter field, if any, as a direct link.
  const sourceSec = pane.querySelector("#rp-source");
  const sourceLink = sourceSec.querySelector(".rp-source-link");
  sourceLink.href = n.url || "";
  sourceLink.textContent = n.url || "";
  sourceSec.hidden = !n.url;

  // Contents — every heading in the rendered note, indented by level.
  const tocSec = pane.querySelector("#rp-toc");
  const nav = tocSec.querySelector(".rp-toc");
  nav.replaceChildren();
  const heads = [...art.querySelectorAll("h1, h2, h3, h4, h5, h6")];
  for (const h of heads) {
    const level = Number(h.tagName[1]) || 1;
    const a = document.createElement("a");
    a.href = "#";
    a.textContent = headingText(h) || "(untitled)";
    a.style.paddingLeft = `${Math.min(level, 5) * 10}px`;
    a.addEventListener("click", (e) => {
      e.preventDefault();
      art.scrollTop += h.getBoundingClientRect().top - art.getBoundingClientRect().top - 8;
    });
    nav.append(a);
  }
  tocSec.hidden = heads.length === 0;

  // Tags — the same chips the note used to carry above its text.
  const tagsSec = pane.querySelector("#rp-tags");
  const tagBox = tagsSec.querySelector(".rp-tags");
  tagBox.replaceChildren();
  const chips = tagChips(n.tags);
  if (chips) tagBox.append(chips);
  tagsSec.hidden = !chips;

  // Outgoing links and backlinks.
  const outSec = pane.querySelector("#rp-out");
  const outUl = outSec.querySelector(".rp-list");
  outUl.replaceChildren(...(n.outgoing || []).map(outgoingItem));
  outSec.hidden = !(n.outgoing && n.outgoing.length);

  const backSec = pane.querySelector("#rp-back");
  const backUl = backSec.querySelector(".rp-list");
  backUl.replaceChildren(...(n.backlinks || []).map(backlinkItem));
  backSec.hidden = !(n.backlinks && n.backlinks.length);

  // Frontmatter — every field besides id/title/tags, which have their
  // own panel sections already.
  const fmSec = pane.querySelector("#rp-frontmatter");
  const fmDl = fmSec.querySelector(".rp-frontmatter");
  fmDl.replaceChildren();
  const fmEntries = Object.entries(n.frontmatter || {}).sort(([a], [b]) => a.localeCompare(b));
  for (const [key, value] of fmEntries) {
    const dt = document.createElement("dt");
    dt.textContent = key;
    const dd = document.createElement("dd");
    dd.textContent = formatFrontmatterValue(value);
    fmDl.append(dt, dd);
  }
  fmSec.hidden = fmEntries.length === 0;

  const empty = pane.querySelector(".rp-empty");
  if (empty) empty.hidden = ![sourceSec, tocSec, tagsSec, outSec, backSec, fmSec].every((s) => s.hidden);
}

/** Render an arbitrary YAML frontmatter value as a short display string. */
function formatFrontmatterValue(v) {
  if (v == null) return "";
  if (Array.isArray(v)) return v.map(formatFrontmatterValue).join(", ");
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/**
 * Give the note a complete header (id, title, created, updated) and a
 * top-level heading on open. Textual like the server's WithID: only
 * missing keys (or a missing H1) are added, guarded by the sha just
 * read, and skipped whenever a local draft exists (a draft always
 * wins). Failures are quiet: the next open retries.
 */
async function ensureFrontmatter(path, rendered, src, seq) {
  if (readPad(path)) return;
  if (!isOnline()) return; // a background header fix is never queued for later
  const fm = readFrontmatter(src.text);
  const sp = splitFrontmatter(src.text);
  const body = sp.ok ? sp.body : src.text;
  const h1Title = fm.title || deriveTitle(body, path);
  const bodyWithH1 = ensureH1(body, h1Title);
  const h1Added = bodyWithH1 !== body;
  if (isValidId(fm.id) && fm.title && fm.created && fm.updated && !h1Added) return;
  const created = fm.created || fileDate(path) || localDateTime();
  const norm = normalizeNote(src.text, {
    path,
    id: rendered.id,
    created,
    updated: fm.updated || created,
  });
  if (!norm.changed && !h1Added) return;
  let content = norm.content;
  if (h1Added) {
    // normalizeNote never touches the body, so re-splitting its output
    // lands on the same body we already computed bodyWithH1 from.
    const sp2 = splitFrontmatter(content);
    content = sp2.ok ? `${sp2.head}${sp2.block}${sp2.close}${bodyWithH1}` : bodyWithH1;
  }
  try {
    // A header fix nobody asked for is never queued for later (#151).
    const res = await notesApi.saveNote(slug, path, content, { baseSha: src.sha, queueOffline: false });
    // The clean local copy kept on open holds the old text and sha; an offline
    // edit started from it would replay against a sha the server no longer has.
    if (res?.sha) rememberFetched(slug, path, content, res.sha).catch((e) => console.warn("[offline] could not refresh the local copy", e?.name));
    if (seq !== openSeq || !lastNote || lastNote.path !== path) return;
    lastNote.sha = res.sha || src.sha;
    lastNote.id = res.id || norm.id;
    const meta = readFrontmatter(content);
    lastNote.title = meta.title || lastNote.title;
    document.title = lastNote.title + " — noteroot";
    if (!editing && current === path) {
      const fresh = await notesApi.getNote(slug, path);
      if (seq !== openSeq || current !== path || editing) return;
      renderRead(fresh);
      setStatus("Read", { text: content });
    }
  } catch (e) {
    // Read-only, offline or a concurrent edit: keep reading, retry
    // next time this note opens — still worth a trace, since a note
    // whose frontmatter never normalizes is otherwise a silent mystery.
    console.warn(`[frontmatter] normalizing write-back failed for "${path}"`, e);
  }
}

// --- split (vertical) panes ---
//
// Two panes side by side: the main pane keeps the note/editor it always
// had, the second pane shows another note. The second pane can be edited
// too, in plain text, with its own save session — so two files can be
// open at the same time without losing either one.

let splitOpen = false;   // the second pane is on screen
let splitPath = null;    // note shown in the second pane
let splitSession = null; // {path, baseSha, lastSaved, dirty, saveTimer, noteId, created, updated}
let multiSelected = new Set(); // sidebar notes picked for a bulk action
let multiAnchor = null; // last clicked note, for Shift ranges
let splitSeq = 0;

function setSplitSaveState(text, state) {
  const el = $("split-savestate");
  if (!el) return;
  el.textContent = text;
  if (state) el.dataset.state = state;
  else delete el.dataset.state;
}

/** Show or hide the second pane. Hiding it saves what it holds. */
async function setSplitOpen(on) {
  if (on === splitOpen) return;
  splitOpen = on;
  $("content").classList.toggle("split", on);
  $("split-pane").hidden = !on;
  $("splitbtn").setAttribute("aria-pressed", on ? "true" : "false");
  if (on) {
    if (!splitPath) {
      $("split-note").replaceChildren(emptyState({
        icon: "◫",
        title: "Nothing in the second pane",
        body: "Open a note here from the sidebar menu (⋮ → Open in split pane).",
      }));
    }
    return;
  }
  const ok = await flushSplit();
  if (!ok) {
    toast("Could not save the second-pane note; it stays open.", true);
    splitOpen = true;
    $("content").classList.add("split");
    $("split-pane").hidden = false;
    $("splitbtn").setAttribute("aria-pressed", "true");
    return;
  }
  closeSplitPane();
}

function closeSplitPane() {
  splitPath = null;
  if (treeData) drawTree();
  splitSession = null;
  $("split-path").textContent = "Nothing open";
  $("split-note").replaceChildren();
  $("split-note").hidden = false;
  $("split-body").hidden = true;
  $("split-body").value = "";
  $("split-save").hidden = true;
  $("split-done").hidden = true;
  $("split-edit").hidden = false;
  $("split-edit").disabled = true;
  $("split-swap").disabled = true;
  setSplitSaveState("", "");
}

/** Load a note into the second pane, replacing whatever was there. */
async function openInSplit(path) {
  if (!slug || !path) return;
  if (splitSession) {
    if (!(await flushSplitOrWarn())) return;
    closeSplitEditor();
  }
  if (!splitOpen) await setSplitOpen(true);
  const seq = ++splitSeq;
  splitPath = path;
  $("split-path").textContent = path;
  $("split-edit").disabled = !isOnline();
  $("split-swap").disabled = !current;
  try {
    const n = await notesApi.getNote(slug, path);
    if (seq !== splitSeq) return;
    renderSplitRead(n);
  } catch (e) {
    if (seq !== splitSeq) return;
    $("split-note").replaceChildren(offlineAware(path) || emptyState({
      icon: "⚠️",
      title: "Could not open this note",
      body: e.message,
    }));
  }
  if (seq === splitSeq) drawTree();
}

function renderSplitRead(n) {
  const parts = [];
  if (n.frontmatterError) parts.push(`<div class="warn">frontmatter: ${esc(n.frontmatterError)}</div>`);
  if (n.renderError) parts.push(`<div class="warn">render: ${esc(n.renderError)}</div>`);
  parts.push(rewriteImageThumbs(n.html || "", slug, { maxWidth: 800, maxHeight: 600 }));
  $("split-note").innerHTML = parts.join("");
  const splitChips = tagChips(n.tags);
  if (splitChips) $("split-note").prepend(splitChips);
  applyExternalLinkTargets($("split-note"));
  renderMermaid($("split-note"));
  renderCodeHighlighting($("split-note"));
  wrapTables($("split-note"));
  attachImgLightbox($("split-note"));
  attachBrokenImageRecovery($("split-note"), n.path || splitPath);
  setupHeadingFolds($("split-note"));
  $("split-note").append(linksPanels(n));
  $("split-note").scrollTop = 0;
}

// --- editing in the second pane ---

async function openSplitEditor() {
  if (!splitPath || splitSession) return;
  if (!isOnline()) { toast(OFFLINE_WRITE_MESSAGE, true); return; }
  let src;
  try {
    src = await notesApi.getSource(slug, splitPath);
  } catch (e) {
    toast(e.message, true);
    return;
  }
  const fm = readFrontmatter(src.text);
  splitSession = {
    path: splitPath,
    baseSha: src.sha,
    lastSaved: src.text,
    dirty: false,
    noteId: fm.id || "",
    created: fm.created || "",
    updated: fm.updated || "",
    saveTimer: 0,
  };
  const ta = $("split-body");
  ta.value = src.text;
  ta.hidden = false;
  updateLineGutter(ta, $("splitgutter"), $("splitmirror"));
  ta.oninput = () => markSplitDirty();
  $("split-note").hidden = true;
  $("split-save").hidden = false;
  $("split-done").hidden = false;
  $("split-edit").hidden = true;
  setSplitSaveState("", "");
  ta.focus();
}

function markSplitDirty() {
  if (!splitSession) return;
  splitSession.dirty = true;
  clearTimeout(splitSession.saveTimer);
  const ms = Number(getSetting("autosave"));
  if (ms > 0) splitSession.saveTimer = setTimeout(() => { flushSplit(); }, ms);
  setSplitSaveState("Editing…", "dirty");
}

async function flushSplit() {
  if (!splitSession) return true;
  clearTimeout(splitSession.saveTimer);
  const content = $("split-body").value;
  if (content === splitSession.lastSaved) return true;
  return saveSplitContent(content, false);
}

/**
 * Save the second pane before something replaces it. A failed save (read-only
 * storage, a conflict, the network) leaves the editor and what was typed in
 * place (#307); the save state says why, and Done or Save retries.
 */
async function flushSplitOrWarn() {
  const ok = await flushSplit();
  if (!ok) toast("Could not save the second-pane note; your text is still there.", true);
  return ok;
}

async function saveSplitContent(content, manual) {
  const s = splitSession;
  if (!s) return false;
  setSplitSaveState("Saving…", "dirty");
  const norm = normalizeNote(content, {
    path: s.path,
    id: s.noteId,
    created: s.created,
    updated: s.updated,
    touch: true,
  });
  const sent = norm.changed ? norm.content : content;
  try {
    const res = await notesApi.saveNote(slug, s.path, sent, { baseSha: s.baseSha });
    if (splitSession !== s) return true;
    s.baseSha = res.sha || s.baseSha;
    s.lastSaved = sent;
    s.dirty = false;
    setSplitSaveState(manual ? "Saved." : "Saved", "");
    refreshMainRead(s.path);
    scheduleTags();
    return true;
  } catch (e) {
    setSplitSaveState(`Save failed: ${e.message}`, "error");
    return false;
  }
}

function closeSplitEditor() {
  clearTimeout(splitSession?.saveTimer);
  splitSession = null;
  $("split-body").hidden = true;
  $("split-body").value = "";
  $("split-note").hidden = false;
  $("split-save").hidden = true;
  $("split-done").hidden = true;
  $("split-edit").hidden = false;
  setSplitSaveState("", "");
}

/** Esc in the second pane: save and close its editor, like the main one. */
async function saveAndCloseSplit() {
  if (!splitSession) return;
  const path = splitSession.path;
  const ok = await flushSplit();
  // A failed save (read-only storage, a conflict, the network) keeps the
  // editor and what was typed (#301); the save state says why.
  if (!ok) {
    toast("Could not save the second-pane note; your text is still there.", true);
    return;
  }
  if (splitSession?.path !== path) return; // the pane moved on during the save
  closeSplitEditor();
  try {
    const n = await notesApi.getNote(slug, path);
    if (splitPath === path) renderSplitRead(n);
  } catch {
    /* the saved text is on the server; the read view can wait */
  }
}

// With the same note on both sides, the read side follows the edit side.
let paneRefreshTimer = 0;
function refreshSplitRead(path) {
  if (!splitOpen || splitPath !== path || splitSession) return;
  clearTimeout(paneRefreshTimer);
  paneRefreshTimer = setTimeout(async () => {
    try {
      const n = await notesApi.getNote(slug, path);
      if (splitOpen && splitPath === path && !splitSession) renderSplitRead(n);
    } catch (e) { console.warn("[split] could not refresh the read pane for", path, e); }
  }, 400);
}

function refreshMainRead(path) {
  if (!splitOpen || current !== path || editing) return;
  clearTimeout(paneRefreshTimer);
  paneRefreshTimer = setTimeout(async () => {
    try {
      const n = await notesApi.getNote(slug, path);
      if (current === path && !editing) renderRead(n);
    } catch (e) { console.warn("[split] could not refresh the main pane for", path, e); }
  }, 400);
}

const SPLIT_MIN_WIDTH = 900;

/**
 * Split button: with a note open, show the same note on both sides — the
 * editor on the side chosen in Settings, a live read view on the other.
 */
async function toggleSplit() {
  if (isPhone()) return; // no split view on a phone (#83)
  if (splitOpen) { await setSplitOpen(false); return; }
  if (window.innerWidth < SPLIT_MIN_WIDTH) {
    toast("The screen is too narrow for split view.", true);
    return;
  }
  const path = current;
  if (!path || !lastNote) { await setSplitOpen(true); return; }
  const editLeft = getSetting("splitEditSide") !== "right";
  if (editLeft) {
    await openInSplit(path);
    if (!editing) await openEditor();
  } else {
    if (editing) await flushEditor();
    await openInSplit(path);
    await openSplitEditor();
  }
}

/** Swap the two panes: the second-pane note moves to the main pane. */
async function swapPanes() {
  if (!splitPath || !current) return;
  const a = current;
  const b = splitPath;
  if (!(await flushSplitOrWarn())) return;
  await openNote(b);
  await openInSplit(a);
}

/** Insert text at the cursor of whichever editor has the focus. */
function insertIntoSplitEditor(text) {
  if (!splitSession) return false;
  const ta = $("split-body");
  if (!ta || ta.hidden) return false;
  // With both panes open, the main editor keeps the insert unless the
  // second pane's textarea is the one being typed in.
  if (editing && document.activeElement !== ta) return false;
  const at = bodyInsert(ta.value, ta.selectionStart, ta.selectionEnd, text);
  ta.value = ta.value.slice(0, at.start) + at.text + ta.value.slice(at.end);
  const pos = at.start + at.text.length;
  ta.selectionStart = ta.selectionEnd = pos;
  ta.focus();
  markSplitDirty();
  return true;
}

$("splitbtn")?.addEventListener("click", () => { toggleSplit(); });
$("readpanebtn")?.addEventListener("click", () => {
  const next = !readPaneWanted();
  if (isPhone()) phonePaneOpen = next;
  else setSetting("readPane", next ? "on" : "off");
  applyReadPane();
});
$("readpane-close")?.addEventListener("click", () => {
  if (isPhone()) phonePaneOpen = false;
  else setSetting("readPane", "off");
  applyReadPane();
});
$("split-close")?.addEventListener("click", () => { setSplitOpen(false); });
$("split-swap")?.addEventListener("click", () => { swapPanes(); });
$("split-edit")?.addEventListener("click", () => { openSplitEditor(); });
$("split-save")?.addEventListener("click", () => {
  if (!splitSession) return;
  saveSplitContent($("split-body").value, true);
});
$("split-done")?.addEventListener("click", () => { saveAndCloseSplit(); });

// --- linking panels (design §8): outgoing + backlinks below the note ---

function panel(title, items, makeItem) {
  if (!items || !items.length) return null;
  const sec = document.createElement("section");
  sec.className = "links-panel";
  const h = document.createElement("h2");
  h.textContent = title;
  sec.append(h);
  const ul = document.createElement("ul");
  for (const item of items) ul.append(makeItem(item));
  sec.append(ul);
  return sec;
}

function noteLink(path, text) {
  const a = document.createElement("a");
  a.href = `/n/${encodeURIComponent(slug)}/note?path=${encodeURIComponent(path)}`;
  a.className = "wikilink";
  a.dataset.path = path;
  a.textContent = text;
  return a;
}

function linksPanels(n) {
  const frag = document.createDocumentFragment();
  const out = panel("Outgoing links", n.outgoing, outgoingItem);
  const back = panel("Backlinks", n.backlinks, backlinkItem);
  if (out) frag.append(out);
  if (back) frag.append(back);
  return frag;
}

/** One outgoing link: a note link with its path, or dead-link text. */
function outgoingItem(l) {
  const li = document.createElement("li");
  if (l.path) {
    li.append(noteLink(l.path, l.label || l.title || l.target));
    const m = document.createElement("span");
    m.className = "muted";
    m.textContent = ` — ${l.path}`;
    li.append(m);
  } else {
    const s = document.createElement("span");
    s.className = "wikilink dead";
    s.textContent = l.label || l.target;
    s.title = "unresolved";
    li.append(s);
  }
  return li;
}

/** One backlink: a link to the note that points here. */
function backlinkItem(l) {
  const li = document.createElement("li");
  li.append(noteLink(l.path, l.title || l.path));
  return li;
}

// --- Note History (dedicated window) ---

const historyState = {
  path: "",
  commits: [],
  index: -1,
  hasMore: true,
  beforeHash: "",
  loading: false,
  seq: 0, // selection token: only the newest diff request may render
};

function openHistoryWindow() {
  if (!current || !slug) return;
  historyState.path = current;
  historyState.commits = [];
  historyState.index = -1;
  historyState.hasMore = true;
  historyState.beforeHash = "";
  historyState.loading = false;
  $("history-path").textContent = current;
  $("history-list").replaceChildren();
  $("history-diff").textContent = "";
  $("history-position").textContent = "";
  $("history-modal").hidden = false;
  loadHistoryCommits().then(() => {
    if (historyState.commits.length) selectHistoryCommit(0);
  });
}

function closeHistoryWindow() {
  $("history-modal").hidden = true;
}

async function loadHistoryCommits() {
  if (historyState.loading || !historyState.hasMore) return;
  historyState.loading = true;
  const btn = $("history-load-more");
  btn.hidden = true;
  btn.textContent = "Loading…";
  btn.disabled = true;
  try {
    const { getHistory } = await import('/lib/notes-api.js');
    const data = await getHistory(slug, historyState.path, { limit: 30, before: historyState.beforeHash });
    const list = $("history-list");
    for (const c of data.commits || []) {
      historyState.commits.push(c);
      // Capture this row's position now: the handler must open the commit
      // that was clicked, not whichever commit happens to be last later on.
      const index = historyState.commits.length - 1;
      const li = document.createElement("li");
      li.className = "history-item";
      li.dataset.index = String(index);
      const date = formatDateTime(new Date(c.date * 1000), effectiveTimezone());
      li.innerHTML = `
        <span class="history-hash" title="${esc(c.hash)}">${esc(c.shortHash)}</span>
        <span class="history-date">${esc(date)}</span>
        <span class="history-message">${esc(c.message)}</span>
        ${c.isMerge ? '<span class="badge merge">merge</span>' : ''}
      `;
      li.addEventListener("click", () => selectHistoryCommit(index));
      list.append(li);
    }
    if (data.commits && data.commits.length) {
      historyState.beforeHash = data.commits[data.commits.length - 1].hash;
    }
    historyState.hasMore = !!data.hasMore;
    if (historyState.hasMore) {
      btn.hidden = false;
      btn.textContent = "Load more…";
      btn.disabled = false;
    }
    updateHistoryNav();
  } catch (e) {
    toast("Failed to load history", true);
    console.error("[history]", e);
  } finally {
    historyState.loading = false;
  }
}

function updateHistoryNav() {
  const n = historyState.commits.length;
  const i = historyState.index;
  $("history-position").textContent = n ? `${i + 1} of ${n}` : "No history";
  // Newer = smaller index; older = larger index.
  $("history-newer").disabled = i <= 0;
  $("history-older").disabled = i < 0 || i >= n - 1;
}

async function selectHistoryCommit(i) {
  const c = historyState.commits[i];
  if (!c) return;
  historyState.index = i;
  // Highlight the selected row.
  $("history-list").querySelectorAll(".history-item").forEach((li) => {
    li.classList.toggle("active", Number(li.dataset.index) === i);
  });
  updateHistoryNav();
  const diffEl = $("history-diff");
  diffEl.textContent = "Loading…";
  const seq = (historyState.seq += 1);
  try {
    const { getDiff } = await import('/lib/notes-api.js');
    const data = await getDiff(slug, historyState.path, c.hash + "^", c.hash);
    if (seq !== historyState.seq) return; // someone clicked on: drop this one
    diffEl.replaceChildren(renderColoredDiff(data.diff || "(no changes)"));
  } catch (e) {
    if (seq !== historyState.seq) return;
    diffEl.textContent = "Failed to load diff.";
    console.error("[history-diff]", e);
  }
}

/** Turn a unified diff into a coloured, line-by-line DOM fragment. */
function renderColoredDiff(diffText) {
  const frag = document.createDocumentFragment();
  for (const line of String(diffText).split("\n")) {
    const div = document.createElement("div");
    div.className = "diff-line";
    if (line.startsWith("@@")) div.classList.add("diff-hunk");
    else if (line.startsWith("+")) div.classList.add("diff-add");
    else if (line.startsWith("-")) div.classList.add("diff-del");
    else if (line.startsWith("diff ") || line.startsWith("index ")
      || line.startsWith("---") || line.startsWith("+++")) div.classList.add("diff-meta");
    div.textContent = line || " ";
    frag.append(div);
  }
  return frag;
}

$("historybtn")?.addEventListener("click", () => openHistoryWindow());

// --- copy the open note to the clipboard, without its frontmatter ------

/** Copy text; false when the browser refuses (no permission, no API). */
async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch (e) {
    console.warn("[copy] both the Clipboard API and the execCommand fallback failed", e);
    return false;
  }
}

$("copybtn")?.addEventListener("click", async () => {
  if (!slug || !current) return;
  const btn = $("copybtn");
  btn.disabled = true;
  try {
    const { text } = await notesApi.getSource(slug, current);
    // splitFrontmatter().body is the note with the --- block (if any)
    // cut away; a note without frontmatter yields its whole source.
    const body = splitFrontmatter(text).body.replace(/\s+$/, "");
    if (!body) {
      toast("This note has no content to copy.", true);
      return;
    }
    const ok = await copyText(body + "\n");
    toast(ok ? "Note copied (frontmatter left out)." : "Could not reach the clipboard.", !ok);
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
  }
});
$("history-close")?.addEventListener("click", closeHistoryWindow);
$("history-modal")?.querySelector(".modal-backdrop")?.addEventListener("click", closeHistoryWindow);
$("history-newer")?.addEventListener("click", () => {
  if (historyState.index > 0) selectHistoryCommit(historyState.index - 1);
});
$("history-older")?.addEventListener("click", () => {
  if (historyState.index < historyState.commits.length - 1) selectHistoryCommit(historyState.index + 1);
});
$("history-load-more")?.addEventListener("click", loadHistoryCommits);

for (const elId of ["note", "readpane", "split-note"]) {
  $(elId)?.addEventListener("click", (e) => {
    const a = e.target.closest?.("a.wikilink[data-path]");
    if (!a) return;
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    openNote(a.dataset.path, null);
  });
}

async function fetchVersion() {
  try {
    const res = await fetch("/healthz", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    serverTimezone = typeof data?.timezone === "string" ? data.timezone.trim() : "";
    const v = typeof data?.version === "string" ? data.version.trim() : "";
    if (!v) return;
    const badge = $("app-version");
    if (badge) {
      badge.textContent = v;
      badge.hidden = false;
      badge.title = `noteroot ${v}`;
    }
    const about = $("about-version");
    if (about) about.textContent = v;
  } catch {
    /* offline or old server: keep the placeholders */
  }
}

/** The timezone date/time display should use: the user's explicit
 * choice, else the server's reported default, else '' (the browser's
 * own zone — today's behavior, when neither is known yet). */
function effectiveTimezone() {
  return getSetting("timezone") || serverTimezone;
}

// Hidden sidebar sections (#277). The server holds the list per user; the
// browser copy only avoids a flash of sections at load. Hiding removes the
// sidebar entry and nothing else: the section's data keeps loading.
// sidebarHidden is the list as the server holds it, ids this build does not
// know included, so saving never drops a newer build's choice; drawing and
// the browser copy only look at the ids in the registry.
let sidebarHidden = getSidebarHidden();
let sidebarConfirmed = sidebarHidden; // the last list the server accepted
let sidebarSaving = Promise.resolve();
let sidebarGen = 0; // bumped by every change: only the newest list is worth saving

function applySidebarHidden() {
  applySidebarVisibility(document, sidebarHidden);
}

async function loadSidebarHidden() {
  try {
    const list = await notesApi.getSidebarHidden();
    if (sidebarGen !== 0) return; // the user changed it meanwhile: theirs is newer
    sidebarHidden = sidebarConfirmed = list;
    setSidebarHidden(list);
    applySidebarHidden();
    syncSidebarSectionsSettings();
  } catch {
    /* offline or an older server: keep the browser copy */
  }
}

// Saves run one after another, so two quick toggles cannot reach the
// server out of order; a failure goes back to what the server last accepted.
function changeSidebarHidden(next) {
  const gen = ++sidebarGen;
  sidebarHidden = next;
  setSidebarHidden(next);
  applySidebarHidden();
  sidebarSaving = sidebarSaving.then(async () => {
    if (gen !== sidebarGen) return; // a newer change carries the whole list
    try {
      sidebarConfirmed = await notesApi.putSidebarHidden(next);
    } catch (e) {
      if (gen !== sidebarGen) return;
      sidebarHidden = sidebarConfirmed;
      setSidebarHidden(sidebarHidden);
      applySidebarHidden();
      syncSidebarSectionsSettings();
      toast(`Could not save the sidebar sections: ${e.message}`, true);
    }
  });
  return sidebarSaving;
}

function syncSidebarSectionsSettings() {
  const box = $("sidebar-sections-settings");
  if (box) renderSidebarVisibility(box, { hidden: sidebarHidden, onChange: changeSidebarHidden });
}

// Read-only note storage (#231): the banner follows the server's state.
const storageStatus = createStorageStatus({
  fetchStatus: () => notesApi.getStorageStatus(),
  onChange: (state, prev) => {
    const el = $("storage-banner");
    if (el) {
      // Shown first, text a moment later: a live region announces text that
      // changes while it is rendered, not text that appears with it.
      el.hidden = !state.readOnly;
      setTimeout(() => { el.textContent = state.readOnly ? STORAGE_BANNER_TEXT : ""; }, 50);
    }
    // The store is back: save what was typed while saving was refused,
    // without waiting for another keystroke.
    if (recovered(prev, state) && editing && !editing.scratch) flushEditor();
  },
});

async function boot() {
  applySidebarSectionOrder(); // #115: browser-local, independent of notebook
  applySidebarHidden();
  loadSidebarHidden(); // not awaited: never delay the first notebook load
  storageStatus.refresh(); // not awaited either
  fetchVersion(); // not awaited: never delay the first notebook load
  let notebooks;
  try {
    ({ notebooks } = await api("/api/v1/notebooks"));
    // Every locked notebook, not only the open one (the list is cached by
    // the service worker, so this also works after an offline reload).
    for (const n of notebooks) if (n.locked) excludeScope(n.slug, "", "lock");
  } finally {
    exclusionsKnown(); // the local store may open now (crash-pad import)
  }
  fillNotebookOptions(notebooks);
  $("notebooks").onchange = () => onNotebookSelect($("notebooks").value);
  if (!notebooks.length) {
    showNoNotebooks();
    return;
  }
  // Reopen the notebook the user had open last (#115), falling back to
  // the first one when there's no memory of it yet or it no longer exists.
  const remembered = getLastNotebook();
  const target = notebooks.some((nb) => nb.slug === remembered) ? remembered : notebooks[0].slug;
  await loadTree(target);
}

// Pseudo-options ride at the bottom of the selector. Their values can
// never collide with a real slug: underscores are illegal there.
const NOTEBOOK_ACTIONS = [
  { value: "__new__", label: "＋ New notebook…" },
  { value: "__rename__", label: "✎ Rename notebook…" },
  { value: "__delete__", label: "🗑 Delete notebook…" },
];

function fillNotebookOptions(notebooks) {
  const sel = $("notebooks");
  sel.replaceChildren();
  for (const nb of notebooks) {
    const o = document.createElement("option");
    o.value = nb.slug;
    o.textContent = nb.locked ? `${nb.slug} 🔒` : nb.slug;
    sel.append(o);
  }
  if (notebooks.length) {
    const sep = document.createElement("option");
    sep.disabled = true;
    sep.textContent = "──────────";
    sel.append(sep);
  }
  for (const a of NOTEBOOK_ACTIONS) {
    const o = document.createElement("option");
    o.value = a.value;
    o.textContent = a.label;
    // Rename and Delete need a notebook to act on.
    if (a.value !== "__new__" && !notebooks.length) o.disabled = true;
    sel.append(o);
  }
  if (slug) sel.value = slug;
}

// Programmatic .value sets fire no change event, so the snap-back is
// safe: the real selection never leaves `slug`.
async function onNotebookSelect(value) {
  const sel = $("notebooks");
  if (value.startsWith("__")) {
    sel.value = slug || "";
    if (value === "__new__") await actionNewNotebook();
    else if (value === "__rename__") await actionRenameNotebook();
    else if (value === "__delete__") await actionDeleteNotebook();
    return;
  }
  await switchNotebook(value);
}

async function refreshNotebookList(selectSlug) {
  const { notebooks } = await api("/api/v1/notebooks");
  for (const n of notebooks) if (n.locked) excludeScope(n.slug, "", "lock");
  fillNotebookOptions(notebooks);
  const target = selectSlug
    || (notebooks.some((n) => n.slug === slug) ? slug : notebooks[0]?.slug);
  if (target) await loadTree(target);
  else {
    slug = null;
    current = null;
    lastNote = null;
    showNoNotebooks();
    refreshTrashSection();
  }
}

async function switchNotebook(s) {
  if (s === slug) return;
  await flushEditor();
  // Picking an encrypted notebook always asks for its password again,
  // even when the dialog was cancelled the last time.
  encryptionPrompted = "";
  await loadTree(s);
}

async function loadTree(s) {
  if (slug) await flushEditor();
  // The second pane belongs to the old notebook: save it, then let it go.
  // If it cannot be saved, stay on the old notebook with the text intact.
  if (splitSession && !(await flushSplitOrWarn())) {
    $("notebooks").value = slug || "";
    return;
  }
  destroyAllUiPlugins();
  closeSplitEditor();
  closeSplitPane();
  splitOpen = false;
  $("content").classList.remove("split");
  $("split-pane").hidden = true;
  $("splitbtn").setAttribute("aria-pressed", "false");
  cancelCacheJob(); // a running cache-all belongs to the notebook being left
  slug = s;
  setLastNotebook(s); // #115: reopen this notebook on the next visit
  // Learn (and remember) that this notebook is neither locked nor encrypted,
  // so edits made later without a connection may be kept (#151). Not awaited.
  if (isOnline()) verifyNotebook(s);
  current = null;
  lastNote = null;
  sessionUnlocked.clear();
  openSeq += 1;
  closeEditorNow();
  $("q").value = "";
  $("notebooks").value = s;
  selectedFolder = null;
  multiSelected = new Set();
  multiAnchor = null;
  collapsed = getCollapsed(s);
  try {
    decorations = await notesApi.getFolderPrefs(s);
  } catch (e) {
    if (!isEncryptionLocked(e)) throw e;
    decorations = {}; // sealed while locked; the unlock prompt below refreshes them
  }
  setStatus("Read", { text: null });
  showNoSelection();
  // Reset lock state so drawTree() shows the correct placeholder for the
  // new notebook immediately, before the async refreshNotebookLock() resolves.
  notebookLock = { locked: false, unlocked: true, exact: false };
  noteCacheTimestamps = new Map(); // belongs to the previous notebook
  try {
    treeData = await notesApi.getTree(s);
  } catch (e) {
    if (!isEncryptionLocked(e)) throw e;
    // Locked: nothing is listed until the password is entered; the
    // refreshEncryption({ promptIfLocked }) below asks for it.
    treeData = { name: "", path: "", isDir: true, children: [] };
  }
  drawTree();
  refreshNoteCacheStatus();
  if (isPhone()) setDrawer(true);
  await openHomepage();
  // Full sidebar refresh: tree already fetched above; these update
  // everything else (lock, trash, plugins, tags, daily notes).
  const lockKnown = refreshNotebookLock();
  refreshEncryption({ promptIfLocked: true });
  refreshPluginPanels(s);
  syncPlugins(s);
  refreshTrashSection();
  refreshTags();
  // Collections wait for the lock state: a locked notebook must not even
  // be asked for its names.
  lockKnown.then(() => refreshCollections());
  refreshDailyNotes();
}

async function api(path) {
  const r = await fetch(path, { headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
  return r.json();
}

// Plugin panels (stage 9): degradation-grade — a missing endpoint
// or malformed spec hides the strip, never breaks the notebook.
let panelRefreshToken = 0;
async function refreshPluginPanels(s) {
  if (!s) return;
  const token = ++panelRefreshToken;
  const panels = await fetchPanels(s);
  if (token !== panelRefreshToken || s !== slug) return;
  const footer = $("plugin-status");
  const has = panels && Object.keys(panels).length > 0;
  footer.hidden = !has;
  if (has) {
    renderPanelChips($("plugin-panels"), panels);
    if (getTheme() !== "auto") applyUserTheme(getTheme());
  }
}

async function search(query) {
  const text = query.trim();
  if (!slug || !text) return;
  collectionViewSeq += 1;
  // Results take over the note pane, so leave the editor first (saving
  // on the way out) and drop the open note. Edit must never act on
  // something the pane has stopped showing.
  await flushEditor();
  await closeEditor();
  current = null;
  lastNote = null;
  openSeq += 1;
  document.querySelectorAll(".node.active").forEach((n) => n.classList.remove("active"));
  setStatus("Read", { text: null });
  setView("results");
  try {
    const r = await api(`/n/${encodeURIComponent(slug)}/search?q=${encodeURIComponent(text)}&limit=50`);
    if (!r.hits.length) {
      $("note").replaceChildren(emptyState({
        icon: "🔍",
        title: "No matches",
        body: `Nothing found for “${text}”.`,
      }));
      return;
    }
    const frag = document.createDocumentFragment();
    const h = document.createElement("p");
    h.className = "muted";
    h.textContent = `${r.hits.length} result${r.hits.length === 1 ? "" : "s"} for “${text}”.`;
    frag.append(h);
    for (const hit of r.hits) frag.append(renderHitButton(hit, (p) => openNote(p, null)));
    $("note").replaceChildren(frag);
    $("note").scrollTop = 0;
  } catch (e) {
    $("note").replaceChildren(emptyState({ icon: "⚠️", title: "Search failed", body: e.message }));
  }
}

$("q")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") search(e.target.value);
});

// --- responsive search: icon + popup dialog ---------------------------
// When the topbar is too narrow (#q would be <100 px), hide the inline
// search input and show a search icon button instead. The button opens
// a slide-down popup with its own input that drives the same search().

function openSearchBar() {
  const qEl = $("q");
  const popupEl = $("search-popup");
  // Check CSS visibility, not just the [hidden] attribute; compact mode hides
  // #q via a CSS class/media query without setting the attribute.
  const qVisible = qEl && !isPhone() && getComputedStyle(qEl).display !== "none";
  if (qVisible) {
    qEl.focus();
    qEl.select?.();
  } else if (popupEl) {
    if (!popupEl.hidden) { closeSearchPopup(); return; }
    popupEl.hidden = false;
    const inp = $("search-popup-q");
    if (inp) { inp.value = ""; inp.focus(); }
  }
}

function closeSearchPopup() {
  const p = $("search-popup");
  if (p) p.hidden = true;
}

// Live results in the phone search dialog: no submit, the existing search
// endpoint, and a late reply never overwrites a newer query (#83).
// Live search into a results box: one instance per box so a late reply
// never overwrites a newer query (#83, #146).
function makeLiveSearch(boxId, onPick) {
  let seq = 0;
  return debounce(async (query) => {
    const box = $(boxId);
    const text = query.trim();
    const mine = ++seq;
    if (!slug || !text) { renderSearchResults(box, null, "", () => {}); return; }
    try {
      const r = await api(`/n/${encodeURIComponent(slug)}/search?q=${encodeURIComponent(text)}&limit=20`);
      if (mine !== seq) return;
      renderSearchResults(box, r.hits, text, onPick);
    } catch (e) {
      if (mine !== seq) return;
      console.warn("[search] live search failed", e);
      const p = document.createElement("p");
      p.className = "muted";
      p.textContent = `Search failed: ${e.message}`;
      box.replaceChildren(p);
    }
  }, 150);
}
const popupSearch = makeLiveSearch("search-popup-results", (path) => { closeSearchPopup(); openNote(path, null); });
const sidebarSearch = makeLiveSearch("sidebar-results", (path) => {
  const inp = $("sidebar-q");
  if (inp) inp.value = "";
  $("sidebar-results")?.replaceChildren();
  setDrawer(false);
  openNote(path, null);
});
$("sidebar-q")?.addEventListener("input", (e) => sidebarSearch(e.target.value));
$("search-popup-q")?.addEventListener("input", (e) => popupSearch(e.target.value));

// Popup search input: Enter submits, Escape closes.
$("search-popup-q")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    const val = e.target.value;
    closeSearchPopup();
    search(val);
  } else if (e.key === "Escape") {
    closeSearchPopup();
  }
});

$("search-btn")?.addEventListener("click", openSearchBar);
document.querySelector(".search-popup-close")?.addEventListener("click", closeSearchPopup);

// Close popup when clicking outside of it.
document.addEventListener("pointerdown", (e) => {
  const popup = $("search-popup");
  if (!popup || popup.hidden) return;
  if (!popup.contains(e.target) && e.target.id !== "search-btn") {
    closeSearchPopup();
  }
}, { capture: true });

// Dynamically switch between inline search input and icon+popup when the
// topbar is too narrow for a useful input. A ResizeObserver on the topbar
// toggles the "search-compact" class with hysteresis so the two modes do
// not thrash at the boundary. The CSS 480px media query is the backstop
// for very small viewports; the observer handles dynamic cases like the
// sidebar toggling available space on a mid-size screen.
(function initSearchResize() {
  const topbar = document.querySelector("header.topbar");
  if (!topbar) return;
  let compact = false;
  const obs = new ResizeObserver(() => {
    const w = topbar.clientWidth;
    if (!compact && w < 460) compact = true;
    else if (compact && w >= 500) compact = false;
    topbar.classList.toggle("search-compact", compact);
    if (!compact) closeSearchPopup();
  });
  obs.observe(topbar);
})();

// --- status bar: mode, position, words, selection, size, writer stats ---

const FIELD_ELEMENTS = {
  words: "sb-words", selected: "sb-selected", position: "sb-pos", chars: "sb-chars",
  paragraphs: "sb-paras", reading: "sb-reading", size: "sb-size",
};

function setStatus(mode, info) {
  $("sb-mode").textContent = mode;
  const d = describeStatus({ ...info, wpm: Number(getSetting("readingSpeed")) || undefined });
  for (const [key, id] of Object.entries(FIELD_ELEMENTS)) $(id).textContent = d[key];
}

function updateEditorStatus() {
  if (!editing) return;
  if (editing.mode === "textarea") {
    const ta = $("editbody");
    setStatus("Plain", {
      text: ta.value,
      selection: { start: ta.selectionStart, end: ta.selectionEnd },
      cursor: true,
    });
  } else {
    setStatus("Vim", { text: editing.editor?.content ?? editing.lastSaved });
  }
}

async function refreshViewStatus() {
  const path = current;
  if (!path || !slug || editing) return;
  try {
    const { text } = await notesApi.getSource(slug, path);
    if (current === path && !editing) setStatus("Read", { text });
  } catch {
    /* ignore */
  }
}

// --- editor session (plain text + Vim) ---

let editing = null; // {path, mode, editor, baseSha, lastSaved, dirty, noteId, created, updated, saveTimer, lockTimer}
let tabId = null;
let currentEditorMode = null; // 'vim' | 'textarea'
let saveChain = Promise.resolve();
let padTimer = 0;

function myTab() {
  if (!tabId) {
    tabId = sessionStorage.getItem("nr.tab");
    if (!tabId) {
      tabId = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()));
      sessionStorage.setItem("nr.tab", tabId);
    }
  }
  return tabId;
}

function padKey(path) {
  return `nr.pad.${slug}.${path}`;
}

function readPad(path) {
  try {
    const raw = localStorage.getItem(padKey(path));
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    // A corrupted draft is effectively lost — worth knowing why,
    // since the symptom (no recovery prompt where one was expected)
    // otherwise looks the same as never having had a draft at all.
    console.warn(`[draft] could not read the saved draft for "${path}"`, e);
    return null;
  }
}

async function writePad() {
  if (!editing) return;
  try {
    const content = editing.mode === "vim" && editing.editor
      ? editing.editor.content
      : $("editbody").value;
    localStorage.setItem(padKey(editing.path), JSON.stringify({
      tab: myTab(),
      baseSha: editing.baseSha,
      content,
      savedAt: Date.now(),
    }));
  } catch (e) {
    // Quota or privacy mode: editing continues without a pad, so a
    // crash/close here loses unsaved work with no other trace of why.
    console.warn(`[draft] could not save a draft for "${editing.path}"`, e);
  }
}

function clearPad(path) {
  try {
    localStorage.removeItem(padKey(path || (editing && editing.path)));
  } catch {
    /* ignore */
  }
}

function setBanner(html) {
  const b = $("banner");
  b.innerHTML = html;
  b.hidden = !html;
}

function setSaveState(text, state) {
  const el = $("savestate");
  el.textContent = text;
  if (state) el.dataset.state = state;
  else delete el.dataset.state;
}

async function takeLock(path) {
  try {
    const r = await fetch(
      `/n/${encodeURIComponent(slug)}/lock?path=${encodeURIComponent(path)}&holder=${encodeURIComponent(myTab())}&ttl=300`,
      { method: "PUT" });
    if (!editing) return;
    if (r.ok) {
      $("lockstate").textContent = "Locked by this tab";
      return;
    }
    const b = await r.json().catch(() => ({}));
    $("lockstate").textContent = b.holder
      ? `Locked by another tab until ${formatTime(new Date(b.expiresAt * 1000), effectiveTimezone())} — edits may conflict`
      : "Lock unavailable — edits may conflict";
  } catch (e) {
    console.warn(`[lock] could not check the soft edit-lock for "${path}"`, e);
    $("lockstate").textContent = "";
  }
}

function releaseLock(path, keepalive) {
  if (!path) return;
  const url = `/n/${encodeURIComponent(slug)}/lock?path=${encodeURIComponent(path)}&holder=${encodeURIComponent(myTab())}`;
  if (keepalive) {
    try { fetch(url, { method: "DELETE", keepalive: true }); } catch { /* ignore */ }
  } else {
    fetch(url, { method: "DELETE" }).catch(() => {});
  }
}

async function openEditor() {
  if (!lastNote || editing) return;
  if (!isOnline() && !offlineEditAllowed(lastNote.path)) return;
  if (lastNote.ready) await lastNote.ready; // let an on-open header fix land first
  const path = lastNote.path;
  if (current !== path) return;
  const seq = openSeq;
  let src;
  try {
    src = await notesApi.getSource(slug, path);
  } catch (e) {
    toast(e.message, true);
    return;
  }
  if (seq !== openSeq || current !== path) return;

  const useVim = shouldUseVim();
  const fm = readFrontmatter(src.text);
  const sp0 = splitFrontmatter(src.text);
  editing = {
    path,
    mode: useVim ? "vim" : "textarea",
    editor: null,
    baseSha: src.sha,
    lastSaved: src.text,
    dirty: false,
    noteId: fm.id || lastNote.id || "",
    created: fm.created || "",
    updated: fm.updated || "",
    // Baseline for the title/H1/filename consistency check on manual
    // save or close (see maybeSyncTitleAndRename): whichever of these
    // two the user edits away from its opening value drives a rename
    // prompt; autosave never checks this.
    baselineTitle: fm.title || "",
    baselineH1: firstH1(sp0.ok ? sp0.body : src.text),
    saveTimer: 0,
    lockTimer: 0,
  };
  currentEditorMode = editing.mode;
  setView("edit");
  setSaveState("", "");
  $("lockstate").textContent = "";
  setBanner("");
  if (useVim) await openVimEditor(src.text);
  else openTextareaEditor(src.text);
  if (!editing) return;
  takeLock(path);
  editing.lockTimer = setInterval(() => takeLock(path), 60000);
}

// `draft: false` when switching editors mid-session: the text handed
// over is the live text, so there is no older draft to offer.
async function openVimEditor(content, { draft = true } = {}) {
  $("editormode").textContent = "vim";
  $("editbody").hidden = true;
  const undoBtn = $("undobtn");
  const redoBtn = $("redobtn");
  if (undoBtn) undoBtn.hidden = true;
  if (redoBtn) redoBtn.hidden = true;
  $("tablebtn").hidden = false;
  const editor = new VimEditor({
    VimWasm,
    canvas: $("vim-canvas"),
    input: $("vim-input"),
    container: $("vim-container"),
    loading: $("vim-loading"),
    onFailure: (err) => { recordVimFailure(); console.error("[vim]", err); },
    getVimrc,
  });
  editing.editor = editor;
  editor.onDirty(() => markDirty());
  editor.onSave((text) => enqueueSave(text, false));
  editor.onClose(({ crashed }) => {
    if (!editing || editing.editor !== editor) return;
    if (crashed) {
      editing.mode = "textarea";
      editing.editor = null;
      currentEditorMode = "textarea";
      openTextareaEditor(editor.content || content, { draft: false });
      setBanner(`<div class="warn">Vim stopped unexpectedly — your text is here in the plain editor.</div>`);
    } else {
      // :wq / :x / ZZ: like the Done button, save, close, show the note.
      saveAndCloseEditor();
    }
  });
  try {
    await editor.open(editing.path, content);
  } catch (err) {
    recordVimFailure();
    if (editing && editing.editor === editor) {
      editing.mode = "textarea";
      editing.editor = null;
      currentEditorMode = "textarea";
      openTextareaEditor(content, { draft });
      if (!draft) toast("Vim could not start; staying in the plain editor.", true);
    }
    return;
  }
  // vim.wasm has no clipboard support: intercept Cmd/Ctrl+C and Cmd/Ctrl+V
  // in the capture phase (before vim.wasm's own listener) and route them
  // through the browser Clipboard API + VimEditor.insert().
  // Named handler + remove-first: switching to vim more than once must
  // not stack duplicate listeners on the shared #vim-input element.
  const vimClipboard = (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const k = (e.key || "").toLowerCase();
    if (k === "c") {
      e.preventDefault();
      e.stopImmediatePropagation();
      editor.getContent().then((text) => {
        copyText(text).then((ok) => toast(ok ? "Buffer copied." : "Clipboard unavailable.", !ok));
      }).catch((err) => console.warn("[vim] could not read the buffer to copy it", err));
    } else if (k === "v") {
      e.preventDefault();
      e.stopImmediatePropagation();
      navigator.clipboard.readText().then(async (text) => {
        if (!text) { toast("Clipboard is empty."); return; }
        const ok = await editor.insert(text);
        if (ok) markDirty(); else toast("Vim refused the insert.", true);
      }).catch((err) => toast(err.message, true));
    }
  };
  // removeEventListener must repeat { capture: true } to match the add
  // below — the capture flag is part of a listener's identity, so a
  // plain removeEventListener(type, fn) call here would silently no-op
  // and leave the previous session's listener stacked.
  $("vim-input")?.removeEventListener("keydown", editing.vimClipboardHandler, { capture: true });
  $("vim-input")?.addEventListener("keydown", vimClipboard, { capture: true });
  editing.vimClipboardHandler = vimClipboard;
  if (!editing || editing.editor !== editor) return;
  updateEditorStatus();
  syncModeSwitch();
  if (draft) offerDraft(content, (text) => editor.replace(text));
}

function openTextareaEditor(content, { draft = true } = {}) {
  $("editormode").textContent = "plain text";
  $("editbody").hidden = false;
  $("editbody").value = content;
  $("editbody").oninput = () => { markDirty(); updateUndoRedoButtons(); };
  updateLineGutter($("editbody"), $("editgutter"), $("editmirror"));
  applyEditorPrefs();
  if (draft) offerDraft(content, (text) => {
    $("editbody").value = text;
    updateLineGutter($("editbody"), $("editgutter"), $("editmirror"));
  });
  updateEditorStatus();
  syncModeSwitch();
  setupUndoRedoButtons();
  updateUndoRedoButtons();
}

// --- Undo/Redo for plain-text editor ---

function setupUndoRedoButtons() {
  const undoBtn = $("undobtn");
  const redoBtn = $("redobtn");
  if (!undoBtn || !redoBtn) return;
  undoBtn.hidden = false;
  redoBtn.hidden = false;
  $("tablebtn").hidden = false;
  undoBtn.onclick = () => {
    const ta = $("editbody");
    if (ta) { ta.focus(); document.execCommand("undo"); updateUndoRedoButtons(); }
  };
  redoBtn.onclick = () => {
    const ta = $("editbody");
    if (ta) { ta.focus(); document.execCommand("redo"); updateUndoRedoButtons(); }
  };
}

function updateUndoRedoButtons() {
  const undoBtn = $("undobtn");
  const redoBtn = $("redobtn");
  if (!undoBtn || !redoBtn) return;
  // Note: textarea doesn't expose undoManager reliably across browsers.
  // We enable buttons when editing in plain-text mode and there's content.
  const editingTextarea = editing && editing.mode === "textarea";
  const hasContent = $("editbody")?.value?.length > 0;
  undoBtn.disabled = !editingTextarea || !hasContent;
  redoBtn.disabled = !editingTextarea || !hasContent;
}

// --- switching editors mid-edit (Settings → Editor sets the default) ---

/** Vim can start here: a desktop browser that supports it, breaker closed. */
function vimAvailable() {
  return !isPhone() && !checkBrowserCompatibility() && getVimModeState().enabled;
}

function syncModeSwitch() {
  const b = $("modeswitch");
  if (!editing || editing.scratch) {
    b.hidden = true;
    return;
  }
  const toVim = editing.mode !== "vim";
  const canVim = vimAvailable();
  b.hidden = false;
  b.disabled = toVim && !canVim;
  b.textContent = toVim ? "Use Vim" : "Use plain text";
  b.title = toVim && !canVim
    ? "Enable Vim mode in Settings → Editor to use this."
    : `Continue this note in ${toVim ? "Vim" : "the plain-text editor"}.`;
}

let switchingEditor = false;

/** Move the live text into the other editor without saving or losing it. */
async function switchEditorMode() {
  const ed = editing;
  if (!ed || switchingEditor) return;
  switchingEditor = true;
  $("modeswitch").disabled = true;
  try {
    let content;
    try {
      content = await readEditorContent();
    } catch (e) {
      console.error("[vim] could not read the buffer to switch editor modes", e);
      toast("Could not read the Vim buffer; save with :w, then switch.", true);
      return;
    }
    if (editing !== ed) return;
    clearTimeout(padTimer);
    if (ed.mode === "vim") {
      const vim = ed.editor;
      ed.mode = "textarea";
      ed.editor = null; // detach first: Vim's quit must not close the session
      currentEditorMode = "textarea";
      vim?.close();
      openTextareaEditor(content, { draft: false });
      $("editbody").focus();
    } else {
      ed.mode = "vim";
      currentEditorMode = "vim";
      await openVimEditor(content, { draft: false });
      if (editing !== ed) return;
      ed.editor?.focus();
    }
    if (content !== ed.lastSaved) markDirty();
  } finally {
    switchingEditor = false;
    syncModeSwitch();
  }
}

$("modeswitch")?.addEventListener("click", switchEditorMode);

// Offer a locally-kept draft (a failed or in-flight save from this or an
// earlier session) when it differs from what the server has.
function offerDraft(base, apply) {
  const pad = readPad(editing.path);
  if (!pad || typeof pad.content !== "string" || pad.content === base) return;
  const when = pad.savedAt ? formatDateTime(new Date(pad.savedAt), effectiveTimezone()) : "unknown time";
  setBanner(`<div class="warn">Unsaved changes from ${esc(when)}.` +
    ` <button class="btn" id="padrestore">Restore</button>` +
    ` <button class="btn" id="paddiscard">Discard</button></div>`);
  $("padrestore").onclick = () => { apply(pad.content); setBanner(""); markDirty(); };
  $("paddiscard").onclick = () => { clearPad(editing.path); setBanner(""); };
}

function markDirty() {
  if (!editing) return;
  editing.dirty = true;
  clearTimeout(editing.saveTimer);
  const ms = Number(getSetting("autosave"));
  if (ms > 0 && !editing.scratch) editing.saveTimer = setTimeout(() => { flushEditor(); }, ms);
  clearTimeout(padTimer);
  padTimer = setTimeout(writePad, 500);
  setSaveState("Editing…", "dirty");
  updateEditorStatus();
  maybeOfferScratchSave();
}

async function readEditorContent() {
  if (!editing) return "";
  if (editing.mode === "vim" && editing.editor) {
    try {
      return await editing.editor.getContent();
    } catch (e) {
      console.error(`[vim] could not read the buffer for "${editing.path}"`, e);
      setSaveState("Could not read Vim; use :w in Vim", "error");
      throw new Error("vim-read");
    }
  }
  return $("editbody").value;
}

/**
 * Save any pending edits. Called before every navigation (opening another
 * note, switching notebooks, closing) so nothing is lost. A Vim buffer
 * that cannot be read falls back to a local draft.
 */
// checkRename is true only for an explicit "close this note" call
// (saveAndCloseEditor): every other caller (navigating to a different
// note, switching notebooks, the autosave timer itself) is a courtesy
// flush, not the deliberate finish a rename prompt should wait for.
async function flushEditor(checkRename = false) {
  if (!editing) return true;
  if (editing.scratch) return flushScratch();
  clearTimeout(editing.saveTimer);
  // A save already in flight (Vim's :w, an autosave) finishes first, so
  // the comparison below is against what it stored, header fix included.
  await saveChain;
  if (!editing) return true;
  let content;
  try {
    content = await readEditorContent();
  } catch {
    await writePad();
    return false;
  }
  if (content === editing.lastSaved) {
    clearPad(editing.path);
    return true;
  }
  return enqueueSave(content, false, checkRename);
}

// The server's slugRe: lowercase letters, digits and dashes, 1–64
// chars, no leading/trailing dash.
function slugOk(s) {
  return /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/.test(s.trim());
}

async function actionNewNotebook() {
  const r = await formDialog({
    title: "New notebook",
    message: "The slug names the folder on disk and can’t be changed to something invalid later.",
    okLabel: "Create",
    fields: [{ name: "slug", label: "Slug", placeholder: "my-notebook" }],
    validate: (v) => (slugOk(v.slug) ? null : "Use lowercase letters, digits and dashes (a-z, 0-9, -)."),
  });
  if (!r) return;
  const id = r.slug.trim().toLowerCase();
  await guarded(async () => {
    await notesApi.createNotebook(id);
    await refreshNotebookList(id);
    toast(`Created notebook “${id}”.`);
  });
}

/** Create a notebook from a .tar.gz export on a fresh instance. */
async function actionImportNotebook() {
  const file = await pickArchiveFile();
  if (!file) return;
  const r = await formDialog({
    title: "Import notebook",
    message: `Create a new notebook from “${file.name}”.`,
    okLabel: "Import",
    fields: [{ name: "slug", label: "Slug", placeholder: "my-notebook" }],
    validate: (v) => (slugOk(v.slug) ? null : "Use lowercase letters, digits and dashes (a-z, 0-9, -)."),
  });
  if (!r) return;
  const id = r.slug.trim().toLowerCase();
  await guarded(async () => {
    await notesApi.createNotebook(id);
    const dry = await notesApi.importNotebook(id, file, { dryRun: true });
    const entries = dry.entries || [];
    entries.__dryRun = true;
    const confirm = await formDialog({
      title: `Import ${file.name}`,
      message: "Nothing has changed yet. Review and confirm.",
      extra: planNode(entries),
      okLabel: "Import",
      wide: true,
    });
    if (!confirm) {
      // Notebook created but import cancelled: leave the empty notebook.
      await refreshNotebookList(id);
      return;
    }
    const res = await notesApi.importNotebook(id, file, {});
    await refreshNotebookList(id);
    await infoDialog({
      title: "Import complete",
      message: describeImport(summarizeImport(res.entries || []), {}),
      extra: planNode(res.entries || []),
      wide: true,
    });
    toast(`Imported notebook “${id}”.`);
  });
}

/** Open a file picker for a .tar.gz archive; resolves to null on cancel. */
function pickArchiveFile() {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".tar.gz,application/gzip";
    input.onchange = () => resolve(input.files?.[0] || null);
    // Cancelling the dialog fires no event in some browsers: resolve on
    // window focus if nothing was picked.
    const onFocus = () => {
      window.removeEventListener("focus", onFocus);
      setTimeout(() => resolve(input.files?.[0] || null), 300);
    };
    window.addEventListener("focus", onFocus);
    input.click();
  });
}

async function actionRenameNotebook() {
  if (!slug) return;
  const r = await formDialog({
    title: "Rename notebook",
    message: "The slug names the folder on disk and appears in every link.",
    okLabel: "Rename",
    fields: [{ name: "slug", label: "Slug", value: slug }],
    validate: (v) => (slugOk(v.slug) ? null : "Use lowercase letters, digits and dashes (a-z, 0-9, -)."),
  });
  if (!r || r.slug.trim() === slug) return;
  const next = r.slug.trim().toLowerCase();
  await guarded(async () => {
    await flushEditor();
    // Before the server renames anything: a second pane that cannot be
    // saved must not be left pointing at a notebook that no longer exists.
    if (!(await flushSplitOrWarn())) return;
    await notesApi.renameNotebook(slug, next);
    await refreshNotebookList(next);
    toast(`Renamed to “${next}”.`);
  });
}

async function actionDeleteNotebook() {
  if (!slug) return;
  const target = slug;
  const ok = await confirmDialog({
    title: "Delete notebook",
    message: `Archive “${target}”? It leaves the selector; the files stay on the server under notebooks/.archive/ until you restore them by hand.`,
    okLabel: "Delete",
    danger: true,
  });
  if (!ok) return;
  if (!(await confirmLocalDiscard(target, "", "This notebook is being deleted."))) return;
  await guarded(async () => {
    await flushEditor();
    if (!(await flushSplitOrWarn())) return;
    await notesApi.deleteNotebook(target);
    await dropLocalCopies(target);
    toast(`Archived notebook “${target}”.`);
    await refreshNotebookList(null);
  });
}

// Saves run one at a time, so a second edit never races the first one's
// base sha (which would 412 needlessly).
function enqueueSave(content, manual, checkRename = manual) {
  const run = saveChain.then(
    () => saveNoteContent(content, manual, checkRename),
    () => saveNoteContent(content, manual, checkRename),
  );
  saveChain = run.then(() => {}, () => {});
  return run;
}

async function saveNote(manual) {
  if (!editing) return;
  let content;
  try {
    content = await readEditorContent();
  } catch {
    return;
  }
  await enqueueSave(content, manual);
}

// Checks whether a manual save or close moved the H1 heading or the
// frontmatter title away from what they were when the editor opened
// and, if so, syncs the other of the two to match and offers to rename
// the file as well — the direction syncTitleToPath doesn't cover
// (that one flows a sidebar rename down into title+H1; this flows an
// in-editor title/H1 edit back out to the filename). Autosave ticks
// never call this: checkRename is only true for an explicit save or
// close, so a rename prompt never interrupts mid-sentence typing.
//
// The heading wins when both changed in the same session, matching
// deriveTitle's own precedence elsewhere in this file. A title edit
// only touches the H1 when one already existed — a note that never
// had a heading does not get one forced in just because its title
// field changed; that stays ensureFrontmatter's job on open.
//
// Returns the content to save (synced regardless of the rename
// decision) and, only when the user confirms, the path to move to
// once the save itself has succeeded.
async function maybeSyncTitleAndRename(ed, content) {
  const sp = splitFrontmatter(content);
  const body = sp.ok ? sp.body : content;
  const curTitle = readFrontmatter(content).title;
  const curH1 = firstH1(body);
  const h1Changed = curH1 !== "" && curH1 !== ed.baselineH1;
  const titleChanged = curTitle !== "" && curTitle !== ed.baselineTitle;
  if (!h1Changed && !titleChanged) return { content, renamePath: null };

  const newTitle = h1Changed ? curH1 : curTitle;
  let synced = sp.ok ? setFrontmatterTitle(content, newTitle) : content;
  if (!h1Changed && ed.baselineH1) {
    const sp2 = splitFrontmatter(synced);
    const newBody = replaceH1(sp2.ok ? sp2.body : synced, newTitle);
    synced = sp2.ok ? `${sp2.head}${sp2.block}${sp2.close}${newBody}` : newBody;
  }
  ed.baselineTitle = newTitle;
  if (h1Changed || ed.baselineH1) ed.baselineH1 = newTitle;

  const t = renameTarget(ed.path, newTitle, false);
  if (!t.ok || t.same) return { content: synced, renamePath: null };
  const confirmed = await confirmDialog({
    title: "Rename to match the new title?",
    message: `“${baseName(ed.path)}” → “${baseName(t.path)}”`,
    okLabel: "Rename",
  });
  return { content: synced, renamePath: confirmed ? t.path : null };
}

// Moves the just-saved note to renamePath, carries the open editor's
// lock and tracking (current/lastNote/editing) across, and refreshes
// the tree. Failures (most likely a 409 collision) are reported but
// never roll back the content save that already succeeded.
async function renameOpenNote(ed, renamePath) {
  const oldPath = ed.path;
  try {
    await notesApi.moveNote(slug, oldPath, renamePath);
  } catch (e) {
    toast(`Saved, but could not rename the file: ${e.message}`, true);
    return;
  }
  clearInterval(ed.lockTimer);
  releaseLock(oldPath);
  ed.path = renamePath;
  takeLock(ed.path);
  ed.lockTimer = setInterval(() => takeLock(ed.path), 60000);
  followMove(oldPath, ed.path, false);
  if (lastNote && lastNote.path === ed.path) {
    lastNote.title = ed.baselineTitle;
    document.title = lastNote.title + " — noteroot";
  }
  ensureExpanded(parentDir(ed.path));
  await refreshTree();
  toast(`Renamed to “${ed.path}”.`);
}

async function saveNoteContent(content, manual, checkRename = manual) {
  const ed = editing;
  if (!ed) return false;
  if (ed.scratch) return Boolean(await saveScratch(content));
  clearTimeout(ed.saveTimer);
  if (content === ed.lastSaved) {
    if (manual) setSaveState("No changes.", "");
    return true;
  }
  let renamePath = null;
  let titleSynced = false;
  if (checkRename) {
    const sync = await maybeSyncTitleAndRename(ed, content);
    titleSynced = sync.content !== content;
    content = sync.content;
    renamePath = sync.renamePath;
  }
  setSaveState("Saving…", "dirty");
  // Keep the header truthful: stamp `updated` (adds a block if missing).
  const norm = normalizeNote(content, {
    path: ed.path,
    id: ed.noteId,
    created: ed.created,
    updated: ed.updated,
    touch: true,
  });
  let sent = norm.changed ? norm.content : content;
  // titleSynced must still push to the live buffer even when normalizeNote
  // itself found nothing left to touch (e.g. `updated` already matched).
  let fixed = norm.changed || titleSynced;
  if (getSetting("formatTables") !== "off") {
    const tables = formatPipeTables(sent);
    if (tables.changed) { sent = tables.content; fixed = true; }
  }
  if (getSetting("trimTrailingSpaces") !== "off") {
    const trimmed = trimTrailingSpaces(sent);
    if (trimmed.changed) { sent = trimmed.content; fixed = true; }
  }
  if (fixed) await applyFixedContent(ed, sent);
  try {
    const res = await notesApi.saveNote(slug, ed.path, sent, { baseSha: ed.baseSha });
    if (editing !== ed) return true;
    if (res.queued) {
      // Kept on this device and queued (#151): not a failure and not a
      // conflict. baseSha stays what the edit started from, so the queued
      // update and any further offline save keep guarding the same version.
      ed.lastSaved = sent;
      ed.dirty = false;
      clearPad(ed.path);
      setSaveState(SAVED_OFFLINE_TEXT, "queued");
      updateEditorStatus();
      if (renamePath) toast("Saved on this device. Rename the file once you are back online.");
      return true;
    }
    ed.baseSha = res.sha;
    ed.noteId = res.id || norm.id || ed.noteId;
    ed.lastSaved = sent;
    const meta = readFrontmatter(sent);
    ed.created = meta.created || ed.created;
    ed.updated = meta.updated || ed.updated;
    ed.dirty = false;
    clearPad(ed.path);
    setSaveState("Saved.", "ok");
    updateEditorStatus();
    setTimeout(() => refreshPluginPanels(slug), 900);
    refreshSplitRead(ed.path);
    scheduleTags();
    if (renamePath) await renameOpenNote(ed, renamePath);
    return true;
  } catch (e) {
    if (e.status === 412) {
      setSaveState("Changed elsewhere", "error");
      conflictBanner(sent);
    } else {
      setSaveState(`Save failed: ${e.message}`, "error");
      await writePad();
      // The server says the note storage went read-only: show the banner now.
      if (e.code === "storage_read_only") storageStatus.refresh();
    }
    return false;
  }
}

// Put the header fix into the live buffer without moving the caret, so
// the editor and the file agree and the next save keeps the id.
async function applyFixedContent(ed, sent) {
  if (ed.mode === "vim" && ed.editor) {
    try {
      // Restarting Vim drops keystrokes: wait for a typing pause (#287).
      ed.editor.replaceWhenIdle(sent);
    } catch (e) {
      // Vim unavailable: the file is still saved correctly below, but
      // the live buffer and the file can now disagree until the note
      // is reopened — worth knowing why if that's reported as a bug.
      console.warn("[vim] could not sync the fixed header into the live buffer", e);
    }
    return;
  }
  const ta = $("editbody");
  const range = changedRange(ta.value, sent);
  if (range) {
    ta.setRangeText(range.text, range.start, range.end, "preserve");
    updateEditorStatus();
  }
}

function conflictBanner(mine) {
  setBanner(`<div class="warn">Changed on the server.` +
    ` <button class="btn" id="cfreload">Reload (lose mine)</button>` +
    ` <button class="btn" id="cfforce">Keep mine</button></div>`);

  $("cfreload").onclick = async () => {
    const ed = editing;
    if (!ed) return;
    try {
      const src = await notesApi.getSource(slug, ed.path, undefined, { preferLocal: false });
      if (editing !== ed) return;
      await notesApi.discardLocalDraft(slug, ed.path);
      ed.baseSha = src.sha;
      ed.lastSaved = src.text;
      const meta = readFrontmatter(src.text);
      ed.noteId = meta.id || ed.noteId;
      ed.created = meta.created || ed.created;
      ed.updated = meta.updated || ed.updated;
      ed.dirty = false;
      if (ed.mode === "vim" && ed.editor) await ed.editor.replace(src.text);
      else { $("editbody").value = src.text; updateLineGutter($("editbody"), $("editgutter"), $("editmirror")); updateEditorStatus(); }
      clearPad(ed.path);
      setBanner("");
      setSaveState("", "");
    } catch (e) {
      setSaveState(`Reload failed: ${e.message}`, "error");
    }
  };

  $("cfforce").onclick = async () => {
    const ed = editing;
    if (!ed) return;
    try {
      const res = await notesApi.saveNote(slug, ed.path, mine, { baseSha: ed.baseSha, force: true });
      if (editing !== ed) return;
      ed.baseSha = res.sha;
      ed.noteId = res.id || ed.noteId;
      ed.lastSaved = mine;
      ed.dirty = false;
      clearPad(ed.path);
      setBanner("");
      setSaveState("Saved.", "ok");
      scheduleTags();
    } catch (e) {
      setSaveState(`Force save failed: ${e.message}`, "error");
    }
  };

  writePad();
}

// Tear the editor down without saving; the caller has flushed already.
function closeEditorNow() {
  const ed = editing;
  if (!ed) return;
  clearTimeout(ed.saveTimer);
  clearInterval(ed.lockTimer);
  clearTimeout(padTimer);
  if (!ed.scratch) releaseLock(ed.path, false);
  if (ed.mode === "vim" && ed.editor) ed.editor.close();
  // The vim clipboard listener lives on #vim-input (a persistent element,
  // not recreated per session): without this, each vim session would
  // leave behind a stale keydown listener that the next session's
  // remove-first guard in openVimEditor can no longer find, since it
  // only knows about the (now-replaced) `editing` object's own handler.
  if (ed.vimClipboardHandler) $("vim-input")?.removeEventListener("keydown", ed.vimClipboardHandler, { capture: true });
  editing = null;
  currentEditorMode = null;
  syncModeSwitch();
  // Back to whatever the pane was showing before: a note if one is still
  // open, the empty state if it was deleted or the notebook changed.
  setView(current && lastNote ? "read" : "empty");
  $("editbody").hidden = false;
  const undoBtn = $("undobtn");
  const redoBtn = $("redobtn");
  if (undoBtn) undoBtn.hidden = true;
  if (redoBtn) redoBtn.hidden = true;
  $("tablebtn").hidden = true;
  setBanner("");
  setSaveState("", "");
  setStatus("Read", { text: null });
}

async function closeEditor() {
  const ed = editing;
  if (!ed) return;
  closeEditorNow();
  if (lastNote && lastNote.path === ed.path) lastNote.sha = ed.baseSha;
  await refreshViewStatus();
  maybeWelcome();
}

// --- plain-text editor niceties (Tab, spell check, wrap) ---

function applyEditorPrefs() {
  const ta = $("editbody");
  ta.spellcheck = getSetting("spellcheck") === "on";
  ta.style.whiteSpace = getSetting("wrap") === "on" ? "pre-wrap" : "pre";
  ta.style.overflowWrap = getSetting("wrap") === "on" ? "break-word" : "normal";
}

function tabUnit() {
  const t = getSetting("tabKey");
  if (t === "tab") return "\t";
  if (t === "2") return "  ";
  if (t === "4") return "    ";
  return null; // "focus": leave Tab to the browser
}

// Tab indents in both plain-text editors (main and second pane).
function onTabKey(ta, active, dirty) {
  return (e) => {
    if (e.key !== "Tab" || !active()) return;
    const unit = tabUnit();
    if (!unit) return;
    e.preventDefault();
    const edit = indentEdit(ta.value, ta.selectionStart, ta.selectionEnd, unit, e.shiftKey);
    ta.setRangeText(edit.text, edit.start, edit.end, "preserve");
    ta.setSelectionRange(edit.selStart, edit.selEnd);
    dirty();
  };
}
$("editbody")?.addEventListener("keydown",
  onTabKey($("editbody"), () => editing && editing.mode === "textarea", () => markDirty()));
$("split-body")?.addEventListener("keydown",
  onTabKey($("split-body"), () => Boolean(splitSession), () => markSplitDirty()));

// A soft-tab's width, or null when Tab doesn't insert spaces (so
// Backspace has no indent to collapse).
function softTabWidth() {
  const t = getSetting("tabKey");
  return t === "2" ? 2 : t === "4" ? 4 : null;
}

// Backspace right after a soft-tab indent removes the whole indent.
function onBackspaceDedent(ta, active, dirty) {
  return (e) => {
    if (e.key !== "Backspace" || !active() || getSetting("backspaceDedent") === "off") return;
    if (ta.selectionStart !== ta.selectionEnd) return;
    const width = softTabWidth();
    if (!width) return;
    const range = softTabBackspaceRange(ta.value, ta.selectionStart, width);
    if (!range) return;
    e.preventDefault();
    ta.setRangeText("", range.start, range.end, "preserve");
    ta.setSelectionRange(range.start, range.start);
    dirty();
  };
}
$("editbody")?.addEventListener("keydown",
  onBackspaceDedent($("editbody"), () => editing && editing.mode === "textarea", () => markDirty()));
$("split-body")?.addEventListener("keydown",
  onBackspaceDedent($("split-body"), () => Boolean(splitSession), () => markSplitDirty()));

// Keep line-number gutters in sync with their textareas.
$("editbody")?.addEventListener("input",  () => updateLineGutter($("editbody"),   $("editgutter"),   $("editmirror")));
$("editbody")?.addEventListener("scroll", () => {
  if ($("editgutter")) $("editgutter").scrollTop = $("editbody").scrollTop;
  const ov = $("editbody").closest(".editor-wrap")?.querySelector(".ws-overlay");
  if (ov) { ov.scrollTop = $("editbody").scrollTop; ov.scrollLeft = $("editbody").scrollLeft; }
});
$("split-body")?.addEventListener("input",  () => updateLineGutter($("split-body"), $("splitgutter"), $("splitmirror")));
$("split-body")?.addEventListener("scroll", () => {
  if ($("splitgutter")) $("splitgutter").scrollTop = $("split-body").scrollTop;
  const ov = $("split-body").closest(".editor-wrap")?.querySelector(".ws-overlay");
  if (ov) { ov.scrollTop = $("split-body").scrollTop; ov.scrollLeft = $("split-body").scrollLeft; }
});
window.addEventListener("resize", () => {
  if ($("editbody") && !$("editbody").hidden) {
    updateLineGutter($("editbody"), $("editgutter"), $("editmirror"));
  }
  if ($("split-body") && !$("split-body").hidden) {
    updateLineGutter($("split-body"), $("splitgutter"), $("splitmirror"));
  }
});

// --- Resource Upload (stage 5) ---

// onProgress(sent, total) is only called for a file large enough to go
// up in chunks; smaller ones are a single request with nothing to report.
async function uploadResource(file, onProgress) {
  if (!slug) throw new Error("no notebook selected");
  if (file.size > MAX_UPLOAD_SIZE) {
    await infoDialog({
      title: "File too large",
      message: `"${file.name}" is ${humanSize(file.size)}, over the ${humanSize(MAX_UPLOAD_SIZE)} upload limit.`,
    });
    throw new Error(`file too large: ${humanSize(file.size)} > ${humanSize(MAX_UPLOAD_SIZE)} limit`);
  }
  const pre = await presignUpload(slug, file);
  if (pre.mode === "exists") {
    return { sha: pre.sha, filename: file.name, mime: file.type, created: false };
  }
  if (pre.mode === "s3") return pre.result;
  if (pre.mode === "error") throw new Error(pre.error);
  // More than one chunk's worth goes up resumably, so a dropped
  // connection costs a chunk rather than the whole file (#117).
  if (file.size > UPLOAD_CHUNK_SIZE) {
    return uploadChunked(slug, file, { sha: pre.sha, onProgress }, { isOnline, whenOnline });
  }
  const url = uploadURL(slug, file.name);
  const headers = { "Content-Type": file.type || "application/octet-stream" };
  // Forward the sha presignUpload already computed so the server can
  // catch a transfer corrupted in flight (#114).
  if (pre.sha) headers["X-Content-SHA256"] = pre.sha;
  const res = await fetch(url, {
    method: "POST",
    headers,
    body: file,
  });
  if (!res.ok) {
    let msg = `upload failed (${res.status})`;
    try {
      const j = await res.json();
      if (j.error) msg = j.error;
    } catch (_) { /* non-JSON error body */ }
    throw new Error(msg);
  }
  return res.json();
}

/* Line-number gutter for a plain-textarea editor. Each number is a block
   whose height matches that logical line's visual height, so numbers stay
   aligned when soft-wrap is on. A hidden mirror with the textarea's font
   and width supplies the per-line heights. */
function updateLineGutter(ta, gutter, mirror) {
  if (!ta || !gutter) return;
  const n = ta.value.split("\n").length;

  // Grow/shrink the gutter to match the line count.
  while (gutter.children.length > n) gutter.lastChild.remove();
  while (gutter.children.length < n) {
    const s = document.createElement("span");
    s.className = "ln";
    s.textContent = gutter.children.length + 1;
    gutter.append(s);
  }

  // Measuring and the whitespace overlay rebuild one node per line and
  // force layout, so a burst of keystrokes pays for them once per frame.
  let layout = gutterLayouts.get(ta);
  if (!layout) {
    layout = coalesceFrame(() => layoutLineGutter(ta, gutter, mirror));
    gutterLayouts.set(ta, layout);
  }
  layout();
}
const gutterLayouts = new WeakMap();

function layoutLineGutter(ta, gutter, mirror) {
  const lines = ta.value.split("\n");
  const n = lines.length;
  if (gutter.children.length !== n) return; // a newer edit re-synced the count and will re-lay out
  const wrap = getComputedStyle(ta).whiteSpace === "pre-wrap";

  if (wrap && mirror) {
    // Position the mirror exactly over the textarea's content box.
    const wrapEl = ta.closest(".editor-wrap");
    const wr = wrapEl.getBoundingClientRect();
    const tr = ta.getBoundingClientRect();
    mirror.style.left = `${tr.left - wr.left}px`;
    mirror.style.top = `${tr.top - wr.top}px`;
    mirror.style.width = `${ta.clientWidth}px`;
    const frag = document.createDocumentFragment();
    for (const line of lines) {
      const d = document.createElement("div");
      d.textContent = line || "\u200b";
      frag.append(d);
    }
    mirror.replaceChildren(frag);
    // Read every height before writing any, so layout runs once.
    const kids = mirror.children;
    const heights = new Array(n);
    for (let i = 0; i < n; i++) heights[i] = kids[i].offsetHeight;
    for (let i = 0; i < n; i++) gutter.children[i].style.height = `${heights[i]}px`;
  } else {
    for (const span of gutter.children) span.style.height = "";
  }

  gutter.scrollTop = ta.scrollTop;
  updateWhitespaceOverlay(ta);
}

/* Show-whitespace overlay (#100): a transparent copy of the textarea's
   text, sitting on top of it, where each run of spaces is replaced by
   a colored glyph and each line ending gets one too. The non-space runs
   are rendered in the same positions (color: transparent) purely to
   keep white-space:pre-wrap breaking lines at the same points as the
   real textarea below it, so the glyphs land exactly over real spaces. */
function updateWhitespaceOverlay(ta) {
  const overlay = ta?.closest(".editor-wrap")?.querySelector(".ws-overlay");
  if (!overlay) return;
  const showEol = getSetting("markerEol") === "on";
  const showSpace = getSetting("markerSpace") === "on";
  overlay.hidden = !showEol && !showSpace;
  if (overlay.hidden) return;

  const wrapEl = ta.closest(".editor-wrap");
  const wr = wrapEl.getBoundingClientRect();
  const tr = ta.getBoundingClientRect();
  overlay.style.left = `${tr.left - wr.left}px`;
  overlay.style.top = `${tr.top - wr.top}px`;
  overlay.style.width = `${ta.clientWidth}px`;
  overlay.style.height = `${ta.clientHeight}px`;
  overlay.style.whiteSpace = getComputedStyle(ta).whiteSpace;

  const spaceChar = getSetting("spaceChar") || "\u00b7";
  const spaceColor = getSetting("spaceColor");
  const eolChar = getSetting("eolChar") || "\u00b0";
  const eolColor = getSetting("eolColor");
  const lines = ta.value.split("\n");
  const frag = document.createDocumentFragment();
  lines.forEach((line, i) => {
    for (const run of splitLineForWhitespace(line)) {
      const span = document.createElement("span");
      span.textContent = run.space && showSpace ? spaceChar.repeat(run.text.length) : run.text;
      span.style.color = run.space && showSpace ? spaceColor : "transparent";
      frag.append(span);
    }
    if (i < lines.length - 1) {
      const eol = document.createElement("span");
      eol.textContent = showEol ? eolChar : "";
      eol.style.color = eolColor;
      frag.append(eol, "\n");
    }
  });
  overlay.replaceChildren(frag);
  overlay.scrollTop = ta.scrollTop;
  overlay.scrollLeft = ta.scrollLeft;
}

function insertAtCursor(text) {
  const ta = $("editbody");
  const at = bodyInsert(ta.value, ta.selectionStart, ta.selectionEnd, text);
  ta.value = ta.value.slice(0, at.start) + at.text + ta.value.slice(at.end);
  const pos = at.start + at.text.length;
  ta.selectionStart = ta.selectionEnd = pos;
  ta.focus();
}

async function insertIntoEditor(text) {
  if (!editing) return;
  if (editing.mode === "textarea") {
    insertAtCursor(text);
    markDirty();
  } else if (editing.mode === "vim" && editing.editor) {
    const ok = await editing.editor.insert(text);
    if (ok) {
      markDirty();
    } else {
      setBanner(`<div class="warn">Vim would not take the insert.` +
        ` Paste it yourself: <code>${esc(text)}</code></div>`);
    }
  }
}

// Slink is configured per-server, but routing *this user's* pastes
// through it is opt-out: Settings → Integrations → "Use Slink for
// image uploads" (default on, to keep existing deployments' behaviour
// unchanged).
function wantsSlinkForImages() {
  return getSetting('useSlinkForImages') !== 'off';
}

// Same opt-out shape for Karakeep's paste-to-archive behaviour.
function wantsKarakeepForUrls() {
  return getSetting('useKarakeepForUrls') !== 'off';
}

// Gate for features that depend on an integration (#197): true when it is
// configured, wanted and healthy. A configured, wanted integration whose
// check failed is logged and explained, and the caller falls back.
function useIntegration(integ, name, wanted, feature) {
  if (!integ[name] || !wanted) return false;
  if (isIntegrationUsable(integ, name)) return true;
  toast(logIntegrationBlocked(name, feature), true);
  return false;
}

async function handleFileUpload(file) {
  if (!editing) return;
  setSaveState(`Uploading ${file.name}…`, "dirty");
  try {
    const integ = await fetchIntegrationStatus();
    if (useIntegration(integ, 'slink', wantsSlinkForImages() && file.type.startsWith('image/'), 'Slink upload')) {
      const hostedUrl = await slinkUpload(file);
      const label = file.name.replace(/([\\[\]()])/g, '\\$1');
      await insertIntoEditor(`![${label}](${hostedUrl})`);
      markDirty();
      setSaveState(`Uploaded ${file.name} via Slink`, "dirty");
      return;
    }
    const res = await uploadResource(file, (sent, total) => {
      setSaveState(uploadProgressText(file.name, sent, total), "dirty");
    });
    if (!res || !/^[a-f0-9]{64}$/.test(res.sha || "")) {
      throw new Error("upload returned no content hash");
    }
    // Embed at the cursor: a markdown image for pictures (so it renders
    // inline), a markdown link for everything else — the server turns
    // video/audio/PDF links into players. This is the only way media
    // becomes visible in the reader.
    const md = markdownFor(slug, res);
    await insertIntoEditor(md);
    // Dirty after inserting: markDirty() writes "Editing…", so the upload
    // result has to come last or the user would never see it.
    markDirty();
    setSaveState(res.created
      ? `Uploaded ${file.name} (${res.sha.slice(0, 8)}…)`
      : `${file.name} already uploaded (dedup)`, "dirty");
  } catch (e) {
    setSaveState(`Upload failed: ${e.message}`, "error");
  }
}

async function handleSplitFileUpload(file) {
  if (!splitSession) return;
  setSplitSaveState(`Uploading ${file.name}…`, "dirty");
  try {
    const integ = await fetchIntegrationStatus();
    if (useIntegration(integ, 'slink', wantsSlinkForImages() && file.type.startsWith('image/'), 'Slink upload')) {
      const hostedUrl = await slinkUpload(file);
      const label = file.name.replace(/([\\[\]()])/g, '\\$1');
      insertIntoSplitEditor(`![${label}](${hostedUrl})`);
      setSplitSaveState(`Uploaded ${file.name} via Slink`, "dirty");
      return;
    }
    const res = await uploadResource(file, (sent, total) => {
      setSplitSaveState(uploadProgressText(file.name, sent, total), "dirty");
    });
    if (!res || !/^[a-f0-9]{64}$/.test(res.sha || "")) {
      throw new Error("upload returned no content hash");
    }
    insertIntoSplitEditor(markdownFor(slug, res));
    setSplitSaveState(res.created
      ? `Uploaded ${file.name} (${res.sha.slice(0, 8)}…)`
      : `${file.name} already uploaded (dedup)`, "dirty");
  } catch (e) {
    setSplitSaveState(`Upload failed: ${e.message}`, "error");
  }
}

/**
 * Rename a File to the source filename recovered from paste/drop HTML
 * when the browser only gave it a generic placeholder name (#111) —
 * e.g. copying/dragging an <img> from a web page hands over raw pixel
 * data named "image.png" alongside HTML that still has the real src.
 */
function withResolvedName(file, html) {
  const resolved = resolveAttachmentFilename(file.name, html);
  if (resolved === file.name) return file;
  try {
    return new File([file], resolved, { type: file.type, lastModified: file.lastModified });
  } catch (_) {
    return file;
  }
}

/** Pull image files out of a clipboard event, or [] if there are none. */
function clipboardImages(e) {
  const items = e.clipboardData?.items;
  if (!items) return [];
  const html = e.clipboardData?.getData ? e.clipboardData.getData("text/html") : "";
  const out = [];
  for (const item of items) {
    if (item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file) out.push(withResolvedName(file, html));
    }
  }
  return out;
}

/** Handle paste events: images + rich text (HTML → Markdown) + URL archiving. */
async function handlePaste(e, editorEl) {
  if (!editing) return;
  // Decided before the first await: a paste the browser is left to do
  // cannot be cancelled afterwards.
  const plain = getPlainText(e.clipboardData);
  const decision = decidePaste({ files: clipboardImages(e), html: getHtml(e.clipboardData), plain });
  if (decision.kind === "images") {
    e.preventDefault();
    for (const file of decision.files) handleFileUpload(file);
    return;
  }
  if (decision.kind === "markdown") {
    e.preventDefault();
    await insertIntoEditor(decision.text);
    return;
  }
  // Plain text: the browser inserts it. Karakeep: archive plain-text HTTP URLs in the background.
  if (isHttpUrl(plain)) {
    const integ = await fetchIntegrationStatus();
    if (useIntegration(integ, 'karakeep', wantsKarakeepForUrls(), 'URL archiving')) {
      karakeepArchive(plain).then(async (archiveUrl) => {
        await insertIntoEditor(` ([archived](${archiveUrl}))`);
        markDirty();
      }).catch(() => { /* archive failure is non-fatal */ });
    }
  }
}

// Drag-and-drop onto the editor uploads and embeds; paste does the same
// for clipboard images.
function setupEditorDropZone() {
  const editorEl = $("editor");
  editorEl.addEventListener("dragover", (e) => {
    if (!editing) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    editorEl.classList.add("drag-over");
  });
  editorEl.addEventListener("dragleave", (e) => {
    if (e.target === editorEl) editorEl.classList.remove("drag-over");
  });
  editorEl.addEventListener("drop", (e) => {
    if (!editing) return;
    e.preventDefault();
    editorEl.classList.remove("drag-over");
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;
    const html = e.dataTransfer?.getData ? e.dataTransfer.getData("text/html") : "";
    for (const file of files) handleFileUpload(withResolvedName(file, html));
  });
  editorEl.addEventListener("paste", (e) => handlePaste(e, editorEl));
}

setupEditorDropZone();

// Paste an image into the second pane's editor: upload and embed it there.
function setupSplitPasteZone() {
  const pane = $("split-pane");
  if (!pane) return;
  pane.addEventListener("paste", async (e) => {
    if (!splitSession) return;
    // Only the split textarea, not the main editor that may also be open.
    if (e.target !== $("split-body")) return;
    const plain = getPlainText(e.clipboardData);
    const decision = decidePaste({ files: clipboardImages(e), html: getHtml(e.clipboardData), plain });
    if (decision.kind === "images") {
      e.preventDefault();
      for (const file of decision.files) handleSplitFileUpload(file);
      return;
    }
    if (decision.kind === "markdown") {
      e.preventDefault();
      await insertIntoSplitEditor(decision.text);
      return;
    }
    // Plain text: the browser inserts it. Karakeep: archive plain-text HTTP URLs in the background.
    if (isHttpUrl(plain)) {
      const integ = await fetchIntegrationStatus();
      if (useIntegration(integ, 'karakeep', wantsKarakeepForUrls(), 'URL archiving')) {
        karakeepArchive(plain).then(async (archiveUrl) => {
          await insertIntoSplitEditor(` ([archived](${archiveUrl}))`);
        }).catch(() => { /* archive failure is non-fatal */ });
      }
    }
  });
}

setupSplitPasteZone();

// --- attach menu (editor toolbar) ---

// Dialogs steal DOM focus; in vim mode the keyboard only reaches the
// editor through #vim-input, so put it back after inserting.
function refocusVim() {
  if (editing?.mode === "vim") $("vim-input")?.focus();
}

async function attachUrlDialog() {
  const values = await formDialog({
    title: "Insert link",
    fields: [
      { label: "Address", name: "url", type: "text", placeholder: "https://… or a relative path", hint: "http, https, mailto or a path inside the app." },
      { label: "Text", name: "text", type: "text", placeholder: "Link text (optional)" },
    ],
    preview: (v) => (v.url?.trim() ? buildLinkMarkdown(v.url, v.text) : ""),
    validate: (v) => {
      const url = (v.url || "").trim();
      if (!url) return "Enter an address.";
      if (!isValidLinkUrl(url)) return "Links must use http, https or mailto — or be a relative path.";
      return null;
    },
    okLabel: "Insert",
  });
  if (!values || !editing) return;
  await insertIntoEditor(buildLinkMarkdown(values.url, values.text));
  refocusVim();
}

async function attachNoteDialog() {
  const paths = collectNotePaths(treeData);
  if (paths.length === 0) {
    toast("This notebook has no notes yet.", true);
    return;
  }
  const list = document.createElement("div");
  list.className = "attach-note-list";
  const dialog = formDialog({
    title: "Link to note",
    message: "Links resolve inside this notebook only.",
    extra: list,
    fields: [
      { label: "Note", name: "target", type: "text", placeholder: "Type a path or pick below", hint: "Full path, path without .md, or a unique name." },
      { label: "Text (optional)", name: "label", type: "text", placeholder: "Shown instead of the note name" },
    ],
    preview: (v) => {
      const resolved = resolveNotePath(paths, v.target);
      return resolved ? buildNoteLinkMarkdown(resolved, v.label) || "" : "";
    },
    validate: (v) => {
      const resolved = resolveNotePath(paths, v.target);
      if (!resolved) return "No single note matches that.";
      v.target = resolved; // canonicalise so the insert uses the real path
      const md = buildNoteLinkMarkdown(resolved, v.label);
      if (!md) return "That label cannot be used in a wikilink (avoid [ ] | and line breaks).";
      return null;
    },
    okLabel: "Insert",
    wide: true,
  });
  // formDialog builds its DOM synchronously; wire the picker to its
  // target field (which doubles as the filter) right away. Rows are
  // rebuilt per keystroke so matches past the cap still appear.
  const target = list.parentElement?.querySelector('[name="target"]');
  const pick = (path) => {
    if (!target) return;
    target.value = path;
    // Programmatic .value sets fire no event; fake one so the preview
    // and the filter see the chosen path.
    target.dispatchEvent(new Event('input', { bubbles: true }));
    target.focus();
  };
  const applyFilter = () => {
    const q = target ? target.value : "";
    list.replaceChildren(...filterNotePaths(paths, q).slice(0, 60).map((p) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "attach-note-item";
      b.textContent = p;
      b.addEventListener("click", () => pick(p));
      return b;
    }));
  };
  target?.addEventListener("input", applyFilter);
  applyFilter();
  const values = await dialog;
  if (!values || !editing) return;
  const md = buildNoteLinkMarkdown(values.target, values.label);
  if (md) await insertIntoEditor(md);
  refocusVim();
}

$("attachbtn")?.addEventListener("click", (e) => {
  if (!editing) return;
  const r = e.currentTarget.getBoundingClientRect();
  showMenu(r.left, Math.min(r.bottom + 4, window.innerHeight - 160), [
    { label: "Upload file…", onSelect: () => $("attach-file")?.click() },
    { label: "Attach existing resource…", onSelect: () => openAttachmentsModal() },
    { label: "Insert link (URL)…", onSelect: () => attachUrlDialog() },
    { label: "Link to note…", onSelect: () => attachNoteDialog() },
  ]);
});

// Table menu (#86): acts on the pipe table under the plain editor's cursor;
// "Edit table…" opens the grid aid, which also works in Vim.
async function openTableAid() {
  if (!editing) return;
  const ta = $("editbody");
  let text;
  try {
    text = await readEditorContent();
  } catch {
    return;
  }
  const cursorLine = editing.mode === "textarea" ? cursorLineCol(text, ta.selectionStart).line : null;
  const res = await editTableAid(text, { cursorLine });
  if (!res || !editing) return;
  if (res.error) { toast(res.error, true); return; }
  if (editing.mode === "textarea") {
    replaceText(ta, res.content);
    markDirty();
    updateLineGutter(ta, $("editgutter"), $("editmirror"));
  } else if (editing.editor) {
    try {
      await editing.editor.replace(res.content);
      markDirty();
      toast("Table updated; Vim restarted on the edited note.");
    } catch (e) {
      toast(e.message, true);
    }
  }
}

$("tablebtn")?.addEventListener("click", (e) => {
  if (!editing) return;
  const r = e.currentTarget.getBoundingClientRect();
  const aid = { label: "Edit table…", onSelect: () => openTableAid() };
  let items = [aid];
  if (editing.mode === "textarea") {
    const ta = $("editbody");
    const pos = ta.selectionStart;
    items = [
      ...tableMenuItems(ta.value, pos, (op) => {
        ta.setSelectionRange(pos, pos);
        const res = applyTableEdit(ta, op, { onChange: () => { markDirty(); updateLineGutter(ta, $("editgutter"), $("editmirror")); } });
        if (!res.ok) toast(res.error, true);
      }),
      { separator: true },
      aid,
    ];
  }
  showMenu(r.left, Math.min(r.bottom + 4, window.innerHeight - 280), items);
});

$("attach-file")?.addEventListener("change", (e) => {
  const files = [...(e.target.files || [])];
  e.target.value = "";
  for (const file of files) handleFileUpload(file);
});

for (const ev of ["keyup", "click", "select", "focus"]) {
  $("editbody")?.addEventListener(ev, updateEditorStatus);
}
document.addEventListener("selectionchange", () => {
  if (document.activeElement === $("editbody")) updateEditorStatus();
});

$("editbtn")?.addEventListener("click", openEditor);
$("savebtn")?.addEventListener("click", () => saveNote(true));

// --- editor clipboard: Copy / Paste toolbar buttons ---
// Copy: selected text if a selection exists, otherwise the whole buffer.
$("edit-copybtn")?.addEventListener("click", async () => {
  if (!editing) return;
  if (editing.mode === "textarea") {
    const ta = $("editbody");
    const sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
    const ok = await copyText(sel || ta.value);
    toast(ok ? (sel ? "Selection copied." : "Note copied.") : "Could not reach the clipboard.", !ok);
  } else if (editing.mode === "vim" && editing.editor) {
    const btn = $("edit-copybtn");
    btn.disabled = true;
    try {
      const content = await editing.editor.getContent();
      const ok = await copyText(content);
      toast(ok ? "Note copied (whole buffer)." : "Could not reach the clipboard.", !ok);
    } catch (e) {
      toast(e.message, true);
    } finally {
      btn.disabled = false;
    }
  }
});

/**
 * The clipboard as the paste event would see it: {files, html, plain}.
 * Typed reading (images, HTML) first; where the browser lacks or refuses
 * it, plain text only.
 */
async function readClipboardForPaste() {
  if (navigator.clipboard?.read) {
    try {
      const out = { files: [], html: "", plain: "" };
      for (const item of await navigator.clipboard.read()) {
        for (const type of item.types) {
          if (type === "text/html") out.html = await (await item.getType(type)).text();
          else if (type === "text/plain") out.plain = await (await item.getType(type)).text();
          else if (type.startsWith("image/")) {
            const blob = await item.getType(type);
            out.files.push(new File([blob], `image.${type.slice(6).replace(/\+.*/, "")}`, { type }));
          }
        }
      }
      out.files = out.files.map((f) => withResolvedName(f, out.html));
      if (out.files.length || out.html || out.plain) return out;
    } catch (e) {
      console.debug("[paste] typed clipboard read failed; using plain text", e);
    }
  }
  return { files: [], html: "", plain: await navigator.clipboard.readText() };
}

// Paste: like the paste event: images are uploaded, rich text becomes
// Markdown, plain text goes in as it is (#286).
$("edit-pastebtn")?.addEventListener("click", async () => {
  if (!editing) return;
  const btn = $("edit-pastebtn");
  btn.disabled = true;
  try {
    const decision = decidePaste(await readClipboardForPaste());
    if (decision.kind === "none") { toast("Clipboard is empty."); return; }
    if (decision.kind === "images") {
      for (const file of decision.files) await handleFileUpload(file);
    } else {
      await insertIntoEditor(decision.text);
    }
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
  }
});
/** Save the open editor and return to the rendered note. */
async function saveAndCloseEditor() {
  // Path is read after the flush, not before: a confirmed rename
  // during it changes editing.path, and closing should reopen
  // wherever the note actually ended up.
  const ok = await flushEditor(true);
  if (!ok && editing?.scratch) return; // Save cancelled: the scratchpad stays open
  // A failed save (storage read-only, a conflict, the network) keeps the
  // editor and what was typed (#282); only a Vim that already quit cannot
  // stay: its text is in the draft pad, offered when the note is reopened.
  if (!ok && editing && !(editing.mode === "vim" && !editing.editor?.running)) return;
  const saved = scratchSavedPath;
  scratchSavedPath = null;
  const path = saved || (editing && editing.path);
  await closeEditor();
  if (path && slug) await openNote(path, null);
}

$("closebtn")?.addEventListener("click", () => saveAndCloseEditor());

window.addEventListener("pagehide", () => {
  if (editing) {
    writePad();
    if (!editing.scratch) releaseLock(editing.path, true);
  }
});

// --- keyboard shortcuts (single source of truth: lib/help.js) ---

window.addEventListener("keydown", (e) => {
  const typing = isTypingTarget(e.target) || (editing != null);
  const action = shortcutFor(e, { typing, bindings: getKeybindings() });
  if (!action) return;
  if (action === "save") {
    if (editing) {
      e.preventDefault();
      saveNote(true);
    }
    return;
  }
  if (action === "help") {
    e.preventDefault();
    openHelp();
    return;
  }
  if (action === "search") {
    e.preventDefault();
    openSearchBar();
    return;
  }
  if (action === "edit") {
    if (current) { e.preventDefault(); openEditor(); }
    return;
  }
  if (action === "new-note") {
    if (slug) { e.preventDefault(); actionNewScratch(); }
    return;
  }
  if (action === "new-note-named") {
    if (slug) { e.preventDefault(); actionNewNote(); }
    return;
  }
  if (action === "refresh-note") {
    if (current && !editing) { e.preventDefault(); openNote(current, null); }
    return;
  }
  if (action === "daily-note") {
    if (slug) { e.preventDefault(); actionTodaysNote(); }
    return;
  }
  if (action === "new-folder") {
    if (slug) { e.preventDefault(); actionNewFolder(); }
    return;
  }
  if (action === "undo") {
    if (editing && editing.mode === "textarea") {
      e.preventDefault();
      const ta = $("editbody");
      if (ta) { ta.focus(); document.execCommand("undo"); updateUndoRedoButtons(); }
    }
    return;
  }
  if (action === "redo") {
    if (editing && editing.mode === "textarea") {
      e.preventDefault();
      const ta = $("editbody");
      if (ta) { ta.focus(); document.execCommand("redo"); updateUndoRedoButtons(); }
    }
    return;
  }
  if (action === "trash") {
    if (slug) { e.preventDefault(); revealTrashSection(); }
    return;
  }
  if (action === "settings") {
    e.preventDefault(); openSettingsModal();
    return;
  }
  if (action === "toggle-split") {
    if (slug) { e.preventDefault(); toggleSplit(); }
    return;
  }
  if (action === "switch-focus") {
    // Reading only, and never over a dialog, menu or popup: Tab keeps its
    // normal meaning there (#10).
    if (editing || document.querySelector(".modal:not([hidden]), .ctx-menu, #search-popup:not([hidden])")) return;
    const target = focusSwitchTarget(document.activeElement, { sidebar: $("sidebar"), note: $("note"), hasNote: Boolean(current) });
    if (!target) return;
    e.preventDefault();
    if (target === "note") focusNotePane();
    else { ensureSidebarVisible(); sidebarNav?.focusSidebar(); }
    return;
  }
  if (action === "focus-sidebar") {
    e.preventDefault();
    q("#tree")?.querySelector("button, a, [tabindex]")?.focus();
    return;
  }
  if (action === "toggle-sidebar") {
    e.preventDefault();
    if (isPhone()) setDrawer(!document.body.classList.contains("tree-open"));
    else { togglePlacement(); syncPlacementUI(); }
  }
});

// Arrow-key navigation inside the sidebar (#185) and the Tab switch (#10).
function focusNotePane() {
  $("note")?.focus({ preventScroll: true });
}

const sidebarNav = $("sidebar") ? initSidebarNav($("sidebar")) : null;

// Show the sidebar when it is tucked away (hidden placement, closed drawer).
function ensureSidebarVisible() {
  if (isPhone()) {
    if (!document.body.classList.contains("tree-open")) setDrawer(true);
  } else if (document.body.dataset.tree === "hidden") {
    togglePlacement();
    syncPlacementUI();
  }
}

// --- reader navigation: j/k step through notes (vim-style) ---

function navigateNotes(delta) {
  if (!slug || !treeData) return false;
  const paths = collectNotePaths(treeData);
  const from = current || getHomepage(slug);
  const target = adjacentNote(paths, from, delta)
    || (delta < 0 ? paths[paths.length - 1] : paths[0]);
  if (!target || target === from) return false;
  openNote(target, null);
  return true;
}

// --- toast ---

let toastTimer = 0;
function toast(msg, isError = false) {
  const t = $("toast");
  t.textContent = msg;
  t.className = isError ? "toast error" : "toast";
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, isError ? 6000 : 3000);
}

// --- note / folder CRUD ---

function isPhone() {
  return window.matchMedia("(max-width: 720px)").matches;
}

function contextDir() {
  if (selectedFolder !== null) return selectedFolder;
  return current ? parentDir(current) : "";
}

function revealPath(path) {
  let changed = false;
  for (const dir of ancestors(path)) {
    if (collapsed.has(dir)) {
      collapsed = setCollapsed(slug, dir, false);
      changed = true;
    }
  }
  if (changed) drawTree();
}

function ensureExpanded(dir) {
  if (!dir) return;
  for (const d of ancestors(`${dir}/x`)) {
    if (collapsed.has(d)) collapsed = setCollapsed(slug, d, false);
  }
}

function editorBlocks(path, isDir) {
  if (!editing) return false;
  const hit = isDir ? isWithin(editing.path, path) : editing.path === path;
  if (hit) toast("Close the editor on this note first.", true);
  return hit;
}

function followMove(from, to, isDir) {
  if (current && (isDir ? isWithin(current, from) : current === from)) {
    current = isDir ? to + current.slice(from.length) : to;
    if (lastNote) lastNote.path = current;
    if (editing) editing.path = current;
  }
}

// Back to "nothing open": the note, a trashed note or the trash
// overview leaves the pane. Never called while editing. When the
// notebook has a homepage it takes over instead of the empty state.
function closeNote() {
  current = null;
  lastNote = null;
  openSeq += 1;
  document.title = "noteroot";
  document.querySelectorAll("#tree .node.active")
    .forEach((n) => n.classList.remove("active"));
  showNoSelection();
  setStatus("Read", { text: null });
  openHomepage().catch((e) => console.warn(`[homepage] could not open the configured homepage for "${slug}"`, e));
}

function clearViewIfGone(path, isDir) {
  if (current && (isDir ? isWithin(current, path) : current === path)) closeNote();
}

async function guarded(fn) {
  try {
    await fn();
  } catch (e) {
    console.error("[ui] action failed", { status: e.status, message: e.message });
    toast(e.status === 412 ? "That name already exists." : e.message, true);
  }
}

// --- scratchpad (#22): a new note that exists only in the editor until saved ---

let scratchSavedPath = null; // set when leaving saved the scratchpad as a note

async function actionNewScratch(dir = contextDir()) {
  if (!slug) { toast("Create or import a notebook first.", true); return; }
  if (editing?.scratch) { $("editbody")?.focus(); return; }
  if (editing) {
    const left = editing.path;
    if (!(await flushEditor())) toast(`Could not save “${left}”; your changes are kept as a draft in this browser.`, true);
    closeEditorNow();
  }
  editing = {
    path: SCRATCH_PATH, scratch: true, folder: dir || "", mode: "textarea", editor: null,
    baseSha: "", lastSaved: "", dirty: false, noteId: "", created: "", updated: "",
    baselineTitle: "", baselineH1: "", saveTimer: 0, lockTimer: 0,
  };
  currentEditorMode = "textarea";
  setView("edit");
  setSaveState("", "");
  $("lockstate").textContent = "Scratchpad: not saved yet";
  setBanner("");
  openTextareaEditor(SCRATCH_START);
  const ta = $("editbody");
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
}

/** Once the word-count setting is reached, offer to save the scratchpad: once per scratchpad. */
async function maybeOfferScratchSave() {
  const ed = editing;
  if (!ed?.scratch || ed.offered || ed.prompting) return;
  const text = $("editbody").value;
  if (!thresholdReached(text, getSetting("scratchMinWords"))) return;
  ed.offered = true;
  ed.prompting = true;
  try { await saveScratch(text); } finally { ed.prompting = false; }
}

/** Leaving the scratchpad: drop it when empty, else ask Save or Discard. True when it is resolved. */
async function flushScratch() {
  const ed = editing;
  if (!ed?.scratch || ed.prompting) return false;
  const content = await readEditorContent();
  if (scratchIsEmpty(content)) {
    clearPad(SCRATCH_PATH);
    closeEditorNow();
    return true;
  }
  ed.prompting = true;
  const save = await formDialog({
    title: "Save this scratchpad?",
    message: "It is not saved yet. Save it as a note, or discard it.",
    okLabel: "Save…",
    cancelLabel: "Discard",
  });
  ed.prompting = false;
  if (!save) {
    clearPad(SCRATCH_PATH);
    closeEditorNow();
    return true;
  }
  const path = await saveScratch(content, { reopen: false });
  if (path) scratchSavedPath = path;
  return Boolean(path);
}

/**
 * Save the scratchpad as a normal note: ask for a name (prefilled from its
 * H1) and folder, create it, then continue on the note. Returns the new
 * path, or null when cancelled or refused (the scratchpad stays open).
 */
async function saveScratch(content, { reopen = true } = {}) {
  const ed = editing;
  if (!ed?.scratch) return null;
  if (scratchIsEmpty(content)) { toast("Nothing to save yet.", true); return null; }
  const heading = scratchTitle(content);
  const folders = treeData ? folderChoices(treeData) : [{ value: "", label: "Notebook root", depth: 0 }];
  const r = await formDialog({
    title: "Save as a note",
    message: heading ? "The note is named after its first heading." : "Give the note a name. It becomes the heading and the file name.",
    fields: [
      { name: "name", label: "Name", value: scratchFileName(heading), placeholder: "ideas/todo", hint: "Subfolders are created as needed; .md is added for you." },
      { name: "folder", label: "Folder", type: "select", options: folders, value: ed.folder || "" },
    ],
    okLabel: "Save",
    validate: (v) => { const c = resolveChild(v.folder || "", v.name, { asNote: true }); return c.ok ? null : c.error; },
  });
  if (!r) return null;
  const { path } = resolveChild(r.folder || "", r.name, { asNote: true });
  const title = heading || baseName(path).replace(/\.md$/i, "");
  try {
    await notesApi.createNote(slug, path, scratchNoteContent(content, title));
  } catch (e) {
    toast(e.status === 409 ? `“${path}” already exists; pick another name.` : e.message, true);
    return null;
  }
  clearPad(SCRATCH_PATH);
  closeEditorNow();
  ensureExpanded(parentDir(path));
  await refreshTree();
  if (reopen) {
    await openNote(path, null);
    if (lastNote && lastNote.path === path) await openEditor();
  }
  return path;
}

async function actionNewNote(dir = contextDir()) {
  if (!slug) { toast("Create or import a notebook first.", true); return; }
  const folders = treeData ? folderChoices(treeData) : [{ value: "", label: "Notebook root", depth: 0 }];
  const r = await formDialog({
    title: "New note",
    message: dir ? `Default folder: “${dir}”.` : "At the notebook root.",
    fields: [
      { name: "name", label: "Name", placeholder: "ideas/todo", hint: "Subfolders are created as needed; .md is added for you." },
      { name: "folder", label: "Folder", type: "select", options: folders, value: dir || "" },
    ],
    okLabel: "Create",
    validate: (v) => { const c = resolveChild(v.folder || "", v.name, { asNote: true }); return c.ok ? null : c.error; },
  });
  if (!r) return;
  await guarded(async () => {
    const { path } = resolveChild(r.folder || "", r.name, { asNote: true });
    await notesApi.createNote(slug, path, newNoteContent(path));
    ensureExpanded(parentDir(path));
    await refreshTree();
    await openNote(path, null);
    if (lastNote && lastNote.path === path) await openEditor();
  });
}

/** Open a template picker, then create a new note from the selected template. */
async function actionNewNoteFromTemplate(dir = contextDir()) {
  if (!slug) return;
  const { getTemplates, getDefaultTemplate } = await import('/lib/prefs.js');
  const { applyTemplate, defaultNoteContent } = await import('/lib/templates.js');
  const { resolveChild } = await import('/lib/tree.js');

  const templates = getTemplates(slug);
  if (Object.keys(templates).length === 0) {
    toast("No templates yet. Create one in Settings → Templates.", true);
    return;
  }

  const defaultT = getDefaultTemplate(slug);
  const items = Object.entries(templates).map(([name, t]) => ({
    name,
    label: name + (t.isDefault ? ' (default)' : ''),
    content: t.content,
  }));

  const r = await formDialog({
    title: "New note from template",
    message: dir ? `In folder “${dir}”.` : "At the notebook root.",
    fields: [
      { name: "name", label: "Name", placeholder: "meeting-notes", hint: "Subfolders are created as needed; .md is added for you." },
      { name: "template", label: "Template", type: "select", options: items.map((t) => t.name), value: defaultT?.name || items[0]?.name },
    ],
    okLabel: "Create",
    validate: (v) => {
      if (!v.name) return "Please enter a name.";
      const c = resolveChild(dir, v.name, { asNote: true });
      return c.ok ? null : c.error;
    },
  });
  if (!r) return;

  const template = templates[r.template];
  const { path } = resolveChild(dir, r.name, { asNote: true });
  const title = path.split('/').pop()?.replace(/\.md$/i, '') || 'Untitled';
  const folder = parentDir(path);
  const content = applyTemplate(template, { title, path, folder });

  await guarded(async () => {
    await notesApi.createNote(slug, path, content);
    ensureExpanded(folder);
    await refreshTree();
    await openNote(path, null);
    if (lastNote && lastNote.path === path) await openEditor();
  });
}

// Frontmatter + body for a new note built from a URL: id/created/updated
// come from normalizeNote (same as every other note), title and url are
// given directly so normalizeNote only fills in what's missing. The URL
// itself lives only in frontmatter (the note panel's Source link reads
// it from there) — the body carries no reference line, since the url:
// field is already the one place to find it.
function urlNoteContent(url, title) {
  const draft = [
    "---",
    `title: ${yamlString(title)}`,
    `url: ${yamlString(url)}`,
    "---",
    "",
    `# ${title}`,
    "",
  ].join("\n");
  return normalizeNote(draft, {}).content;
}

/** Prompt for a URL (and, with Karakeep configured, whether to archive
 * it) and create a note referencing it via frontmatter `url:`. */
async function actionNewNoteFromUrl(dir = contextDir()) {
  if (!slug) { toast("Create or import a notebook first.", true); return; }
  const integ = await fetchIntegrationStatus();
  const folders = treeData ? folderChoices(treeData) : [{ value: "", label: "Notebook root", depth: 0 }];
  const fields = [
    { name: "url", label: "URL", placeholder: "https://example.com/article" },
    { name: "name", label: "Note name", placeholder: "article-title", hint: "Subfolders are created as needed; .md is added for you." },
    { name: "folder", label: "Folder", type: "select", options: folders, value: dir || "" },
  ];
  if (isIntegrationUsable(integ, "karakeep")) {
    fields.push({ name: "archive", label: "Archive this page via Karakeep", type: "checkbox", value: wantsKarakeepForUrls() });
  }
  const r = await formDialog({
    title: "New note from URL",
    message: dir ? `In folder “${dir}”.` : "At the notebook root.",
    fields,
    okLabel: "Create",
    validate: (v) => {
      if (!isHttpUrl(v.url)) return "Enter a valid http(s) URL.";
      if (!v.name) return "Please enter a name.";
      const c = resolveChild(dir, v.name, { asNote: true });
      return c.ok ? null : c.error;
    },
  });
  if (!r) return;

  await guarded(async () => {
    const { path } = resolveChild(dir, r.name, { asNote: true });
    const title = displayName(path, false);
    if (r.archive) {
      // Best-effort and fire-and-forget: archiving on Karakeep's side
      // doesn't touch the note, so a failure here never blocks creating it.
      karakeepArchive(r.url).catch((e) => console.warn(`[karakeep] archive request failed for ${r.url}`, e));
    }
    await notesApi.createNote(slug, path, urlNoteContent(r.url, title));
    ensureExpanded(parentDir(path));
    await refreshTree();
    await openNote(path, null);
    if (lastNote && lastNote.path === path) await openEditor();
  });
}

/** Set, change or clear a note's `url:` frontmatter field. */
async function actionSetSourceUrl(node) {
  if (editorBlocks(node.path, node.isDir)) return;
  const src = await notesApi.getSource(slug, node.path);
  const currentUrl = readFrontmatter(src.text).url;
  const r = await formDialog({
    title: "Set source URL",
    message: "Shown in the note panel as a reference link. Leave empty to remove it.",
    fields: [{ name: "url", label: "URL", value: currentUrl, placeholder: "https://example.com/article" }],
    okLabel: "Save",
    validate: (v) => (!v.url || isHttpUrl(v.url) ? null : "Enter a valid http(s) URL, or leave it empty to remove."),
  });
  if (!r) return;
  const next = r.url.trim();
  if (next === currentUrl) return;
  await guarded(async () => {
    const content = next ? setFrontmatterField(src.text, "url", next) : removeFrontmatterField(src.text, "url");
    const saved = await notesApi.saveNote(slug, node.path, content, { baseSha: src.sha });
    if (current === node.path) await openNote(node.path, null);
    if (saved.queued) toast(`${next ? "Source URL set" : "Source URL removed"}. ${SAVED_OFFLINE_TEXT}.`);
    else toast(next ? "Source URL set." : "Source URL removed.");
  });
}

async function actionNewFolder(dir = contextDir()) {
  if (!slug) { toast("Create or import a notebook first.", true); return; }
  // Same picker as New note (#113): dir is only the default, not the
  // only option — a different destination can be picked right in the
  // dialog instead of having to find "New folder here" on that folder.
  const folders = treeData ? folderChoices(treeData) : [{ value: "", label: "Notebook root", depth: 0 }];
  const r = await formDialog({
    title: "New folder",
    message: dir ? `Default folder: “${dir}”.` : "At the notebook root.",
    fields: [
      { name: "name", label: "Name", placeholder: "projects" },
      { name: "folder", label: "Folder", type: "select", options: folders, value: dir || "" },
    ],
    okLabel: "Create",
    preview: (v) => {
      const c = resolveChild(v.folder || "", v.name);
      return c.ok ? c.path : "";
    },
    validate: (v) => { const c = resolveChild(v.folder || "", v.name); return c.ok ? null : c.error; },
  });
  if (!r) return;
  await guarded(async () => {
    const { path } = resolveChild(r.folder || "", r.name);
    await notesApi.createFolder(slug, path);
    ensureExpanded(path);
    selectedFolder = path;
    await refreshTree();
    toast(`Created folder ${path}`);
  });
}

// --- Daily Notes ---
const DAILY_FORMATS = {
  'YYYY-MM-DD': (d) => d.toISOString().slice(0, 10),
  'YYYY/MM/DD': (d) => d.toISOString().slice(0, 10).replace(/-/g, '/'),
  'DD-MM-YYYY': (d) => `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`,
};

function formatDailyDate(date) {
  const fmt = getSetting('dailyNotesFormat');
  return DAILY_FORMATS[fmt] ? DAILY_FORMATS[fmt](date) : DAILY_FORMATS['YYYY-MM-DD'](date);
}

function getDailyPath(date) {
  const folder = getSetting('dailyNotesFolder').trim() || 'daily';
  return `${folder}/${formatDailyDate(date)}.md`;
}

/** Open today's daily note, creating it if needed. */
async function actionTodaysNote() {
  if (!slug) return;
  const date = new Date();
  const path = getDailyPath(date);
  await guarded(async () => {
    try {
      await notesApi.getNote(slug, path);
    } catch (e) {
      if (e.status === 404) {
        const templateName = getSetting('dailyNotesTemplate');
        let content;
        if (templateName) {
          const { getTemplate, applyTemplate } = await import('/lib/prefs.js');
          const { applyTemplate: applyTmpl } = await import('/lib/templates.js');
          const template = getTemplate(slug, templateName);
          if (template) {
            const title = formatDailyDate(date);
            content = applyTmpl(template, { title, path, folder: getSetting('dailyNotesFolder').trim() || 'daily' });
          }
        }
        if (!content) {
          const { defaultNoteContent } = await import('/lib/templates.js');
          content = defaultNoteContent(path);
        }
        await notesApi.createNote(slug, path, content);
      } else {
        throw e;
      }
    }
    await refreshTree();
    await openNote(path, null);
  });
}

/** Open a specific daily note by date (shows a date picker). */
async function actionDailyNotePickDate() {
  if (!slug) return;
  const today = new Date();
  const dateStr = today.toISOString().slice(0, 10);
  const r = await formDialog({
    title: "Open daily note",
    message: "Pick a date. The note will be created if it doesn't exist.",
    fields: [{ name: "date", label: "Date", type: "date", value: dateStr }],
    okLabel: "Open",
  });
  if (!r) return;
  const date = new Date(r.date + 'T00:00:00');
  const path = getDailyPath(date);
  await guarded(async () => {
    try {
      await notesApi.getNote(slug, path);
    } catch (e) {
      if (e.status === 404) {
        const templateName = getSetting('dailyNotesTemplate');
        let content;
        if (templateName) {
          const { getTemplate, applyTemplate } = await import('/lib/prefs.js');
          const { applyTemplate: applyTmpl } = await import('/lib/templates.js');
          const template = getTemplate(slug, templateName);
          if (template) {
            const title = formatDailyDate(date);
            content = applyTmpl(template, { title, path, folder: getSetting('dailyNotesFolder').trim() || 'daily' });
          }
        }
        if (!content) {
          const { defaultNoteContent } = await import('/lib/templates.js');
          content = defaultNoteContent(path);
        }
        await notesApi.createNote(slug, path, content);
      } else {
        throw e;
      }
    }
    await refreshTree();
    await openNote(path, null);
  });
}

async function actionRename(node) {
  if (editorBlocks(node.path, node.isDir)) return;
  const parent = parentDir(node.path);
  const r = await formDialog({
    title: node.isDir ? "Rename folder" : "Rename note",
    message: `New name ${parent ? `inside “${parent}”` : "at the notebook root"}.`,
    fields: [{ name: "name", label: "Name", value: displayName(node.path, node.isDir), hint: "To change folders, use Move…." }],
    okLabel: "Rename",
    preview: (v) => {
      if (!v.name) return "";
      return `${parent ? `${parent}/` : ""}${v.name}${node.isDir ? "" : ".md"}`;
    },
    validate: (v) => { const t = renameTarget(node.path, v.name, node.isDir); return t.ok ? null : t.error; },
  });
  if (!r) return;
  const t = renameTarget(node.path, r.name, node.isDir);
  if (!t.ok || t.same) return;
  await guarded(async () => {
    if (node.isDir) {
      await notesApi.moveFolder(slug, node.path, t.path);
      moveFolderPrefs(slug, node.path, t.path);
      collapsed = getCollapsed(slug);
      decorations = await notesApi.getFolderPrefs(slug);
      if (selectedFolder && isWithin(selectedFolder, node.path)) selectedFolder = t.path + selectedFolder.slice(node.path.length);
    } else {
      await notesApi.moveNote(slug, node.path, t.path);
      await syncTitleToPath(t.path);
    }
    followMove(node.path, t.path, node.isDir);
    ensureExpanded(node.isDir ? t.path : parentDir(t.path));
    await refreshTree();
    toast(`Renamed to ${t.path}`);
  });
}

// Keep a note's frontmatter title and first-H1 heading matching its
// filename after a sidebar rename: renaming is the clearest expression
// of intent the UI has for what a note should be called, so the other
// two name surfaces (design doc's third, frontmatter, follow it here).
// Best-effort — the rename itself already succeeded, so a save
// conflict here (e.g. a concurrent edit) is swallowed rather than
// surfaced as an error.
async function syncTitleToPath(path) {
  try {
    const src = await notesApi.getSource(slug, path);
    const title = deriveTitle('', path);
    const sp = splitFrontmatter(src.text);
    const body = sp.ok ? sp.body : src.text;
    const newBody = replaceH1(body, title);
    const content = sp.ok
      ? setFrontmatterTitle(`${sp.head}${sp.block}${sp.close}${newBody}`, title)
      : newBody;
    if (content !== src.text) {
      await notesApi.saveNote(slug, path, content, { baseSha: src.sha });
      if (lastNote && lastNote.path === path) lastNote.title = title;
    }
  } catch (_) {
    // Non-fatal: see comment above.
  }
}

async function actionMove(node) {
  if (editorBlocks(node.path, node.isDir)) return;
  const choices = folderChoices(treeData).map((c) => ({
    value: c.value,
    label: `${"\u2003".repeat(c.depth)}${c.label}`,
    disabled: node.isDir && c.value === node.path,
  }));
  const r = await formDialog({
    title: node.isDir ? "Move folder" : "Move note",
    message: `Where should “${node.path}” go?`,
    fields: [
      { name: "dest", label: "Destination folder", type: "select", options: choices, value: parentDir(node.path) },
      { name: "newFolder", label: "…or a new folder there", placeholder: "archive", hint: "Leave empty to use the folder above." },
    ],
    okLabel: "Move",
    wide: false,
    preview: (v) => {
      const t = moveTarget(node.path, node.isDir, v.dest, v.newFolder);
      return t.ok ? `${node.path} → ${t.path}` : t.error;
    },
    validate: (v) => { const t = moveTarget(node.path, node.isDir, v.dest, v.newFolder); return t.ok ? null : t.error; },
  });
  if (!r) return;
  const t = moveTarget(node.path, node.isDir, r.dest, r.newFolder);
  if (!t.ok || t.path === node.path) return;
  await guarded(async () => {
    if (String(r.newFolder ?? "").trim()) {
      try {
        await notesApi.createFolder(slug, t.dir);
      } catch (e) {
        if (e.status !== 409) throw e; // 409 = the folder already exists
      }
    }
    if (node.isDir) {
      await notesApi.moveFolder(slug, node.path, t.path);
      moveFolderPrefs(slug, node.path, t.path);
      collapsed = getCollapsed(slug);
      decorations = await notesApi.getFolderPrefs(slug);
      if (selectedFolder && isWithin(selectedFolder, node.path)) selectedFolder = t.path + selectedFolder.slice(node.path.length);
    } else {
      await notesApi.moveNote(slug, node.path, t.path);
    }
    followMove(node.path, t.path, node.isDir);
    ensureExpanded(node.isDir ? t.path : parentDir(t.path));
    await refreshTree();
    toast(`Moved to ${t.path}`);
  });
}

async function actionDelete(node) {
  if (editorBlocks(node.path, node.isDir)) return;
  const n = node.isDir ? node.noteCount : 1;
  const ok = await confirmDialog({
    title: node.isDir ? "Delete folder" : "Delete note",
    message: node.isDir
      ? `Move ${n} note${n === 1 ? "" : "s"} in “${node.path}” to the trash and remove the folder?`
      : `Move “${node.path}” to the trash?`,
    okLabel: "Delete",
    danger: true,
  });
  if (!ok) return;
  await guarded(async () => {
    if (node.isDir) {
      await notesApi.deleteFolder(slug, node.path);
      removeFolderPrefs(slug, node.path);
      collapsed = getCollapsed(slug);
      decorations = await notesApi.getFolderPrefs(slug);
      if (selectedFolder && isWithin(selectedFolder, node.path)) selectedFolder = null;
    } else {
      await notesApi.deleteNote(slug, node.path);
    }
    clearViewIfGone(node.path, node.isDir);
    await refreshTree();
    refreshTrashSection();
    toast("Moved to trash. Restore it from the sidebar's Trash section.");
  });
}

// Download one note as a .md file.
async function actionDownloadNote(node) {
  await guarded(async () => {
    const { text } = await notesApi.getSource(slug, node.path);
    downloadBlob(new Blob([text], { type: "text/markdown;charset=utf-8" }), baseName(node.path));
    toast(`Downloaded ${baseName(node.path)}`);
  });
}

const DEFAULT_FOLDER_COLOR = "#2563eb";

const FOLDER_ICON_CATEGORIES = {
  "Files":   ["📁","📂","🗂","📋","📌","📍","🗃","🗄","📦","📫","📬","📭","🏷","🔖","📎","🖇","🔗","🗑"],
  "Docs":    ["📝","📖","📓","📔","📕","📗","📘","📙","📄","📃","📑","🗒","🗓","📅","📆","📊","📈","📉","🧾","📜","✏️","🖊","🖋","🖌"],
  "Work":    ["💼","🧰","🛠","🔧","🔨","⚙️","🧱","🔩","🪛","🪚","📐","📏","🗝","🔑","🔒","🔓","🏦","💰","💳","🧮","💡","🎯","🚀","🏆","🥇","🎖","🎓","📢","🔔","📣"],
  "Tech":    ["💻","🖥","⌨️","🖱","🖨","💾","💿","📀","🧑‍💻","🐍","🦀","☕","🐳","☁️","🌐","🔌","🧩","🪲","🐛","✅","❌","⚠️","🚧","🔍","🔎","🛰","📡","⚡","🤖","🦾"],
  "Creative":["🎨","🖼","🎭","🎬","🎵","🎼","🎤","🎧","📷","📸","📹","🎮","🕹","🎲","🧸","🎁","🎉","🎈","🎂","🎊","🪩","🎪","🪆","🎠","🎡","🎢"],
  "Life":    ["🏠","🏡","🏢","🏫","🏥","🏨","🛒","🛁","🪴","🧹","🪑","🛋","🧺","🍳","☕","🍕","🍔","🍎","🍵","🥂","🍫","🍱","🧃","🍶","🫖"],
  "Fitness": ["⚽","🏀","🎾","🏈","🚴","🏃","🧘","💪","🏋","🥊","🏊","⛷","🧗","🤸","🎿","🏂","🏄","🤽","🧜","⛷"],
  "Travel":  ["✈️","🚗","🚌","🚂","🚇","🚁","⛵","🚢","🏕","🏖","⛰","🌋","🗺","🧭","🌍","🌎","🌏","🏙","🗽","🗼","🏯","🎑","🏞"],
  "Nature":  ["🌱","🌲","🌳","🌴","🌵","🌸","🌺","🌻","🌹","🌷","🍀","🍁","🍄","🌿","🌾","🐾","🐱","🐶","🦊","🐻","🐼","🦁","🐯","🦉","🦄","🐝","🦋","🐢","🐟","🐙","🐬","🦈","🌙","☀️","🌈","❄️","🌊","🌤","⛅","🌦"],
  "Symbols": ["⭐","❤️","🔥","🧠","🗣","💬","❓","❗","✨","🌟","💫","🔮","🧿","🪄","💎","🪙","🎯","♾","🆕","🔝","🔜","🔛","🔚","⚜","🏅","🎗","🚩","🏴","🏳","♻️","☮","✝","☯","🕉","☪","🔱"],
};
const FOLDER_ICONS = Object.values(FOLDER_ICON_CATEGORIES).flat();

async function actionDecorate(node) {
  const cur = decorations[node.path] || {};
  let icon = cur.emoji || "";
  let activeCategory = "All";

  const buildGrid = (pool) => {
    const g = document.createElement("div");
    g.className = "icon-grid";
    g.setAttribute("role", "listbox");
    g.setAttribute("aria-label", "Icon");
    for (const ic of pool) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "icon-choice";
      b.dataset.icon = ic;
      b.textContent = ic;
      b.setAttribute("role", "option");
      b.setAttribute("aria-selected", String(ic === icon));
      b.addEventListener("click", () => {
        icon = ic;
        for (const x of grid.querySelectorAll("button")) x.setAttribute("aria-selected", String(x.dataset.icon === icon));
      });
      g.append(b);
    }
    return g;
  };

  // Category tabs
  const tabs = document.createElement("div");
  tabs.className = "icon-tabs";
  const categoryNames = ["All", ...Object.keys(FOLDER_ICON_CATEGORIES)];
  let grid = buildGrid(icon && !FOLDER_ICONS.includes(icon) ? [icon, ...FOLDER_ICONS] : FOLDER_ICONS);
  const gridWrap = document.createElement("div");
  gridWrap.className = "icon-grid-wrap";
  gridWrap.append(grid);

  const activateTab = (name) => {
    activeCategory = name;
    const pool = name === "All"
      ? (icon && !FOLDER_ICONS.includes(icon) ? [icon, ...FOLDER_ICONS] : FOLDER_ICONS)
      : (FOLDER_ICON_CATEGORIES[name] || FOLDER_ICONS);
    grid = buildGrid(pool);
    gridWrap.replaceChildren(grid);
    for (const t of tabs.querySelectorAll("button")) t.setAttribute("aria-pressed", String(t.dataset.cat === name));
  };

  for (const name of categoryNames) {
    const t = document.createElement("button");
    t.type = "button";
    t.className = "icon-tab";
    t.dataset.cat = name;
    t.textContent = name;
    t.setAttribute("aria-pressed", String(name === activeCategory));
    t.addEventListener("click", () => activateTab(name));
    tabs.append(t);
  }

  // Search filter
  const searchWrap = document.createElement("div");
  searchWrap.className = "icon-search-wrap";
  const search = document.createElement("input");
  search.type = "search";
  search.placeholder = "Filter icons…";
  search.className = "icon-search";
  search.setAttribute("aria-label", "Filter icons");
  search.addEventListener("input", () => {
    const q = search.value.trim();
    if (!q) { activateTab(activeCategory); return; }
    // Show any icon that starts or contains the codepoint hex for q or use the raw emoji match
    const pool = FOLDER_ICONS.filter((ic) => ic === q || [...ic].some((ch) => ch.includes(q)));
    grid = buildGrid(pool.length ? pool : FOLDER_ICONS);
    gridWrap.replaceChildren(grid);
    for (const t of tabs.querySelectorAll("button")) t.setAttribute("aria-pressed", "false");
  });
  searchWrap.append(search);

  const iconLabel = document.createElement("div");
  iconLabel.className = "dialog-label";
  iconLabel.textContent = "Icon";

  const row = document.createElement("label");
  row.className = "color-row";
  const useColor = document.createElement("input");
  useColor.type = "checkbox";
  useColor.name = "useColor";
  useColor.checked = Boolean(cur.color);
  useColor.setAttribute("aria-label", "Use a custom name color");
  const color = document.createElement("input");
  color.type = "color";
  color.name = "color";
  color.value = cur.color || DEFAULT_FOLDER_COLOR;
  color.setAttribute("aria-label", "Name color");
  color.addEventListener("input", () => { useColor.checked = true; });
  row.append(useColor, color);

  const extra = document.createElement("div");
  extra.append(iconLabel, searchWrap, tabs, gridWrap, row);

  const pending = formDialog({
    title: `Icon & color — ${baseName(node.path)}`,
    message: "Shared with anyone who opens this notebook.",
    extra,
    okLabel: "Save",
    actions: [{ label: "Reset", name: "reset" }],
  });
  gridWrap.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  const r = await pending;
  if (!r) return;
  const deco = r.__action === "reset" ? {} : { emoji: icon, color: useColor.checked ? color.value : "" };
  await guarded(async () => {
    await notesApi.setFolderPref(slug, node.path, deco);
    decorations = await notesApi.getFolderPrefs(slug);
    drawTree();
  });
}

function showNodeMenu(node, x, y) {
  const lockItems = lockMenuItems(node);
  const items = node.isDir
    ? [
      { label: "New note here", onSelect: () => actionNewScratch(node.path) },
      { label: "New note from template…", onSelect: () => actionNewNoteFromTemplate(node.path) },
      { label: "New note from URL…", onSelect: () => actionNewNoteFromUrl(node.path) },
      { label: "New folder here", onSelect: () => actionNewFolder(node.path) },
      { separator: true },
      { label: "Rename…", onSelect: () => actionRename(node) },
      { label: "Move…", onSelect: () => actionMove(node) },
      { label: "Icon & color…", onSelect: () => actionDecorate(node) },
      { label: "Download…", onSelect: () => actionDownloadSelectionMenu([node.path], x, y) },
      { separator: true },
      ...lockItems,
      { label: "Delete folder…", danger: true, onSelect: () => actionDelete(node) },
    ]
    : (() => {
      const pinned = slug && getBookmarks(slug).includes(node.path);
      const bulk = multiSelected.size > 1 && multiSelected.has(node.path);
      const bulkN = multiSelected.size;
      return [
        { label: "Open", onSelect: () => openNote(node.path, null) },
        ...(isPhone() ? [] : [{ label: "Open in split pane", onSelect: () => openInSplit(node.path) }]),
        { label: pinned ? "Remove pin" : "Pin", onSelect: () => { toggleBookmark(slug, node.path); drawBookmarks(); } },
        { label: "Rename…", onSelect: () => actionRename(node) },
        { label: bulk ? `Move ${bulkN} notes…` : "Move…", onSelect: () => (bulk ? moveMultiNotes() : actionMove(node)) },
        { label: "Set source URL…", onSelect: () => actionSetSourceUrl(node) },
        { label: "Download .md", onSelect: () => actionDownloadNote(node) },
        {
          label: bulk ? `Download ${bulkN} notes…` : "Download as zip…",
          onSelect: () => actionDownloadSelectionMenu(bulk ? [...multiSelected] : [node.path], x, y),
        },
        { separator: true },
        ...lockItems,
        { label: bulk ? `Delete ${bulkN} notes…` : "Delete note…", danger: true, onSelect: () => (bulk ? deleteMultiNotes() : actionDelete(node)) },
      ];
    })();
  showMenu(x, y, items);
}

/** Context-menu entries for the content lock on a node. */
function lockMenuItems(node) {
  const path = node.path !== undefined ? node.path : '';
  if (node.locked) {
    // Node is locked and the current session hasn't opened it yet.
    return [
      { label: "Unlock…", onSelect: () => actionUnlock(node) },
      { separator: true },
    ];
  }
  // A lock exists but the session has already opened it: offer change and remove.
  if (sessionUnlocked.has(path)) {
    return [
      { label: "Lock with password…", onSelect: () => actionLock(node) },
      { label: "Remove lock…", onSelect: () => actionRemoveLock(node) },
      { separator: true },
    ];
  }
  // No lock at all: only offer to set one.
  return [
    { label: "Lock with password…", onSelect: () => actionLock(node) },
    { separator: true },
  ];
}

// --- content locks (advisory password gate) ---
//
// A lock hides a notebook, folder or note behind a password and keeps
// the content out of the UI until it is entered. It is explicitly NOT
// encryption: the note stays plaintext on disk, in git and in backups.
// The server enforces the gate on every read; the UI here prompts for
// the password and reflects what is locked.

const LOCK_MIN_LEN = 4;

// Paths whose lock the current session has opened (unlock cookie set).
// Used so "Remove lock…" only appears when a lock actually exists.
const sessionUnlocked = new Set();

function lockKindFor(node) {
  return node.isDir ? "folder" : "note";
}

/** Human-readable name for a lock target (handles empty path = notebook root). */
function lockDisplayName(path, kind) {
  if (kind === "notebook" || path === "") return slug || "this notebook";
  return displayName(path);
}

/** The password-set / change dialog. */
async function actionLock(node, kindOverride) {
  if (!slug) return;
  const kind = kindOverride || lockKindFor(node);
  const noun = kind === "notebook" ? "notebook" : kind === "folder" ? "folder" : "note";
  const target = node.path !== undefined ? node.path : node.name || '';
  const values = await formDialog({
    title: `Lock ${noun}`,
    message: `Hide “${lockDisplayName(target, kind)}” behind a password. This is a UI lock, not encryption — the note stays readable on disk and in backups.`,
    fields: [
      { name: "password", label: "Password", type: "password" },
      { name: "confirm", label: "Confirm password", type: "password" },
    ],
    okLabel: "Lock",
    validate: (v) => {
      if ((v.password || "").length < LOCK_MIN_LEN) return `Use at least ${LOCK_MIN_LEN} characters.`;
      if (v.password !== v.confirm) return "Passwords do not match.";
      return null;
    },
  });
  if (!values || values.__action) return;
  if (!(await confirmLocalDiscard(slug, target, "Locking keeps this out of the browser's offline storage."))) return;
  try {
    await notesApi.setLock(slug, target, kind, values.password);
    excludeScope(slug, target, "lock");
    await dropLocalCopies(slug, target);
    toast(`Locked: ${lockDisplayName(target, kind)}`);
    await refreshTree();
    if (current === target) await openNote(target, null);
  } catch (e) {
    if (e.status === 423) {
      await promptUnlock(target, kind);
    } else {
      toast(e.message, true);
    }
  }
}

/**
 * The unlock dialog: enter the password to open a locked scope. A wrong
 * password re-opens the dialog with the error shown, rather than closing
 * and forcing the user to find the button again.
 */
async function promptUnlock(path, kind) {
  if (!slug) return false;
  const noun = kind === "notebook" ? "notebook" : kind === "folder" ? "folder" : "note";
  let problem = "";
  for (;;) {
    const message = problem
      ? `${problem} Try again.`
      : `This ${noun} is locked. Enter its password to open it in this browser.`;
    const values = await formDialog({
      title: "Unlock",
      message,
      fields: [{ name: "password", label: "Password", type: "password" }],
      okLabel: "Unlock",
    });
    if (!values) return false;
    try {
      await notesApi.unlock(slug, path, values.password, kind);
      sessionUnlocked.add(path);
      toast("Unlocked");
      await refreshTree();
      return true;
    } catch (e) {
      problem = e.status === 401 ? "Wrong password." : e.message;
    }
  }
}

async function actionUnlock(node) {
  const kind = lockKindFor(node);
  const path = node.path !== undefined ? node.path : '';
  const ok = await promptUnlock(path, kind);
  if (ok && current === path) await openNote(path, null);
}

/** Re-lock a scope, dropping the session that opened it. */
async function actionRelock(path, kind) {
  if (!slug) return;
  if (!(await confirmLocalDiscard(slug, path, "Locking keeps this out of the browser's offline storage."))) return;
  try {
    await notesApi.relock(slug, path, kind);
    excludeScope(slug, path, "lock");
    await dropLocalCopies(slug, path);
    // Any session-unlocked paths inside the relocked scope are locked again.
    for (const p of [...sessionUnlocked]) {
      if (p === path || isWithin(p, path)) sessionUnlocked.delete(p);
    }
    toast("Locked again");
    await refreshTree();
    // Hide the current note when it falls inside the relocked scope.
    // An empty path is the notebook root, which covers every note.
    if (current && (path === "" || isWithin(current, path))) {
      current = null;
      showNoSelection();
    }
  } catch (e) {
    toast(e.message, true);
  }
}

/** Remove a lock for good (requires it to be unlocked first). */
async function actionRemoveLock(node) {
  if (!slug) return;
  const kind = lockKindFor(node);
  const path = node.path !== undefined ? node.path : '';
  const ok = await confirmDialog({
    title: "Remove lock",
    message: `Remove the password on "${lockDisplayName(path, kind)}"? It will no longer be hidden.`,
    okLabel: "Remove lock",
    danger: true,
  });
  if (!ok) return;
  // If the scope is still locked (423), prompt for the password first then
  // retry so the user completes the operation in one flow.
  try {
    await notesApi.removeLock(slug, path, kind);
    releaseScope(slug, path, "lock");
  } catch (e) {
    if (e.status === 423) {
      const unlocked = await promptUnlock(path, kind);
      if (!unlocked) return;
      try {
        await notesApi.removeLock(slug, path, kind);
        releaseScope(slug, path, "lock");
      } catch (e2) {
        toast(e2.message, true);
        return;
      }
    } else {
      toast(e.message, true);
      return;
    }
  }
  toast("Lock removed");
  sessionUnlocked.delete(path);
  await refreshTree();
}

// The ⋯ button in the header opens the menu for the open note.
$("notemenu")?.addEventListener("click", (e) => {
  if (!current) return;
  const r = e.currentTarget.getBoundingClientRect();
  showNodeMenu({ path: current, isDir: false }, r.left, r.bottom + 4);
});

$("new-note")?.addEventListener("click", () => actionNewScratch());
$("new-note-named")?.addEventListener("click", () => actionNewNote());
$("todays-note")?.addEventListener("click", () => actionTodaysNote());
$("new-folder")?.addEventListener("click", () => actionNewFolder());
$("import-note-file")?.addEventListener("click", () => importNoteFromFile());
// The caret opens the same actions as a dropdown; #new-folder and
// #import-note-file no longer live in the toolbar but stay in the DOM
// (hidden) so their listeners — and the shortcuts/tests that click them —
// keep working.
$("new-more")?.addEventListener("click", (e) => {
  e.stopPropagation();
  const caret = e.currentTarget;
  const r = caret.getBoundingClientRect();
  caret.setAttribute("aria-expanded", "true");
  // Wrap the menu items so every close path (select, outside, Esc) both runs
  // the action and clears aria-expanded.
  const run = (fn) => () => { caret.setAttribute("aria-expanded", "false"); fn(); };
  showMenu(r.left, Math.min(r.bottom + 4, window.innerHeight - 120), [
    { label: "New note", onSelect: run(() => actionNewScratch()) },
    { label: "New note with name…", onSelect: run(() => actionNewNote()) },
    { label: "New note from template…", onSelect: run(() => actionNewNoteFromTemplate()) },
    { label: "New note from URL…", onSelect: run(() => actionNewNoteFromUrl()) },
    { label: "New folder", onSelect: run(() => actionNewFolder()) },
    { label: "Import file…", onSelect: run(() => importNoteFromFile()) },
  ]);
  // A plain outside-click/Esc close bypasses onSelect, so also reset on the
  // next pointerdown anywhere.
  const reset = () => { caret.setAttribute("aria-expanded", "false"); document.removeEventListener("pointerdown", reset, true); };
  document.addEventListener("pointerdown", reset, true);
});
$("tree-expand")?.addEventListener("click", () => {
  collapsed = replaceCollapsed(slug, []);
  drawTree();
});
$("tree-collapse")?.addEventListener("click", () => {
  if (!treeData) return;
  collapsed = replaceCollapsed(slug, folderPaths(treeData));
  drawTree();
});

// --- trash: sidebar section (#109; was a modal opened from the topbar) ---

// The notebook's retention, as last read from the server. Settings and
// the sidebar section both render from this so they cannot disagree.
let trashRetention = RETENTION_NEVER;
let trashCount = 0;
let trashExpired = 0; // entries already past their deadline
let trashEntries = []; // last fetch, re-sorted in place by drawTrashList()

/** Fetch the trash and redraw both the sidebar section and Settings. */
async function refreshTrashSection() {
  const section = $("trash-section");
  if (!slug || (notebookLock.locked && !notebookLock.unlocked)) {
    trashRetention = RETENTION_NEVER;
    trashCount = 0;
    trashExpired = 0;
    trashEntries = [];
    syncTrashSettings();
    if (section) section.hidden = true;
    return;
  }
  const mine = slug;
  try {
    const data = await notesApi.listTrash(mine);
    if (mine !== slug) return; // notebook switched while this was in flight
    trashEntries = data.entries;
    trashRetention = normalizeRetention(data.retentionDays);
    trashCount = trashEntries.length;
    trashExpired = countExpired(trashEntries);
  } catch (e) {
    console.warn(`[trash] listing failed for "${mine}"; showing the last good data`, e);
  }
  syncTrashSettings();
  drawTrashList();
}

/** Redraw the sidebar list from the cached fetch — no refetch needed for a sort change. */
function drawTrashList() {
  const section = $("trash-section");
  const list = $("trash-sidebar-list");
  if (!section || !list) return;
  if (!slug || (notebookLock.locked && !notebookLock.unlocked)) { section.hidden = true; return; }

  $("trash-section-count").textContent = `(${trashCount})`;
  let sort = getTrashSort();
  // A deadline nobody has is nothing to sort by: fall back once retention
  // turns off while "days left" was selected, instead of leaving the
  // list sorted by a field the header can no longer offer.
  if (sort.by === "expires" && trashRetention === RETENTION_NEVER) sort = setTrashSort("title", sort.dir);
  syncTrashSortUI();

  list.replaceChildren();
  if (!trashEntries.length) {
    const p = document.createElement("p");
    p.className = "muted small";
    p.textContent = "Trash is empty.";
    list.append(p);
  } else {
    const ordered = sortTrashEntries(trashEntries, sort);
    for (const en of ordered) list.append(trashRow(en));
  }
  section.hidden = false;
  drawTrashCollapsed();
}

function trashRow(en) {
  const item = document.createElement("div");
  item.className = "trash-item";
  item.dataset.name = en.name;
  if (en.name === trashedOpen) item.classList.add("active");
  const daysLeftEl = document.createElement("span");
  daysLeftEl.className = "trash-days-left";
  if (trashRetention !== RETENTION_NEVER) {
    const days = daysLeft(en.expiresAt);
    daysLeftEl.textContent = days === null ? "" : `(${days})`;
  }
  const path = document.createElement("span");
  path.className = "trash-path";
  path.textContent = en.origPath || en.name;
  path.title = `${en.origPath || en.name} — deleted ${formatDateTime(new Date(en.deletedAt * 1000), effectiveTimezone())}`;
  // Click to view (read-only, #142).
  path.setAttribute("role", "button");
  path.tabIndex = 0;
  path.onclick = () => openTrashedNote(en);
  path.onkeydown = (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openTrashedNote(en); }
  };

  const restore = document.createElement("button");
  restore.className = "btn small icon-btn ghost";
  restore.textContent = "↺";
  restore.title = "Restore";
  restore.setAttribute("aria-label", `Restore ${en.origPath || en.name}`);
  restore.onclick = () => guarded(async () => {
    const res = await notesApi.restoreTrash(slug, en.name);
    toast(`Restored ${res.path}`);
    await refreshTree();
    await refreshTrashSection();
  });

  const forget = document.createElement("button");
  forget.className = "btn small icon-btn ghost-danger";
  forget.textContent = "×";
  forget.title = "Delete this note permanently";
  forget.setAttribute("aria-label", `Delete ${en.origPath || en.name} permanently`);
  forget.onclick = () => guarded(async () => {
    const ok = await confirmDialog({
      title: "Delete permanently",
      message: `Delete “${en.origPath}” for good? This cannot be undone.`,
      okLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    await notesApi.deleteTrashEntry(slug, en.name);
    toast(`Deleted ${en.origPath}`);
    await refreshTrashSection();
  });

  item.append(daysLeftEl, path, restore, forget);
  return item;
}

function drawTrashCollapsed() {
  const on = getTrashCollapsed() && !isPhone(); // the phone dock shows it whole (ADR 0011)
  $("trash-sidebar-list").hidden = on;
  $("trash-caret").textContent = on ? "▸" : "▾";
  $("trash-toggle").setAttribute("aria-expanded", String(!on));
}

$("trash-toggle")?.addEventListener("click", () => {
  if (isPhone()) return; // the header names the dock view on a phone (ADR 0011)
  setTrashCollapsed(!getTrashCollapsed());
  drawTrashCollapsed();
});

/** Reflect the current sort in the field/direction buttons' glyphs and labels. */
function syncTrashSortUI() {
  const { by, dir } = getTrashSort();
  const fieldLabel = by === "expires" ? "days until delete" : "title";
  $("trash-sort-field").title = `Sort trash by… (currently: ${fieldLabel})`;
  const dirBtn = $("trash-sort-dir");
  dirBtn.textContent = dir === "desc" ? "▼" : "▲";
  dirBtn.setAttribute("aria-label", `Sort direction: ${dir === "desc" ? "descending" : "ascending"}`);
  dirBtn.title = `Sort direction: ${dir === "desc" ? "descending" : "ascending"} (click to reverse)`;
}

$("trash-sort-field")?.addEventListener("click", (e) => {
  const { by, dir } = getTrashSort();
  const r = e.currentTarget.getBoundingClientRect();
  const pick = (field) => () => {
    setTrashSort(field, dir);
    drawTrashList();
  };
  const items = [{ value: "title", label: "Title (A→Z)" }];
  // Nothing to sort by a deadline nobody has: offered only when the
  // notebook actually purges trashed notes automatically.
  if (trashRetention !== RETENTION_NEVER) items.push({ value: "expires", label: "Days until delete" });
  showMenu(r.left, Math.min(r.bottom + 4, window.innerHeight - 80), items.map((i) => ({
    label: (i.value === by ? "✓ " : "") + i.label,
    onSelect: pick(i.value),
  })));
});

$("trash-sort-dir")?.addEventListener("click", () => {
  const { by, dir } = getTrashSort();
  setTrashSort(by, dir === "desc" ? "asc" : "desc");
  drawTrashList();
});

$("trash-empty-all")?.addEventListener("click", () => guarded(async () => {
  if (!slug || !trashCount) return;
  const ok = await confirmDialog({
    title: "Empty trash",
    message: `Permanently delete everything in the trash — ${plural(trashCount)}? This cannot be undone.`,
    okLabel: "Delete",
    danger: true,
  });
  if (!ok) return;
  const res = await notesApi.purgeTrash(slug, { all: true });
  toast(res.purged ? `Deleted ${plural(res.purged)} from the trash.` : "Nothing was due for deletion.");
  await refreshTrashSection();
}));

/** Unfold the Trash section (if folded) and bring it into view. */
function revealTrashSection() {
  if (getTrashCollapsed()) { setTrashCollapsed(false); drawTrashCollapsed(); }
  $("trash-section")?.scrollIntoView({ block: "nearest" });
  $("trash-toggle")?.focus();
}

// --- trash retention (a notebook setting, not a browser preference) ---

function countExpired(entries) {
  const now = Date.now();
  return entries.filter((e) => Number(e.expiresAt) > 0 && Number(e.expiresAt) * 1000 <= now).length;
}

/** Mirror the known retention into the Settings panel. */
function syncTrashSettings() {
  const sel = $("trash-retention");
  if (!sel) return;
  const choices = retentionChoices(trashRetention);
  if (sel.options.length !== choices.length
    || [...sel.options].some((o, i) => Number(o.value) !== choices[i].value)) {
    sel.replaceChildren(...choices.map((c) => {
      const o = document.createElement("option");
      o.value = String(c.value);
      o.textContent = c.label;
      return o;
    }));
  }
  sel.value = String(trashRetention);
  sel.disabled = !slug;
  $("retention-info").textContent = describeRetention(trashRetention);
  $("trash-empty").disabled = !slug || !trashCount;
  $("trash-count").textContent = slug
    ? `${trashCount} note${trashCount === 1 ? "" : "s"} in the trash.`
    : "Open a notebook to see its trash.";
}

async function applyRetention(days) {
  await guarded(async () => {
    const res = await notesApi.setTrashRetention(slug, days);
    trashRetention = normalizeRetention(res.retentionDays);
    toast(res.purged
      ? `Saved. ${res.purged} trashed note${res.purged === 1 ? "" : "s"} removed.`
      : "Saved.");
    await refreshTrashSection();
  });
  // A rejected change must not leave the select showing something the
  // server never accepted.
  syncTrashSettings();
}

// --- notebook-level lock (Settings → Lock) ---

// Last read status for the notebook-root lock, so the buttons and the
// info line agree with the server.
let notebookLock = { locked: false, unlocked: true, exact: false };

async function refreshNotebookLock() {
  if (!slug) {
    notebookLock = { locked: false, unlocked: true, exact: false };
    syncLockSettings();
    return;
  }
  try {
    const s = await notesApi.lockStatus(slug, "", "notebook");
    notebookLock = { locked: !!s.locked, unlocked: !!s.unlocked, exact: !!s.exact };
  } catch (e) {
    console.warn(`[lock] notebook lock status check failed for "${slug}"`, e);
  }
  syncLockSettings();
}

function syncLockSettings() {
  const lock = $("lock-notebook");
  if (!lock) return;
  const info = $("lock-notebook-info");
  const { locked, unlocked, exact } = notebookLock;
  lock.disabled = !slug;
  lock.hidden = locked;
  $("unlock-notebook").hidden = !(locked && !unlocked);
  $("relock-notebook").hidden = !(locked && unlocked);
  $("remove-lock-notebook").hidden = !(locked && unlocked && exact);
  if (!slug) {
    info.textContent = "Open a notebook to lock it.";
  } else if (!locked) {
    info.textContent = "No password set. The whole notebook is open.";
  } else if (unlocked) {
    info.textContent = exact
      ? "Locked. Unlocked in this browser."
      : "Locked by a parent lock. Unlocked in this browser.";
  } else {
    info.textContent = "Locked. Enter the password to open it here.";
  }
  // Stamp 🔒 on the current notebook's <option> when the notebook is locked.
  const sel = $("notebooks");
  if (sel && slug) {
    for (const opt of sel.options) {
      if (opt.value === slug) {
        const base = opt.textContent.replace(/\s*🔒$/, "");
        opt.textContent = (locked && !unlocked) ? base + " 🔒" : base;
        break;
      }
    }
  }
  syncNotebookLockBtn();
  // Redraw tree so the locked placeholder toggles
  if (treeData) drawTree();
  // The notebook-switch flow shows the empty state before the lock
  // status resolves, defaulting to unlocked: redraw it so a locked
  // notebook's "New note" button disappears once the real status is in.
  if (view === "empty" && !current) showNoSelection();
}

// --- encryption at rest (Settings → Encryption) ---
// The server does the work; this is the status line, the password
// prompts and a poll while a conversion runs. Passwords live only in
// the dialog's form values and the request body.

let encryptionState = null;
let encryptionPoll = null;
let encryptionPrompted = "";

async function refreshEncryption({ promptIfLocked = false } = {}) {
  if (!slug) {
    encryptionState = null;
    syncEncryptionSettings();
    return;
  }
  const forSlug = slug;
  try {
    const st = await notesApi.encryptionStatus(forSlug);
    if (forSlug !== slug) return; // switched notebooks mid-request
    encryptionState = st;
    if (st.enabled) excludeScope(forSlug, "", "encryption");
    else releaseScope(forSlug, "", "encryption");
  } catch (e) {
    console.warn(`[encryption] status check failed for "${forSlug}"`, e);
    return;
  }
  syncEncryptionSettings();
  const running = encryptionState.job && encryptionState.job.state === "running";
  if (running && !encryptionPoll) {
    encryptionPoll = setInterval(() => refreshEncryption(), 1000);
  } else if (!running && encryptionPoll) {
    clearInterval(encryptionPoll);
    encryptionPoll = null;
    // A finished run changes what the tree sizes and notes look like.
    if (encryptionState.job && encryptionState.job.state === "done") await refreshTree();
  }
  if (promptIfLocked && encryptionState.enabled && encryptionState.locked && encryptionPrompted !== forSlug) {
    encryptionPrompted = forSlug;
    await promptEncryptionUnlock();
  }
}

function syncEncryptionSettings() {
  const info = $("encryption-info");
  if (!info) return;
  const st = encryptionState;
  const running = !!(st && st.job && st.job.state === "running");
  info.textContent = describeEncryption(st);
  applyKeysWarning($("encryption-keys-warning"), st);
  $("encryption-job").textContent = describeJob(st && st.job);
  const enabled = !!(st && st.enabled);
  $("encryption-enable").hidden = enabled;
  $("encryption-enable").disabled = !slug || running;
  $("encryption-unlock").hidden = !(enabled && st.locked);
  $("encryption-lock").hidden = !(enabled && !st.locked);
  $("encryption-lock").disabled = running;
  $("encryption-resume").hidden = !(enabled && st.pending && !running);
  $("encryption-cancel").hidden = !running;
  // Only a notebook encrypted before names were hidden offers this.
  $("encryption-hide-names").hidden = !(enabled && !st.pending && st.namesHidden === false);
  $("encryption-hide-names").disabled = running || !!(st && st.locked);
  $("encryption-disable").hidden = !(enabled && !st.pending);
  $("encryption-disable").disabled = running || !!(st && st.locked);
  // Stamp 🔐 on the notebook picker, like the content lock's 🔒.
  const sel = $("notebooks");
  if (sel && slug) {
    for (const opt of sel.options) {
      if (opt.value === slug) {
        const base = opt.textContent.replace(/\s*🔐$/, "");
        opt.textContent = enabled && st.locked ? base + " 🔐" : base;
        break;
      }
    }
  }
}

async function promptEncryptionPassword({ title, message, okLabel }) {
  const values = await formDialog({
    title,
    message,
    fields: [{ name: "password", label: "Password", type: "password" }],
    okLabel,
  });
  return values ? values.password : null;
}

/** Ask for the password until it is right or the user cancels. */
// One unlock dialog at a time: the tree and an opened note can both learn
// that the notebook is locked in the same moment.
let encryptionUnlockPrompt = null;
function promptEncryptionUnlock() {
  if (!encryptionUnlockPrompt) {
    encryptionUnlockPrompt = promptEncryptionUnlockOnce().finally(() => { encryptionUnlockPrompt = null; });
  }
  return encryptionUnlockPrompt;
}

async function promptEncryptionUnlockOnce() {
  if (!slug) return false;
  let problem = "";
  for (;;) {
    const values = await formDialog({
      title: "Unlock encrypted notebook",
      message: problem
        ? `${problem}\nTry again.`
        : "This notebook is encrypted on the server.\nEnter its password to open it.",
      fields: [{ name: "password", label: "Password", type: "password" }],
      okLabel: "Unlock",
    });
    if (!values) return false;
    try {
      encryptionState = await notesApi.unlockEncryption(slug, values.password);
      syncEncryptionSettings();
      toast("Unlocked");
      // The folder decorations were sealed while the notebook was locked.
      try { decorations = await notesApi.getFolderPrefs(slug); } catch (_) { /* keep what is shown */ }
      await globalRefresh();
      return true;
    } catch (e) {
      if (e.status === 429) { toast("Too many wrong attempts; wait a minute.", true); return false; }
      problem = e.status === 403 ? "Wrong password." : e.message;
    }
  }
}

async function actionEnableEncryption() {
  if (!slug) return;
  const values = await formDialog({
    title: "Encrypt notebook",
    message: "Notes and attachments are rewritten as encrypted files on the server. Writes pause until it finishes. "
      + "The password is not stored anywhere: if you forget it, the content cannot be recovered.",
    fields: [
      { name: "password", label: "Password", type: "password" },
      { name: "confirm", label: "Confirm password", type: "password" },
    ],
    okLabel: "Encrypt",
    validate: (v) => {
      if ((v.password || "").length < MIN_PASSWORD_LEN) return `Use at least ${MIN_PASSWORD_LEN} characters.`;
      if (v.password !== v.confirm) return "Passwords do not match.";
      return null;
    },
  });
  if (!values) return;
  if (!(await confirmLocalDiscard(slug, "", "Encrypted notebooks are kept out of the browser's offline storage."))) return;
  await guarded(async () => {
    // Key derivation and the history archive can take a while before the 202.
    $("encryption-job").textContent = describeJob({ state: "starting", direction: "encrypt" });
    try {
      encryptionState = await notesApi.enableEncryption(slug, values.password);
      excludeScope(slug, "", "encryption");
      await dropLocalCopies(slug);
    } catch (e) {
      $("encryption-job").textContent = "";
      throw e;
    }
    toast("Encrypting…");
    await refreshEncryption();
  });
}

async function actionDisableEncryption() {
  if (!slug) return;
  let est;
  try {
    est = await notesApi.encryptionEstimate(slug);
  } catch (e) {
    toast(e.message, true);
    return;
  }
  const ok = await confirmDialog({
    title: "Decrypt notebook",
    message: `This rewrites ${describeEstimate(est)} Writes are paused while it runs, and the files become readable by anyone with access to the server's disk.`,
    okLabel: "Continue",
    danger: true,
  });
  if (!ok) return;
  const password = await promptEncryptionPassword({
    title: "Decrypt notebook",
    message: "Enter the notebook's password to confirm.",
    okLabel: "Decrypt",
  });
  if (!password) return;
  await guarded(async () => {
    try {
      encryptionState = await notesApi.disableEncryption(slug, password);
    } catch (e) {
      if (e.status === 403) { toast("Wrong password.", true); return; }
      throw e;
    }
    toast("Decrypting…");
    await refreshEncryption();
  });
}

async function actionHideNames() {
  if (!slug) return;
  let est;
  try {
    est = await notesApi.encryptionEstimate(slug);
  } catch (e) {
    toast(e.message, true);
    return;
  }
  const ok = await confirmDialog({
    title: "Hide file names",
    message: `This rewrites ${describeEstimate(est)} Writes are paused while it runs. File and folder names are then stored encrypted, `
      + "and the notebook's git history, which lists the old names, moves into a second encrypted archive.",
    okLabel: "Continue",
  });
  if (!ok) return;
  const password = await promptEncryptionPassword({
    title: "Hide file names",
    message: "Enter the notebook's password to confirm.",
    okLabel: "Hide names",
  });
  if (!password) return;
  await guarded(async () => {
    try {
      encryptionState = await notesApi.hideNames(slug, password);
    } catch (e) {
      if (e.status === 403) { toast("Wrong password.", true); return; }
      throw e;
    }
    toast("Hiding file names…");
    await refreshEncryption();
  });
}

async function actionResumeEncryption() {
  if (!slug) return;
  let password = "";
  if (encryptionState && encryptionState.locked) {
    password = await promptEncryptionPassword({
      title: "Resume",
      message: "Enter the notebook's password to continue the unfinished run.",
      okLabel: "Resume",
    });
    if (!password) return;
  }
  await guarded(async () => {
    try {
      encryptionState = await notesApi.resumeEncryption(slug, password);
    } catch (e) {
      if (e.status === 403) { toast("Wrong password.", true); return; }
      throw e;
    }
    await refreshEncryption();
  });
}

async function actionCancelEncryption() {
  if (!slug) return;
  await guarded(async () => {
    encryptionState = await notesApi.cancelEncryption(slug);
    const stopped = encryptionState && encryptionState.job && encryptionState.job.state === "canceled";
    toast(stopped ? "Run canceled. Resume it when you are ready." : "Stopping the run…");
    await refreshEncryption();
  });
}

async function actionLockEncryption() {
  if (!slug) return;
  if (!(await confirmLocalDiscard(slug, "", "Locking keeps this out of the browser's offline storage."))) return;
  await guarded(async () => {
    encryptionState = await notesApi.lockEncryption(slug);
    excludeScope(slug, "", "encryption");
    await dropLocalCopies(slug);
    syncEncryptionSettings();
    toast("Locked");
    await globalRefresh();
    current = null;
    showNoSelection();
  });
}

$("encryption-enable")?.addEventListener("click", actionEnableEncryption);
$("encryption-unlock")?.addEventListener("click", promptEncryptionUnlock);
$("encryption-lock")?.addEventListener("click", actionLockEncryption);
$("encryption-resume")?.addEventListener("click", actionResumeEncryption);
$("encryption-cancel")?.addEventListener("click", actionCancelEncryption);
$("encryption-hide-names")?.addEventListener("click", actionHideNames);
$("encryption-disable")?.addEventListener("click", actionDisableEncryption);

// --- Templates settings ---
async function syncTemplatesSettings() {
  const list = $("templates-list");
  const createBtn = $("create-template");
  if (!list || !createBtn) return;

  createBtn.onclick = async () => {
    if (!slug) return;
    const { getTemplates, saveTemplate } = await import('/lib/prefs.js');
    const { defaultNoteContent } = await import('/lib/templates.js');
    const templates = getTemplates(slug);
    const r = await formDialog({
      title: "Create template",
      message: "{{title}}, {{date}}, {{time}}, {{datetime}}, {{id}}, {{path}} and {{folder}} are filled in when the template is used.",
      fields: [
        { name: "name", label: "Name", value: "meeting-notes", hint: "Shown in the template picker." },
        {
          name: "content", label: "Content", type: "textarea", monospace: true, rows: 12,
          value: defaultNoteContent("meeting-notes.md"),
        },
      ],
      okLabel: "Create",
      wide: true,
      validate: (v) => {
        if (!v.name.trim()) return "Enter a name.";
        if (templates[v.name.trim()]) return "A template with that name already exists.";
        return null;
      },
    });
    if (!r) return;
    const name = r.name.trim();
    saveTemplate(slug, name, { content: r.content });
    syncTemplatesSettings();
    toast(`Template "${name}" created.`);
  };

  // Render template list
  const { getTemplates, getDefaultTemplate, setDefaultTemplate, deleteTemplate } = await import('/lib/prefs.js');
  const templates = getTemplates(slug);

  if (Object.keys(templates).length === 0) {
    list.innerHTML = '<p class="help-text small">No templates yet. Click “Create template…” to add one.</p>';
    return;
  }

  const defaultT = getDefaultTemplate(slug);
  list.innerHTML = '';
  for (const [name, t] of Object.entries(templates)) {
    const row = document.createElement('div');
    row.className = 'template-row';
    row.innerHTML = `
      <span class="template-name">${esc(name)}${t.isDefault ? ' <span class="badge default">default</span>' : ''}</span>
      <div class="template-actions">
        <button class="btn small ghost" data-action="set-default" ${t.isDefault ? 'disabled' : ''}>Make default</button>
        <button class="btn small ghost" data-action="edit">Edit</button>
        <button class="btn small danger" data-action="delete">Delete</button>
      </div>
    `;
    row.querySelector('[data-action="set-default"]')?.addEventListener('click', async () => {
      const { setDefaultTemplate } = await import('/lib/prefs.js');
      setDefaultTemplate(slug, name);
      syncTemplatesSettings();
    });
    row.querySelector('[data-action="edit"]')?.addEventListener('click', async () => {
      if (!slug) return;
      const r = await formDialog({
        title: `Edit template "${name}"`,
        fields: [{ name: "content", label: "Content", type: "textarea", monospace: true, rows: 14, value: t.content }],
        okLabel: "Save",
        wide: true,
      });
      if (!r) return;
      const { saveTemplate } = await import('/lib/prefs.js');
      saveTemplate(slug, name, { content: r.content, variables: t.variables || {}, isDefault: t.isDefault });
      syncTemplatesSettings();
      toast(`Template "${name}" updated.`);
    });
    row.querySelector('[data-action="delete"]')?.addEventListener('click', async () => {
      if (!slug) return;
      const ok = await confirmDialog({
        title: "Delete template",
        message: `Delete template "${name}"? This cannot be undone.`,
        okLabel: "Delete",
        danger: true,
      });
      if (!ok) return;
      const { deleteTemplate } = await import('/lib/prefs.js');
      deleteTemplate(slug, name);
      syncTemplatesSettings();
      toast(`Template "${name}" deleted.`);
    });
    list.append(row);
  }
}

async function notebookLockGuard() {
  // Actions on a locked-but-unlocked notebook need no prompt; the server
  // still enforces the gate.
  return slug;
}

// Notebook-level lock actions, shared by the Settings dialog, the
// sidebar's locked placeholder and the topbar's quick lock button —
// one place for the follow-up each needs, rather than three copies.
async function lockNotebook() {
  if (!slug) return;
  await actionLock({ path: "", isDir: true }, "notebook");
  await refreshNotebookLock();
}

async function relockNotebook() {
  if (!slug) return;
  await actionRelock("", "notebook");
  await refreshNotebookLock();
}

async function unlockNotebook() {
  if (!slug) return false;
  if (!(await promptUnlock("", "notebook"))) return false;
  // Not just refreshNotebookLock(): the tree redraw it triggers only
  // toggles the locked placeholder. Sections it hid while locked
  // (daily notes, tags) need their own refetch to come back, which
  // only a full refreshTree() (inside globalRefresh) does.
  await globalRefresh();
  await openHomepage();
  return true;
}

$("lock-notebook")?.addEventListener("click", lockNotebook);
$("unlock-notebook")?.addEventListener("click", unlockNotebook);
$("relock-notebook")?.addEventListener("click", relockNotebook);
$("remove-lock-notebook")?.addEventListener("click", async () => {
  if (!slug) return;
  const ok = await confirmDialog({
    title: "Remove lock",
    message: "Remove the password on this whole notebook? It will no longer be hidden.",
    okLabel: "Remove lock",
    danger: true,
  });
  if (!ok) return;
  try {
    await notesApi.removeLock(slug, "", "notebook");
    releaseScope(slug, "", "lock");
    toast("Lock removed");
    await refreshNotebookLock();
    await refreshTree();
  } catch (e) {
    toast(e.message, true);
  }
});

// Sidebar lock placeholder: unlock button shown when notebook is locked.
$("tree-unlock-btn")?.addEventListener("click", unlockNotebook);

// Topbar quick lock button, next to the notebook selector: one button
// whose icon/title/action follow notebookLock, kept in sync from
// syncLockSettings() (the single place that already reacts to every
// lock-status refresh).
function syncNotebookLockBtn() {
  const btn = $("notebook-lock-btn");
  if (!btn) return;
  btn.hidden = !slug;
  if (!slug) return;
  const { locked, unlocked } = notebookLock;
  if (!locked) {
    btn.textContent = "🔓";
    btn.classList.remove("locked-open");
    btn.setAttribute("aria-label", "Lock this notebook");
    btn.title = "Lock this notebook…";
  } else if (unlocked) {
    btn.textContent = "🔓";
    btn.classList.add("locked-open");
    btn.setAttribute("aria-label", "Lock this notebook again");
    btn.title = "Locked, open in this browser — click to lock again";
  } else {
    btn.textContent = "🔒";
    btn.classList.remove("locked-open");
    btn.setAttribute("aria-label", "Unlock this notebook");
    btn.title = "Locked — click to unlock";
  }
}

$("notebook-lock-btn")?.addEventListener("click", async () => {
  if (!slug) return;
  const { locked, unlocked } = notebookLock;
  if (!locked) await lockNotebook();
  else if (unlocked) await relockNotebook();
  else await unlockNotebook();
});

const plural = (n) => `${n} note${n === 1 ? "" : "s"}`;

// One entry point for deleting from the trash. The two things it can do
// were separate buttons that read alike; here each is spelled out.
async function cleanUpTrash() {
  if (!slug) return;
  const expiredOk = trashRetention !== RETENTION_NEVER && trashExpired > 0;
  const options = [
    {
      value: "expired",
      label: trashRetention === RETENTION_NEVER
        ? "Expired notes only — unavailable (set an automatic deletion period first)"
        : `Expired notes only — ${plural(trashExpired)} past the deletion period`,
      disabled: !expiredOk,
    },
    { value: "all", label: `Everything in the trash — ${plural(trashCount)}` },
  ];
  const r = await formDialog({
    title: "Clean up trash",
    message: "Deleted for good; this cannot be undone. The server also removes expired notes by itself, so you rarely need the first option.",
    fields: [{ name: "scope", label: "Delete", type: "select", options, value: expiredOk ? "expired" : "all" }],
    okLabel: "Delete",
    danger: true,
  });
  if (!r) return;
  await guarded(async () => {
    const res = await notesApi.purgeTrash(slug, r.scope === "all" ? { all: true } : {});
    toast(res.purged ? `Deleted ${plural(res.purged)} from the trash.` : "Nothing was due for deletion.");
    await refreshTrashSection();
  });
}

$("trash-retention")?.addEventListener("change", (e) => applyRetention(e.target.value));
$("trash-empty")?.addEventListener("click", cleanUpTrash);

// --- import / export ---

// Builds the export server-side and hands the finished archive straight
// to the browser's own download manager (Range-resumable, streams to
// disk) rather than fetching it into a JS Blob — the point for a
// notebook with many GB of resources is that nothing here has to hold
// one HTTP connection, or the whole archive, open for the duration.
async function actionExportNotebook() {
  if (!slug) return;
  await guarded(async () => {
    const { url } = await notesApi.exportNotebookReady(slug);
    downloadUrl(url, exportFileName(slug));
    toast("Export ready, download starting");
  });
}

// Render the dry-run plan (or the result) of an import.
function planNode(entries) {
  const s = summarizeImport(entries);
  const box = document.createElement("div");
  const summary = document.createElement("p");
  summary.className = "plan-summary";
  summary.textContent = describeImport(s, { dryRun: entries.__dryRun });
  box.append(summary);
  const ul = document.createElement("ul");
  ul.className = "plan-list";
  for (const e of entries) {
    if (!e || e.status === "skipped") continue;
    const li = document.createElement("li");
    const chip = document.createElement("span");
    chip.className = `chip ${e.status}`;
    chip.textContent = e.status;
    const path = document.createElement("span");
    path.className = "plan-path";
    path.textContent = e.path;
    li.append(chip, path);
    if (e.message) {
      const m = document.createElement("span");
      m.className = "plan-msg";
      m.textContent = e.message;
      li.append(m);
    }
    ul.append(li);
  }
  box.append(ul);
  return box;
}

// Uploads the archive once, in chunks, through a resumable server-side
// job (see notesApi.uploadImportArchive) instead of one single-shot
// multipart POST, so a dropped connection partway through a large
// notebook costs at most the in-flight chunk rather than the whole
// upload. The dry-run preview and the real apply both run against that
// same uploaded job — reviewing the plan never re-uploads the archive.
async function importArchive(file) {
  const jobId = await notesApi.uploadImportArchive(slug, file);
  const dry = await notesApi.completeImportJob(slug, jobId, { dryRun: true });
  const entries = dry.entries || [];
  // A .tar.gz from another app has no noteroot layout: every member
  // errors. Retry it as a foreign notes archive (#140) instead of
  // showing a wall of errors.
  if (!looksLikeNoterootExport(entries)) {
    await notesApi.cancelImportJob(slug, jobId).catch((e) => console.warn(`[import] could not cancel job ${jobId}`, e));
    return importForeignArchive(file);
  }
  entries.__dryRun = true;
  const r = await formDialog({
    title: `Import ${file.name}`,
    message: "Nothing has changed yet. Review and confirm.",
    extra: planNode(entries),
    okLabel: "Import",
    wide: true,
  });
  if (!r) {
    await notesApi.cancelImportJob(slug, jobId).catch((e) => console.warn(`[import] could not cancel job ${jobId}`, e));
    return;
  }
  await guarded(async () => {
    const res = await notesApi.completeImportJob(slug, jobId, { dryRun: false });
    await refreshTree();
    await infoDialog({
      title: "Import complete",
      message: describeImport(summarizeImport(res.entries || []), {}),
      extra: planNode(res.entries || []),
      wide: true,
    });
  });
}

// Notes exported by another app as a zip, tar or tar.gz (#140).
// The server unpacks and previews first (dry run), so nothing changes
// until the user confirms; attachments are uploaded and links rewritten
// there, and a link whose file is missing is left as written.
async function importForeignArchive(file) {
  if (!treeData) {
    console.info("[import] notebook tree not loaded yet; loading it before the archive import", { name: file.name });
    await refreshTree();
  }
  if (!treeData) {
    console.warn("[import] archive ignored: notebook tree unavailable", { name: file.name });
    toast("The notebook could not be loaded; try the import again.", true);
    return;
  }
  const choices = folderChoices(treeData).map((c) => ({
    value: c.value,
    label: `${"\u2003".repeat(c.depth)}${c.label}`,
  }));
  const pick = await formDialog({
    title: `Import ${file.name}`,
    message: "Choose where the notes should go. Existing names are kept.",
    fields: [{ name: "dest", label: "Folder", type: "select", options: choices, value: "" }],
    okLabel: "Preview",
  });
  if (!pick) return;
  await guarded(async () => {
    const dry = await notesApi.importForeignArchive(slug, file, { dest: pick.dest, dryRun: true });
    const entries = archiveEntries(dry);
    entries.__dryRun = true;
    const summary = document.createElement("p");
    summary.className = "plan-summary";
    summary.textContent = describeArchiveImport(dry.summary, { dryRun: true });
    const extra = planNode(entries);
    extra.querySelector(".plan-summary")?.replaceWith(summary);
    const ok = await formDialog({
      title: `Import ${file.name}`,
      message: "Nothing has changed yet. Review and confirm.",
      extra,
      okLabel: "Import",
      wide: true,
    });
    if (!ok) return;
    const res = await notesApi.importForeignArchive(slug, file, { dest: pick.dest });
    ensureExpanded(pick.dest);
    await refreshTree();
    const done = archiveEntries(res);
    await infoDialog({
      title: "Import complete",
      message: describeArchiveImport(res.summary),
      extra: planNode(done),
      wide: true,
    });
  });
}

// files may include non-note companions (images etc.) dropped alongside
// the note(s) being imported — see importFiles below — which resolveImportAttachments
// matches imported notes' attachment references against. Only the note
// files themselves (.md/.markdown/.txt) become new notes.
async function importMarkdown(files) {
  if (!treeData) return;
  const noteFiles = files.filter((f) => isMarkdown(f.name) || isTextFile(f.name));
  if (!noteFiles.length) return;
  const choices = folderChoices(treeData).map((c) => ({
    value: c.value,
    label: `${"\u2003".repeat(c.depth)}${c.label}`,
  }));
  const r = await formDialog({
    title: noteFiles.length === 1 ? "Import note" : `Import ${noteFiles.length} notes`,
    message: "Choose where the notes should go. Existing names are kept.",
    // Defaults to the notebook root (#95), unlike New note's contextDir():
    // the reporter called this out explicitly, since "Import file…" is
    // reached from the top toolbar, not a folder's own menu, so there is
    // no folder context to inherit from in the first place.
    fields: [{ name: "dest", label: "Folder", type: "select", options: choices, value: "" }],
    okLabel: "Import",
  });
  if (!r) return;
  await guarded(async () => {
    const taken = new Set();
    const collect = (root) => {
      for (const c of root.children || []) {
        if (c.isDir) collect(c); else taken.add(c.path);
      }
    };
    if (treeData) collect(treeData);
    let count = 0;
    let attachmentCount = 0;
    for (const file of noteFiles) {
      const name = (file.name || "note.md").replace(/\.(md|markdown|txt)$/i, "");
      const target = uniquePath(joinPath(r.dest, `${cleanRelPath(name).ok ? cleanRelPath(name).path : name}.md`), (p) => taken.has(p) || false);
      const text = await file.text();
      const resolved = await resolveImportAttachments(text, files);
      await notesApi.saveNote(slug, target, resolved.text, { createOnly: true });
      taken.add(target);
      count += 1;
      attachmentCount += resolved.resolvedCount;
    }
    ensureExpanded(r.dest);
    await refreshTree();
    const suffix = attachmentCount ? ` (${attachmentCount} attachment${attachmentCount === 1 ? "" : "s"} resolved)` : "";
    toast(`Imported ${count} note${count === 1 ? "" : "s"}${suffix}`);
  });
}

// --- import attachment resolution (#107) ---
//
// A plain-markdown import has no bundled resources.json/resources/<sha>
// the way a .tar.gz note/notebook export does: any attachment the note
// references is only a path or URL that was meaningful on the system it
// came from. For each reference found: a same-named file imported
// alongside the note is uploaded automatically; an external http(s) URL
// is fetched by the server; anything else (or a failed auto-resolution)
// falls back to resolveAttachmentDialog so the user can supply either.
// A reference the user skips is left exactly as it was in the source text.
async function resolveImportAttachments(text, siblingFiles) {
  if (!slug) return { text, resolvedCount: 0 };
  const refs = extractAttachmentRefs(text, slug);
  if (!refs.length) return { text, resolvedCount: 0 };
  let out = text;
  let resolvedCount = 0;
  for (const ref of refs) {
    let sha = await autoResolveAttachmentRef(ref, siblingFiles);
    if (!sha) {
      const chosen = await resolveAttachmentDialog(ref.target);
      if (!chosen) continue; // user skipped: leave the original reference untouched
      try {
        const res = chosen.kind === "file"
          ? await uploadResource(chosen.file)
          : await notesApi.fetchResourceFromUrl(slug, chosen.url);
        sha = res.sha;
      } catch (e) {
        toast(`Could not resolve attachment "${ref.target}": ${e.message}`, true);
        continue;
      }
    }
    out = rewriteAttachmentRef(out, ref.target, `/n/${slug}/resources/${sha}`);
    resolvedCount += 1;
  }
  return { text: out, resolvedCount };
}

// Try to resolve one reference without asking the user: an http(s) URL
// is fetched server-side; a local path/filename is matched against the
// other files imported in the same batch, by basename. Returns the new
// resource sha, or null when neither applies (or either one fails).
async function autoResolveAttachmentRef(ref, siblingFiles) {
  try {
    if (ref.kind === "http") {
      const res = await notesApi.fetchResourceFromUrl(slug, ref.target);
      return res.sha;
    }
    const match = siblingFiles.find((f) => f.name === ref.filename);
    if (!match) return null;
    const res = await uploadResource(match);
    return res.sha;
  } catch (_) {
    return null;
  }
}

/** Ask the user to resolve one unmatched attachment reference: fetch
 * from a URL, or upload a file. Resolves null when the user skips. */
async function resolveAttachmentDialog(target) {
  const r = await formDialog({
    title: "Attachment not found",
    message: `“${target}” could not be located automatically. Enter a URL to fetch it from, or upload the file.`,
    fields: [{ name: "url", label: "URL", placeholder: "https://example.com/image.png" }],
    actions: [{ label: "Upload file\u2026", name: "upload" }],
    okLabel: "Fetch",
    cancelLabel: "Skip",
  });
  if (!r) return null;
  if (r.__action === "upload") {
    const file = await pickAnyFile();
    return file ? { kind: "file", file } : null;
  }
  const url = (r.url || "").trim();
  return url ? { kind: "url", url } : null;
}

/** Open a file picker for any file type; resolves to null on cancel. */
function pickAnyFile() {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.onchange = () => resolve(input.files?.[0] || null);
    input.click();
  });
}

// Single entry point of every import (sidebar "Import file…", Settings,
// drag-and-drop): archives and notes take the same pipeline, and every
// outcome, including a refusal, is logged and shown to the user (#191).
function importFiles(files, source = "unknown") {
  const picked = describeImportFiles(files);
  if (!slug) {
    console.warn("[import] ignored: no notebook open", { source, files: picked });
    toast("Open a notebook before importing.", true);
    return;
  }
  if (!picked.length) {
    console.warn("[import] ignored: nothing selected", { source });
    return;
  }
  const plan = classifyImport(files);
  console.info("[import] selected", { source, kind: plan.kind, files: picked });
  switch (plan.kind) {
    case "foreign-archive":
      guarded(() => importForeignArchive(plan.file));
      break;
    case "archive":
      guarded(() => importArchive(plan.file));
      break;
    case "markdown":
      // Any non-note files in the same drop are attachment companions
      // (#107): resolveImportAttachments matches them against the
      // note(s)' own attachment references by filename.
      importMarkdown(plan.files);
      break;
    default:
      console.warn("[import] rejected: unsupported file type", { source, files: picked });
      toast("Import accepts .zip, .tar or .tar.gz archives, and .md or .txt files.", true);
  }
}

async function importNoteFromFile() {
  if (!slug) return;
  const input = document.createElement("input");
  input.type = "file";
  input.accept = IMPORT_ACCEPT;
  input.multiple = true;
  input.onchange = () => {
    if (input.files?.length) importFiles([...input.files], "sidebar");
    else console.info("[import] picker closed without a selection", { source: "sidebar" });
  };
  input.click();
}

// Drag-and-drop a file onto the tree to import it.
function setupTreeDropZone() {
  const side = $("sidebar");
  let depth = 0;
  side.addEventListener("dragover", (e) => {
    if (!slug || !e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    side.classList.add("drop-target");
  });
  side.addEventListener("dragenter", (e) => {
    if (!slug || !e.dataTransfer?.types?.includes("Files")) return;
    depth += 1;
  });
  side.addEventListener("dragleave", () => {
    depth = Math.max(0, depth - 1);
    if (depth === 0) side.classList.remove("drop-target");
  });
  side.addEventListener("drop", (e) => {
    if (!slug) return;
    e.preventDefault();
    depth = 0;
    side.classList.remove("drop-target");
    if (e.dataTransfer?.files?.length) importFiles(e.dataTransfer.files, "drop");
  });
}

setupTreeDropZone();

// --- theme, tree placement, phone drawer ---

const THEME_ICON = { auto: "◐", light: "☀", dark: "☾" };

function syncThemeUI() {
  const t = getTheme();
  const b = $("themebtn");
  b.textContent = THEME_ICON[t];
  b.setAttribute("aria-label", `Theme: ${t}`);
  b.title = `Theme: ${t} (click to change)`;
  const radio = q(`input[name="theme"][value="${t}"]`);
  if (radio) radio.checked = true;
}

function chooseTheme(theme) {
  const t = setTheme(theme);
  applyUserTheme(t);
  if (t === "auto") refreshPluginPanels(slug);
  syncThemeUI();
}

function syncPlacementUI() {
  const p = getPlacement();
  applyPlacement(p);
  const radio = q(`input[name="tree-placement"][value="${p}"]`);
  if (radio) radio.checked = true;
  $("treebtn").setAttribute("aria-expanded", String(isPhone() ? document.body.classList.contains("tree-open") : p !== "hidden"));
}

function setDrawer(open) {
  document.body.classList.toggle("tree-open", open);
  $("treebtn").setAttribute("aria-expanded", String(open));
}

$("themebtn")?.addEventListener("click", () => chooseTheme(nextTheme(getTheme())));
$("treebtn")?.addEventListener("click", () => {
  if (isPhone()) setDrawer(!document.body.classList.contains("tree-open"));
  else { togglePlacement(); syncPlacementUI(); }
});
$("tree-scrim")?.addEventListener("click", () => setDrawer(false));
window.matchMedia("(max-width: 720px)").addEventListener?.("change", (e) => {
  if (!e.matches) setDrawer(false);
  syncPlacementUI();
  syncPhoneLayout();
});

// Phone view (#83): the notebook picker moves into the sidebar, split view
// closes, the search dialog closes when leaving, and the note bar swaps
// between inline actions and the dropdown.
function syncPhoneLayout() {
  const phone = isPhone();
  const sel = $("notebooks");
  const home = phone ? $("sidebar-notebook") : document.querySelector("header.topbar");
  if (sel && home && sel.parentElement !== home) {
    if (phone) home.append(sel);
    else $("notebook-lock-btn")?.before(sel);
  }
  if (phone) {
    document.body.dataset.phone = "on";
    if (splitOpen) setSplitOpen(false);
  } else {
    delete document.body.dataset.phone;
    closeSearchPopup();
  }
  drawTagsCollapsed();
  drawCollectionsCollapsed();
  drawDailyNotesCollapsed();
  drawTrashCollapsed();
  setView(view);
  applyTopbarLayout(getTopbarLayout());
}
syncPhoneLayout();

// Phone sheets (ADR 0011): the tree and the table of contents take the whole
// sheet; the other sections are views on a bottom tab bar. The dock exists on
// every screen size; style.css only acts on it in the phone layout.
const dockBySheet = {
  sidebar: createDock({
    root: $("sidebar"),
    label: "Sidebar views",
    // a selection made in the tree would be invisible on another view
    onSelect: (id) => { if (id !== "notes") clearMultiNotes(); },
    views: [
      {
        id: "notes", label: "Notes", icon: "🗒", always: true,
        els: ["bookmarks-section", "multi-bar", "tree-tools", "tree-locked", "tree", "tree-status"].map($),
      },
      { id: "daily-notes", label: "Daily", icon: "📅", els: [$("daily-notes-section")] },
      { id: "tags", label: "Tags", icon: "🏷", els: [$("tags-section")] },
      { id: "collections", label: "Collections", icon: "🗂", els: [$("collections-section")] },
      { id: "trash", label: "Trash", icon: "🗑", els: [$("trash-section")] },
    ],
  }),
  readpane: createDock({
    root: $("readpane"),
    label: "Note panel views",
    views: [
      { id: "contents", label: "Contents", icon: "☰", els: [$("rp-toc")] },
      { id: "links", label: "Links", icon: "🔗", els: [$("rp-out"), $("rp-back")] },
      { id: "tags", label: "Tags", icon: "🏷", els: [$("rp-tags")] },
      { id: "info", label: "Info", icon: "ⓘ", els: [$("rp-source"), $("rp-frontmatter")] },
    ],
  }),
};
// Settings (#167) fires this after the user changes the layout.
window.addEventListener("nr:topbar-layout", () => applyTopbarLayout(getTopbarLayout()));

$("noteactionsbtn")?.addEventListener("click", () => {
  const btn = $("noteactionsbtn");
  const r = btn.getBoundingClientRect();
  showMenu(r.left, r.bottom + 4, noteActionItems({
    copy: () => $("copybtn").click(),
    history: () => $("historybtn").click(),
    edit: () => $("editbtn").click(),
  }));
});

qa('input[name="theme"]').forEach((r) => r.addEventListener("change", () => chooseTheme(r.value)));
qa('input[name="tree-placement"]').forEach((r) => r.addEventListener("change", () => {
  setPlacement(r.value);
  syncPlacementUI();
}));

// --- settings modal ---

const SETTING_KEYS = Object.keys(getSettings());

function applyPreferences() {
  const s = getSettings();
  document.body.dataset.font = s.fontSize;
  document.body.dataset.width = s.readingWidth;
  document.body.dataset.arrowSize = s.headingArrowSize;
  document.body.dataset.counts = s.treeCounts;
  document.documentElement.lang = s.language;
  const sidebarLocked = s.sidebarSectionsLocked !== "off";
  document.body.dataset.sidebarLocked = sidebarLocked ? "on" : "off";
  for (const handleId of Object.values(SIDEBAR_DRAG_HANDLE)) {
    const el = $(handleId);
    if (el) el.draggable = !sidebarLocked;
  }
  $("statusbar").hidden = s.statusBar !== "on";
  applyStatusFields();
  applyReadPane();
  if (editing && editing.mode === "textarea") {
    applyEditorPrefs();
    updateLineGutter($("editbody"), $("editgutter"), $("editmirror"));
  }
  if (current && !editing) {
    applyExternalLinkTargets($("note"));
    refreshViewStatus();
  }
}

function applyStatusFields() {
  const fields = getStatusFields();
  for (const field of STATUS_FIELDS) {
    const el = q(`#statusbar [data-sb="${field}"]`);
    if (el) el.hidden = !fields[field];
  }
}

// The startpage box reads "_blank" while none is set (typing it, or
// nothing, clears the setting).
const NO_STARTPAGE = "_blank";

// Bind every control carrying a data-setting attribute to the registry.
// Rebuilt on every settings open (cheap, and keeps the "Server default"
// label fresh if /healthz's fetch finishes after the modal's first
// open). Options come from the runtime's own IANA database rather than
// a hardcoded list; older browsers without Intl.supportedValuesOf fall
// back to just the browser's own detected zone.
function populateTimezoneSelect() {
  const sel = $("timezone-select");
  if (!sel) return;
  const current = getSetting("timezone");
  const zones = typeof Intl.supportedValuesOf === "function"
    ? Intl.supportedValuesOf("timeZone")
    : [Intl.DateTimeFormat().resolvedOptions().timeZone].filter(Boolean);
  sel.replaceChildren();
  const def = document.createElement("option");
  def.value = "";
  def.textContent = serverTimezone ? `Server default (${serverTimezone})` : "Server default";
  sel.append(def);
  for (const z of zones) {
    const o = document.createElement("option");
    o.value = z;
    o.textContent = z;
    sel.append(o);
  }
  sel.value = current;
}

function syncSettingsForm() {
  populateTimezoneSelect();
  const tb = $("topbar-settings");
  if (tb) renderTopbarSettings(tb, { isAvailable: topbarItemAvailable });
  for (const key of SETTING_KEYS) {
    const el = q(`[data-setting="${key}"]`);
    if (!el) continue;
    if (el.type === "checkbox") el.checked = getSetting(key) === "on";
    else el.value = getSetting(key);
  }
  const fields = getStatusFields();
  for (const field of STATUS_FIELDS) {
    const el = q(`[data-status-field="${field}"]`);
    if (el) el.checked = fields[field];
  }
  const pref = getEditorPreference();
  const radio = q(`input[name="editor-mode"][value="${pref}"]`);
  if (radio) radio.checked = true;
  const home = $("homepage-path");
  if (home) {
    home.value = slug ? (getHomepage(slug) || NO_STARTPAGE) : "";
    home.disabled = !slug;
  }
  syncThemeUI();
  syncPlacementUI();
  syncSidebarSectionsSettings();
  updateVimStatus();
  syncVimrcInfo();
  updateServerInfo();
  updateIntegrationsInfo();
  syncTrashSettings();
  refreshTrashSection();
  syncLockSettings();
  refreshNotebookLock();
  refreshEncryption();
  syncTemplatesSettings();
  renderKeybindings();
  renderPluginsSection();
  updateOfflineCacheSize();
}

/** Settings > Offline > the total size of the offline cache (#126). */
async function updateOfflineCacheSize() {
  const el = $("offline-cache-size");
  if (!el) return;
  el.textContent = "Calculating…";
  const size = await offlineCacheSize();
  if ($("offline-cache-size") !== el) return; // settings DOM was replaced meanwhile
  el.textContent = humanBytes(size);
}

function updateVimStatus() {
  const state = getVimModeState();
  const st = $("cb-status");
  st.textContent = state.enabled ? "Enabled" : "Disabled";
  st.className = state.enabled ? "status-value enabled" : "status-value disabled";
  $("cb-failures").textContent = String(state.failures);
  $("cb-lastfail").textContent = state.lastFailure ? formatDateTime(new Date(state.lastFailure), effectiveTimezone()) : "Never";
}

async function updateServerInfo() {
  const dl = $("server-info");
  if (!dl) return;
  if (!slug) {
    dl.replaceChildren(infoRow("Status", "Open a notebook to see its storage."));
    return;
  }
  dl.replaceChildren(infoRow("Notebook", slug), infoRow("Storage", "Loading…"));
  try {
    const s = await notesApi.resourceStats(slug);
    if ($("server-info") !== dl || !slug) return;
    const used = Number(s.usedBytes) || 0;
    const reserved = Number(s.reservedBytes) || 0;
    const quota = Number(s.quotaBytes) || 0;
    // journal is a state→count map, not a number (Number(map) === 0).
    const counts = (s.journal && typeof s.journal === "object") ? s.journal : {};
    const pending = Number(counts.pending) || 0;
    const rows = [
      infoRow("Notebook", slug),
      infoRow("File storage", s.backend === "s3" ? "S3 bucket" : "Server disk"),
      infoRow("Uploads stored", humanBytes(used)),
    ];
    if (reserved > 0) rows.push(infoRow("Uploading now", humanBytes(reserved)));
    rows.push(
      infoRow("Upload limit", quota > 0 ? humanSizePair(used + reserved, quota) : "none (unlimited)"),
      infoRow("Unfinished uploads", String(pending)),
    );
    // Show which external integrations are active.
    const integ = await fetchIntegrationStatus().catch((e) => {
      console.warn("[integrations] status check failed; showing \"none\" even if some are actually configured", e);
      return {};
    });
    if ($("server-info") !== dl || !slug) return;
    const integParts = [];
    if (integ.s3) integParts.push("S3");
    if (integ.karakeep) integParts.push("Karakeep");
    if (integ.slink) integParts.push("Slink");
    rows.push(infoRow("Integrations", integParts.length ? integParts.join(", ") : "none"));
    dl.replaceChildren(...rows);
    if (quota > 0) dl.append(meterFor(used, quota));
  } catch (e) {
    if ($("server-info") === dl) dl.replaceChildren(infoRow("Notebook", slug), infoRow("Storage", e.message));
  }
}

const INTEGRATIONS = [["s3", "S3 / MinIO"], ["slink", "Slink"], ["karakeep", "Karakeep"]];
let integrationStatus = {};

// Fill one integration's badge from a check result. Not configured has
// no result ("none") and so no badge; the row's text says it already.
function applyIntegrationBadge(key, res) {
  const el = document.querySelector(`#integrations-info [data-integration="${key}"]`);
  if (!el) return;
  if (res.state === "none") { el.remove(); return; }
  const on = res.state === "enabled";
  el.className = `plugin-badge ${on ? "badge-ok" : "badge-err"}`;
  el.textContent = on ? "Enabled" : `Disabled: ${res.reason}`;
}

// Toggles and the bookmarks button follow the integration's health: a
// configured integration whose check failed is unavailable, with the
// reason on hover (#197).
function syncIntegrationControls() {
  const usable = (key) => isIntegrationUsable(integrationStatus, key);
  const why = (key) => {
    const h = integrationHealth(key);
    return h?.state === "disabled" ? `${INTEGRATIONS.find(([k]) => k === key)[1]} is disabled: ${h.reason}` : "";
  };
  const set = (id, key) => {
    const el = $(id);
    if (!el) return;
    el.disabled = !usable(key);
    el.title = why(key);
  };
  set("integ-slink-use", "slink");
  set("integ-karakeep-use", "karakeep");
  // The bookmark manager lists what is already in notes, so archiving
  // being switched off does not matter; a failed Karakeep does.
  set("bookmarks-manage", "karakeep");
}

// Check every configured integration once, in parallel, and keep the
// feature gates in step with the results.
function checkIntegrations(integ) {
  integrationStatus = integ;
  syncIntegrationControls();
  return Promise.all(INTEGRATIONS.map(([key]) => probeIntegration(key, !!integ[key]).then((res) => {
    applyIntegrationBadge(key, res);
    syncIntegrationControls();
  })));
}

async function updateIntegrationsInfo() {
  const dl = $("integrations-info");
  if (!dl) return;
  // Reset the cache so opening settings always shows fresh state.
  resetIntegrationStatus();
  const integ = await fetchIntegrationStatus().catch((e) => {
    console.warn("[integrations] status check failed; showing \"Not configured\" for everything", e);
    return {};
  });
  dl.replaceChildren(...INTEGRATIONS.map(([key, label]) => integrationRow(key, label, !!integ[key])));
  renderCapabilities($("s3-capabilities"), integ.s3 ? integ.s3Probe : null);
  const probeBtn = $("probe-s3");
  if (probeBtn) probeBtn.disabled = !integ.s3;
  // Test buttons need a configured integration to test.
  for (const [key] of INTEGRATIONS) {
    const btn = $(`test-${key}`);
    if (btn) btn.disabled = !integ[key];
  }
  await checkIntegrations(integ);
}

// Test button: runs the same check as the badge, so the badge and every
// gated feature recover (or fail) together without a reload.
function wireConnectionTest(key, label) {
  $(`test-${key}`)?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = "Testing…";
    const res = await probeIntegration(key, true);
    applyIntegrationBadge(key, res);
    syncIntegrationControls();
    if (res.state === "enabled") {
      btn.textContent = "✓ Connected";
      toast(`${label} connection OK.`);
    } else {
      btn.textContent = "✗ Failed";
      toast(`${label} test failed: ${res.reason}`, true);
    }
    setTimeout(() => { btn.textContent = "Test connection"; btn.disabled = false; }, 3000);
  });
}
for (const [key, label] of INTEGRATIONS) wireConnectionTest(key, label.split(" ")[0]);

// Probe again (#236): the server records the result; the list is redrawn.
$("probe-s3")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  btn.textContent = "Probing…";
  try {
    const res = await notesApi.probeS3();
    renderCapabilities($("s3-capabilities"), res.probe);
    resetIntegrationStatus(); // the live region announces the result; no toast on top
  } catch (err) {
    toast(`Probe failed: ${err.message}`, true);
  } finally {
    btn.textContent = "Probe again";
    btn.disabled = false;
  }
});

// Change the object store location (#252): check, then confirm one choice.
function storageChangeLocation() {
  return {
    endpoint: $("sc-endpoint").value.trim(),
    bucket: $("sc-bucket").value.trim(),
    region: $("sc-region").value.trim(),
    pathStyle: $("sc-pathstyle").checked,
  };
}

async function refreshStorageChangePending() {
  const box = $("storage-change-pending");
  if (!box) return;
  const st = await readStorageChange().catch(() => null);
  box.hidden = !st?.pending;
  $("sc-cancel").hidden = !st?.pending;
  if (st?.pending) box.textContent = `A change (${st.choice}) is queued and takes effect when NoteRoot restarts.`;
}

$("sc-check")?.addEventListener("click", async () => {
  const result = $("sc-result");
  result.textContent = "Checking…";
  renderChangeOptions($("sc-options"), null, () => {});
  try {
    const loc = storageChangeLocation();
    const answer = await checkStorageChange(loc);
    result.textContent = "";
    renderChangeOptions($("sc-options"), answer, async (choice) => {
      result.textContent = "Applying…";
      try {
        const done = await confirmStorageChange(loc, choice);
        renderChangeOptions($("sc-options"), null, () => {});
        result.textContent = done.message;
        refreshStorageChangePending();
      } catch (err) {
        result.textContent = `Not applied: ${err.message}`;
      }
    });
  } catch (err) {
    result.textContent = `Check failed: ${err.message}`;
  }
});

$("sc-cancel")?.addEventListener("click", async () => {
  await cancelStorageChange().catch(() => {});
  $("sc-result").textContent = "The queued change was cancelled; the current location stays.";
  refreshStorageChangePending();
});

refreshStorageChangePending();

function humanBytes(n) {
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v >= 10 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

function humanSizePair(used, quota) {
  return `${humanBytes(used)} of ${humanBytes(quota)}`;
}

// Row for one integration: its configured state plus a status badge
// (text, not colour alone) that probeIntegration later fills in.
function integrationRow(key, label, configured) {
  const frag = infoRow(label, configured ? "Configured" : "Not configured");
  if (!configured) return frag;
  const badge = document.createElement("span");
  badge.dataset.integration = key;
  badge.className = "plugin-badge badge-off";
  badge.textContent = "Checking…";
  badge.setAttribute("role", "status");
  frag.querySelector("dd").append(" ", badge);
  return frag;
}

function infoRow(label, value) {
  const frag = document.createDocumentFragment();
  const dt = document.createElement("dt");
  dt.textContent = label;
  const dd = document.createElement("dd");
  dd.textContent = value;
  frag.append(dt, dd);
  return frag;
}

function meterFor(used, quota) {
  const dd = document.createElement("dd");
  const meter = document.createElement("div");
  const pct = quota > 0 ? Math.min(100, Math.round((used / quota) * 100)) : 0;
  meter.className = pct >= 90 ? "meter high" : "meter";
  const fill = document.createElement("span");
  fill.style.width = `${pct}%`;
  meter.append(fill);
  dd.append(meter);
  return dd;
}

function openSettingsModal(section) {
  $("settings-modal").hidden = false;
  syncSettingsForm();
  if (section) focusSettingsSection(section);
}

function closeSettingsModal() {
  $("settings-modal").hidden = true;
}

function focusSettingsSection(id) {
  const sec = document.getElementById(id);
  if (sec) sec.scrollIntoView({ block: "start" });
}

$("settingsbtn")?.addEventListener("click", () => openSettingsModal());
$("settings-close")?.addEventListener("click", closeSettingsModal);
$("settings-modal")?.querySelector(".modal-backdrop")?.addEventListener("click", closeSettingsModal);

$("reload-lua-plugins")?.addEventListener("click", async () => {
  if (!slug) return;
  await guarded(async () => {
    await fetch(`/n/${encodeURIComponent(slug)}/plugins/reload`, {
      method: "POST",
      headers: { "X-CSRF-Token": "1" },
    });
    renderPluginsSection();
    refreshPluginPanels(slug);
    toast("Server-side (Lua) plugins reloaded.");
  });
});

// Setting controls: any [data-setting] change persists and applies.
document.addEventListener("change", (e) => {
  const el = e.target.closest?.("[data-setting]");
  if (!el) return;
  const key = el.dataset.setting;
  const value = el.type === "checkbox" ? (el.checked ? "on" : "off") : el.value;
  setSetting(key, value);
  applyPreferences();
  // The daily-notes folder name controls which folder is hidden from the
  // main tree and shown in the daily-notes section — refresh both.
  if (key === "dailyNotesFolder") globalRefresh();
  if (key === "hiddenFolders") drawTree();
  // Trash rows carry their "deleted at" moment in a tooltip, formatted
  // with this setting — redraw so a change doesn't need a reload.
  if (key === "timezone") drawTrashList();
});

document.addEventListener("change", (e) => {
  const el = e.target.closest?.("[data-status-field]");
  if (!el) return;
  setStatusField(el.dataset.statusField, el.checked);
  applyStatusFields();
});

qa('input[name="editor-mode"]').forEach((radio) => {
  radio.addEventListener("change", () => setEditorPreference(radio.value));
});

// --- startpage (per notebook, browser-local) ---

function saveHomepageFromInput() {
  if (!slug) return;
  const typed = ($("homepage-path")?.value || "").trim();
  const v = setHomepage(slug, typed === NO_STARTPAGE ? "" : typed);
  if ($("homepage-path")) $("homepage-path").value = v || NO_STARTPAGE;
  toast(v ? `Startpage: ${v}` : "Startpage cleared.");
}

$("homepage-path")?.addEventListener("change", saveHomepageFromInput);
$("homepage-use-current")?.addEventListener("click", () => {
  if (!slug || !current) {
    toast("Open a note first.", true);
    return;
  }
  if ($("homepage-path")) $("homepage-path").value = current;
  saveHomepageFromInput();
});
$("homepage-clear")?.addEventListener("click", () => {
  if ($("homepage-path")) $("homepage-path").value = "";
  saveHomepageFromInput();
});

$("settings-modal")?.querySelectorAll(".settings-nav button").forEach((btn) => {
  btn.addEventListener("click", () => {
    focusSettingsSection(btn.dataset.target);
    for (const b of qa("#settings-modal .settings-nav button")) b.classList.toggle("active", b === btn);
  });
});


$("reset-vim")?.addEventListener("click", () => {
  resetVimCircuitBreaker();
  updateVimStatus();
  toast("Vim mode re-enabled.");
});

$("export-notebook")?.addEventListener("click", actionExportNotebook);
$("import-notes")?.addEventListener("click", () => $("import-file").click());
$("import-file")?.addEventListener("change", (e) => {
  if (e.target.files?.length) importFiles(e.target.files, "settings");
  e.target.value = "";
});

$("create-backup")?.addEventListener("click", () => guarded(async () => {
  const m = await notesApi.createBackup(slug);
  const box = document.createElement("div");
  const rows = [
    ["Created", m.createdAt ? formatDateTime(new Date(m.createdAt), effectiveTimezone()) : "—"],
    ["Bundle", m.bundlePath || "—"],
    ["State", m.statePath || "—"],
  ];
  const dl = document.createElement("dl");
  dl.className = "info-list";
  for (const [k, v] of rows) dl.append(infoRow(k, v));
  box.append(dl);
  if (Array.isArray(m.errors) && m.errors.length) {
    const p = document.createElement("p");
    p.className = "help-text";
    p.textContent = `Warnings: ${m.errors.join("; ")}`;
    box.append(p);
  }
  await infoDialog({ title: "Backup complete", message: "A full snapshot was written on the server.", extra: box });
}));

$("clear-drafts")?.addEventListener("click", async () => {
  const n = clearDrafts();
  toast(n ? `Cleared ${n} draft${n === 1 ? "" : "s"}.` : "No drafts to clear.");
  updateServerInfo();
});

$("reset-prefs")?.addEventListener("click", () => {
  resetPreferences();
  applyPreferences();
  applyUserTheme(getTheme());
  applyPlacement(getPlacement());
  syncSettingsForm();
  drawTree();
  toast("Preferences reset.");
});

$("export-prefs")?.addEventListener("click", () => {
  const data = exportPreferences();
  const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: "application/json" });
  const day = new Date().toISOString().slice(0, 10);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `noteroot-prefs-${day}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast("Preferences exported.");
});

$("import-prefs")?.addEventListener("click", () => $("import-prefs-file")?.click());
$("import-prefs-file")?.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    toast("That file is not valid JSON.", true);
    return;
  }
  const res = importPreferences(data);
  if (res.error) {
    toast(res.error, true);
    return;
  }
  applyPreferences();
  applyUserTheme(getTheme());
  applyPlacement(getPlacement());
  if (treeData) drawTree();
  syncSettingsForm();
  toast(res.skipped
    ? `Imported ${res.imported} preference${res.imported === 1 ? "" : "s"} (${res.skipped} skipped).`
    : `Imported ${res.imported} preference${res.imported === 1 ? "" : "s"}.`);
});

$("open-help")?.addEventListener("click", () => { closeSettingsModal(); openHelp(); });

// --- help overlay ---

function openHelp({ welcome = false } = {}) {
  renderHelp($("help-body"), { welcome });
  $("help-modal").hidden = false;
  $("help-done").textContent = welcome ? "Got it" : "Close";
  $("help-done").focus();
  if (welcome) markHelpSeen();
}

function closeHelp() {
  $("help-modal").hidden = true;
}

$("helpbtn")?.addEventListener("click", () => openHelp());
$("help-close")?.addEventListener("click", closeHelp);
$("help-done")?.addEventListener("click", closeHelp);
$("help-modal")?.querySelector(".modal-backdrop")?.addEventListener("click", closeHelp);

// First visit: open the guide once, automatically.
let welcomeShown = false;
function maybeWelcome() {
  if (welcomeShown || isHelpSeen()) return;
  welcomeShown = true;
  openHelp({ welcome: true });
}

// --- keybindings editor (Settings → Shortcuts) ---

const MOD_LABEL = "Ctrl/⌘";

function bindingChips(binding) {
  if (!binding) return [];
  const parts = [];
  if (binding.ctrl) parts.push(MOD_LABEL);
  if (binding.alt) parts.push("Alt");
  if (binding.shift) parts.push("Shift");
  parts.push(binding.key === "Escape" ? "Esc" : binding.key);
  return parts;
}

/** True when two bindings (possibly one bare default) are equivalent. */
function sameBinding(a, b) {
  if (!a || !b) return !a && !b;
  return String(a.key).toLowerCase() === String(b.key).toLowerCase()
    && Boolean(a.ctrl) === Boolean(b.ctrl)
    && Boolean(a.shift) === Boolean(b.shift)
    && Boolean(a.alt) === Boolean(b.alt);
}

function specFromEvent(e) {
  if (e.key === "Escape") return { cancel: true };
  if (e.key === "Backspace" || e.key === "Delete") return null;
  const key = e.key;
  if (["Control", "Meta", "Alt", "Shift"].includes(key)) return undefined;
  const named = key.length !== 1;
  return {
    key: named ? key : key.toLowerCase(),
    ctrl: Boolean(e.ctrlKey || e.metaKey),
    shift: Boolean(e.shiftKey),
    alt: Boolean(e.altKey),
  };
}

function findConflict(bindings, action, spec) {
  if (!spec) return null;
  for (const [other, b] of Object.entries(bindings)) {
    if (other === action || !b) continue;
    if (
      String(b.key).toLowerCase() === String(spec.key).toLowerCase()
      && Boolean(b.ctrl) === Boolean(spec.ctrl)
      && Boolean(b.shift) === Boolean(spec.shift)
      && Boolean(b.alt) === Boolean(spec.alt)
    ) return other;
  }
  return null;
}

function renderPluginsSection() {
  const uiList = $("ui-plugins-list");
  const luaList = $("lua-plugins-list");
  if (!uiList) return;

  // Front-end plugins
  uiList.replaceChildren();
  for (const plugin of pluginRegistry.list()) {
    const row = document.createElement("div");
    row.className = "plugin-row";

    const label = document.createElement("label");
    label.className = "plugin-toggle-label";

    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.checked = slug ? getUiPluginEnabled(slug, plugin.id) : false;
    toggle.disabled = !slug;
    toggle.addEventListener("change", () => {
      if (!slug) return;
      setUiPluginEnabled(slug, plugin.id, toggle.checked);
      syncPlugins(slug);
    });

    const nameSpan = document.createElement("span");
    nameSpan.className = "plugin-name";
    nameSpan.textContent = plugin.name;

    const descSpan = document.createElement("span");
    descSpan.className = "plugin-desc";
    descSpan.textContent = plugin.description;

    label.append(toggle, nameSpan);
    row.append(label, descSpan);
    uiList.append(row);
  }

  // Lua plugins (async refresh)
  if (!luaList) return;
  luaList.replaceChildren();
  if (!slug) {
    const p = document.createElement("p");
    p.className = "help-text muted";
    p.textContent = "Open a notebook to view its server-side (Lua) plugins.";
    luaList.append(p);
    return;
  }
  fetch(`/n/${encodeURIComponent(slug)}/plugins`, { headers: { Accept: "application/json" } })
    .then((r) => r.ok ? r.json() : [])
    .then((infos) => {
      luaList.replaceChildren();
      if (!infos.length) {
        const p = document.createElement("p");
        p.className = "help-text muted";
        p.textContent = "No server-side (Lua) plugins found.";
        luaList.append(p);
        return;
      }
      for (const info of infos) luaList.append(luaPluginRow(info));
    })
    .catch((e) => console.warn(`[plugins] could not list Lua plugins for "${slug}"`, e));
}

function renderKeybindings() {
  const list = $("keybindings-list");
  if (!list) return;
  const bindings = getKeybindings();
  const rows = [];
  for (const action of Object.keys(DEFAULT_KEYBINDINGS)) {
    const row = document.createElement("div");
    row.className = "keybinding-row";
    row.setAttribute("role", "listitem");
    row.dataset.action = action;

    const label = document.createElement("span");
    label.className = "keybinding-label";
    label.textContent = KEYBINDING_LABELS[action] || action;

    const capture = document.createElement("button");
    capture.type = "button";
    capture.className = "keybinding-capture";
    fillCapture(capture, bindings[action]);

    const reset = document.createElement("button");
    reset.type = "button";
    reset.className = "keybinding-reset";
    reset.textContent = "↺";
    reset.title = "Reset to default";
    reset.setAttribute("aria-label", `Reset ${label.textContent}`);
    reset.hidden = sameBinding(bindings[action], DEFAULT_KEYBINDINGS[action]);
    reset.addEventListener("click", () => {
      resetKeybindings(action);
      renderKeybindings();
    });

    capture.addEventListener("click", () => beginCapture(action, capture));

    row.append(label, capture, reset);
    rows.push(row);
  }
  list.replaceChildren(...rows);
}

function fillCapture(btn, binding) {
  btn.replaceChildren();
  btn.classList.remove("capturing", "kb-empty", "kb-conflict");
  if (!binding) {
    btn.classList.add("kb-empty");
    btn.textContent = "Unbound";
    return;
  }
  const chips = bindingChips(binding);
  chips.forEach((c, i) => {
    if (i) {
      const plus = document.createElement("span");
      plus.className = "kb-plus";
      plus.textContent = "+";
      btn.append(plus);
    }
    const kbd = document.createElement("kbd");
    kbd.textContent = c;
    btn.append(kbd);
  });
}

let capturing = null;

function beginCapture(action, btn) {
  if (capturing) endCapture(false);
  capturing = { action, btn };
  btn.replaceChildren(document.createTextNode("Press keys…"));
  btn.classList.add("capturing");
  window.addEventListener("keydown", onCaptureKey, true);
}

function endCapture(applied) {
  if (!capturing) return;
  window.removeEventListener("keydown", onCaptureKey, true);
  capturing = null;
  if (!applied) renderKeybindings();
}

function onCaptureKey(e) {
  e.preventDefault();
  e.stopPropagation();
  const spec = specFromEvent(e);
  if (spec === undefined) return;
  if (spec && spec.cancel) {
    endCapture(false);
    return;
  }
  const { action } = capturing;
  setKeybinding(action, spec);
  if (spec) {
    const conflict = findConflict(getKeybindings(), action, spec);
    if (conflict) toast(`“${KEYBINDING_LABELS[conflict] || conflict}” uses the same keys as well.`, true);
  }
  endCapture(true);
  renderKeybindings();
}

$("keybindings-reset")?.addEventListener("click", () => {
  resetKeybindings();
  renderKeybindings();
  toast("Keyboard shortcuts reset to defaults.");
});

// --- shortcuts manager (separate window, like attachments) ---

function openShortcutsModal() {
  const m = $("shortcuts-modal");
  if (m) m.hidden = false;
  renderKeybindings();
}

function closeShortcutsModal() {
  const m = $("shortcuts-modal");
  if (m) m.hidden = true;
  if (capturing) endCapture(false);
}

$("shortcuts-manage")?.addEventListener("click", () => {
  closeSettingsModal();
  openShortcutsModal();
});
$("shortcuts-close")?.addEventListener("click", closeShortcutsModal);
$("shortcuts-modal")?.querySelector(".modal-backdrop")?.addEventListener("click", closeShortcutsModal);

// --- vimrc editor (separate plain-text window) ---

function openVimrcModal() {
  $("vimrc-body").value = getVimrc();
  $("vimrc-modal").hidden = false;
  $("vimrc-body").focus();
}

function closeVimrcModal() {
  $("vimrc-modal").hidden = true;
  syncVimrcInfo();
}

function syncVimrcInfo() {
  const el = $("vimrc-info");
  if (!el) return;
  const lines = getVimrc().split("\n").filter((l) => l.trim()).length;
  el.textContent = lines
    ? `${lines} line${lines === 1 ? "" : "s"} set. Applies the next time Vim starts.`
    : "No vimrc set. Applies the next time Vim starts.";
}

$("multi-move")?.addEventListener("click", moveMultiNotes);
$("multi-delete")?.addEventListener("click", deleteMultiNotes);
$("multi-clear")?.addEventListener("click", clearMultiNotes);
$("multi-download")?.addEventListener("click", () => actionDownloadSelection([...multiSelected], false));
$("multi-download-more")?.addEventListener("click", (e) => {
  e.stopPropagation();
  const caret = e.currentTarget;
  const r = caret.getBoundingClientRect();
  caret.setAttribute("aria-expanded", "true");
  const run = (fn) => () => { caret.setAttribute("aria-expanded", "false"); fn(); };
  showMenu(r.left, Math.min(r.bottom + 4, window.innerHeight - 80), [
    { label: "Download", onSelect: run(() => actionDownloadSelection([...multiSelected], false)) },
    { label: "Download with attachments", onSelect: run(() => actionDownloadSelection([...multiSelected], true)) },
  ]);
  const reset = () => { caret.setAttribute("aria-expanded", "false"); document.removeEventListener("pointerdown", reset, true); };
  document.addEventListener("pointerdown", reset, true);
});

$("edit-vimrc")?.addEventListener("click", openVimrcModal);
$("vimrc-cancel")?.addEventListener("click", closeVimrcModal);
$("vimrc-close")?.addEventListener("click", closeVimrcModal);
$("vimrc-modal")?.querySelector(".modal-backdrop")?.addEventListener("click", closeVimrcModal);
$("vimrc-save")?.addEventListener("click", () => {
  setVimrc($("vimrc-body").value);
  closeVimrcModal();
  toast("vimrc saved. It applies the next time Vim starts.");
});
$("vimrc-clear")?.addEventListener("click", () => { $("vimrc-body").value = ""; $("vimrc-body").focus(); });
// Tab types a tab here: it is a config file, not a form.
$("vimrc-body")?.addEventListener("keydown", (e) => {
  if (e.key !== "Tab") return;
  e.preventDefault();
  const ta = e.target;
  ta.setRangeText("\t", ta.selectionStart, ta.selectionEnd, "end");
});

// --- global Escape / modal close ---

// Esc closes the innermost thing: an overlay, then the phone drawer,
// then whatever the pane shows. Dialogs and menus handle their own Esc
// first (and stop it), Vim keeps its Esc for mode switching, and the
// Vim editor is never closed by a stray key: Done is the way out.
// In the plain-text editor Esc saves and closes (there is no other key
// that could mean "leave insert mode" here).
window.addEventListener("keydown", (e) => {
  if (!matchesBinding(e, getKeybindings()["close-note"]) || e.defaultPrevented) return;
  if (!$("vimrc-modal").hidden) closeVimrcModal();
  else if (!$("help-modal").hidden) closeHelp();
  else if (!$("settings-modal").hidden) closeSettingsModal();
  else if (!$("attachments-modal").hidden) closeAttachmentsModal();
  else if (!$("bookmarks-modal").hidden) closeBookmarksModal();
  else if (!$("shortcuts-modal").hidden) closeShortcutsModal();
  else if (!$("history-modal").hidden) closeHistoryWindow();
  else if (isPhone() && document.body.classList.contains("tree-open")) setDrawer(false);
  else if (splitSession && (e.target === $("split-body")
    || (e.target && e.target.closest && e.target.closest("#split-pane")))) {
    // The second pane's plain-text editor: Esc = save and close.
    e.preventDefault();
    saveAndCloseSplit();
  }
  else if (editing && editing.mode === "textarea") {
    // Plain-text editor: Esc = save and close, like Vim's :wq.
    e.preventDefault();
    saveAndCloseEditor();
  }
  // Esc on the homepage itself does nothing: closing it would just
  // reopen it.
  else if (!editing && !isTypingTarget(e.target) && view !== "empty"
    && (view === "trash" || current !== resolveHomepage(getHomepage(slug)))) closeNote();
});

// --- reader vim navigation (j/k) ---

// While reading a note, j/k step to the next/previous note in tree
// order, matching the Vim editor's motions. Ignored while typing, in
// the editor, in search results, or when a modal is open.
window.addEventListener("keydown", (e) => {
  if (editing || e.defaultPrevented) return;
  if (view !== "read" || isTypingTarget(e.target)) return;
  if (!$("help-modal").hidden || !$("settings-modal").hidden || !$("attachments-modal").hidden || !$("bookmarks-modal").hidden || !$("vimrc-modal").hidden) return;
  if (document.querySelector(".ctx-menu")) return;
  const kb = getKeybindings();
  let delta = 0;
  if (matchesBinding(e, kb["next-note"])) delta = 1;
  else if (matchesBinding(e, kb["prev-note"])) delta = -1;
  else return;
  e.preventDefault();
  navigateNotes(delta);
});

// --- boot ---

applyUserTheme(getTheme());
applyPlacement(getPlacement());
syncThemeUI();
syncPlacementUI();
applyPreferences();
window.matchMedia("(max-width: 720px)").addEventListener?.("change", applyPreferences);

boot()
  .then(() => maybeWelcome())
  .catch((e) => {
    $("note").replaceChildren(emptyState({ icon: "⚠️", title: "Could not start", body: e.message }));
  });

// Expose a couple of helpers for debugging in the console.
window.nr = { openNote, openEditor, current: () => current, unregisterPlugin: (id) => pluginRegistry.unregister(id) };

// --- Attachments manager (dedicated window) ---

let _attachmentsCache = [];
// sha -> "ok" | "missing" | "corrupted" | "error", populated by runVerifyAll().
// Absent = not yet verified this session.
const _verifyStatus = new Map();
// Rows per page (#128): a vault with hundreds of attachments otherwise
// means hundreds of DOM rows — thumbnails, action buttons, listeners —
// built in one go every time the list (re)renders.
const ATTACHMENTS_PAGE_SIZE = 50;
let _attachmentsPage = 0; // 0-based, into the current filtered list

/** Open the manager, optionally pre-filtering to one sha/name (e.g. from
 * a broken-attachment recovery card in a rendered note). */
function openAttachmentsModal(filterTerm = "") {
  if (!slug) { toast("Open a notebook first.", true); return; }
  const m = $("attachments-modal");
  if (m) m.hidden = false;
  const s = $("attachments-search"); if (s) s.value = filterTerm;
  const f = $("attachments-filter"); if (f) f.value = "all";
  _attachmentsPage = 0;
  loadAttachmentsManager();
}

function closeAttachmentsModal() {
  const m = $("attachments-modal");
  if (m) m.hidden = true;
}

function attachKind(mime, name = "") {
  const m = (mime || "").toLowerCase();
  const n = (name || "").toLowerCase();
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("audio/")) return "audio";
  if (m === "application/pdf" || n.endsWith(".pdf")) return "pdf";
  if (n.endsWith(".zip") || n.endsWith(".gz") || n.endsWith(".tar") || n.endsWith(".7z")) return "archive";
  if (m.includes("json") || m.includes("xml") || n.endsWith(".md") || n.endsWith(".txt") || n.endsWith(".csv")) return "text";
  return "other";
}

async function loadAttachmentsManager() {
  const grid = $("attachments-grid");
  const sum = $("attachments-summary");
  if (!grid) return;
  if (!slug) {
    grid.innerHTML = '<p class="muted small">Open a notebook to see its attachments.</p>';
    if (sum) sum.textContent = "";
    return;
  }
  grid.innerHTML = '<p class="muted small">Loading…</p>';
  if (sum) sum.textContent = "Loading…";
  try {
    const data = await notesApi.listResources(slug, "committed");
    const items = Array.isArray(data) ? data : (data?.resources || []);
    _attachmentsCache = dedupeBySha(items);
    renderAttachmentsManager(_attachmentsCache);
  } catch (e) {
    grid.innerHTML = `<p class="muted small">Error loading attachments: ${esc(e.message)}</p>`;
    if (sum) sum.textContent = "Error";
  }
}

/**
 * Keep one row per sha: the attachment manager shows distinct
 * attachments, but the upload journal it's listed from records one
 * row per upload event, including dedup hits (any re-upload of the
 * same bytes — a deliberate "repair" re-upload, a retried paste, …
 * mints another committed row for the same sha). journal.List orders
 * newest-first, so the first occurrence of a sha is the one to keep
 * (#122: without this, such a re-upload shows as a duplicate entry).
 */
function dedupeBySha(items) {
  const seen = new Set();
  const out = [];
  for (const res of items) {
    const sha = (res.SHA || res.sha || "").toLowerCase();
    if (sha) {
      if (seen.has(sha)) continue;
      seen.add(sha);
    }
    out.push(res);
  }
  return out;
}

/** {icon, cls, title} for a sha's cached verify result (or "unknown"
 * before Verify has ever run on it this session). */
function statusInfoFor(sha) {
  const status = _verifyStatus.get(sha);
  switch (status) {
    case "ok": return { icon: "●", cls: "ok", title: "Verified: matches its recorded hash" };
    case "missing": return { icon: "✕", cls: "bad", title: "Missing: the file is no longer in storage" };
    case "corrupted": return { icon: "✕", cls: "bad", title: "Corrupted: contents no longer match the recorded hash" };
    case "error": return { icon: "?", cls: "error", title: "Verification failed (network or server error)" };
    default: return { icon: "○", cls: "unknown", title: "Not yet verified — use Settings → Attachments → Verify…" };
  }
}

function renderAttachmentsManager(items) {
  const grid = $("attachments-grid");
  const sum = $("attachments-summary");
  const pager = $("attachments-pagination");
  if (!grid) return;
  const qv = ($("attachments-search")?.value || "").toLowerCase();
  const fv = $("attachments-filter")?.value || "all";
  let filtered = items.filter((res) => {
    const sha = (res.SHA || res.sha || "").toLowerCase();
    const name = (res.Filename || res.filename || "").toLowerCase();
    const mime = (res.MIME || res.mime || "").toLowerCase();
    if (fv !== "all" && attachKind(mime, name) !== fv) return false;
    if (!qv) return true;
    return name.includes(qv) || mime.includes(qv) || sha.includes(qv);
  });
  if (sum) sum.textContent = `${filtered.length} of ${items.length} file${items.length === 1 ? "" : "s"}`;
  if (filtered.length === 0) {
    grid.innerHTML = '<p class="muted small attachments-empty">No attachments match.</p>';
    if (pager) pager.replaceChildren();
    return;
  }
  // Only the current page is ever actually built as DOM (#128) — a
  // filter/page-size change can leave _attachmentsPage past the end
  // (e.g. narrowing a search from page 3 down to one page), so it's
  // clamped back into range before slicing rather than after.
  const pageCount = Math.max(1, Math.ceil(filtered.length / ATTACHMENTS_PAGE_SIZE));
  _attachmentsPage = Math.min(Math.max(_attachmentsPage, 0), pageCount - 1);
  const pageStart = _attachmentsPage * ATTACHMENTS_PAGE_SIZE;
  const paged = filtered.slice(pageStart, pageStart + ATTACHMENTS_PAGE_SIZE);
  renderAttachmentsPager(pager, pageCount);
  grid.textContent = "";
  for (const res of paged) {
    const sha = res.SHA || res.sha || "";
    const name = res.Filename || res.filename || sha;
    const mime = res.MIME || res.mime || "—";
    const size = humanBytes(Number(res.Size || res.size) || 0);
    const kind = attachKind(mime, name);
    const url = `/n/${encodeURIComponent(slug)}/resources/${sha}`;
    const row = document.createElement("article");
    row.className = "attach-row";
    row.dataset.sha = sha;

    const main = document.createElement("div");
    main.className = "attach-row-main";

    const info = statusInfoFor(sha);
    const statusEl = document.createElement("span");
    statusEl.className = `attach-status ${info.cls}`;
    statusEl.title = info.title;
    statusEl.textContent = info.icon;
    statusEl.setAttribute("role", "status");
    statusEl.setAttribute("aria-label", info.title);
    const hint = document.createElement("div");
    hint.className = "attach-status-hint";
    hint.textContent = info.title;
    if (info.cls === "bad" || info.cls === "error") {
      // Hover already shows `title` on desktop; a tap toggles the same
      // text inline for mobile, which has no reliable hover.
      statusEl.addEventListener("click", () => hint.classList.toggle("shown"));
    }

    const thumb = document.createElement("div");
    thumb.className = "attach-thumb";
    if (kind === "image" && sha) {
      const img = document.createElement("img");
      img.src = thumbURL(slug, sha, 320, 236);
      img.alt = name;
      img.loading = "lazy";
      thumb.append(img);
    } else {
      const k = document.createElement("div");
      k.className = "attach-kind";
      k.textContent = kind === "other" ? (mime.split("/")[0] || "file") : kind;
      thumb.append(k);
    }
    const meta = document.createElement("div");
    meta.className = "attach-meta";
    const nm = document.createElement("div");
    nm.className = "attach-name";
    nm.title = name;
    nm.textContent = name;
    const sub = document.createElement("div");
    sub.className = "attach-sub";
    sub.textContent = `${mime} · ${size} · ${sha.slice(0, 8)}`;
    meta.append(nm, sub);
    const acts = document.createElement("div");
    acts.className = "attach-actions";
    const ins = document.createElement("button");
    ins.className = "btn small";
    ins.textContent = editing ? "Insert into note" : "Insert link";
    ins.onclick = async () => {
      const md = markdownFor(slug, { sha, filename: name, mime });
      if (!editing && !splitSession) {
        try { await navigator.clipboard.writeText(md); toast("Copied link to clipboard."); } catch { toast(md, false); }
        return;
      }
      // The pane that is being edited gets the link; the other one is
      // left alone.
      if (!insertIntoSplitEditor(md)) {
        await insertIntoEditor(md);
        markDirty();
      }
      toast("Inserted attachment link.");
    };
    const openBtn = document.createElement("button");
    openBtn.className = "btn small ghost";
    openBtn.textContent = "Open";
    openBtn.onclick = () => window.open(url, "_blank", "noopener,noreferrer");
    const copy = document.createElement("button");
    copy.className = "btn small ghost";
    copy.textContent = "Copy URL";
    copy.onclick = async () => {
      try { await navigator.clipboard.writeText(url); toast("Copied URL."); } catch { toast(url, false); }
    };
    const refs = document.createElement("button");
    refs.className = "btn small ghost";
    refs.textContent = "References";
    let refsBox = null;
    refs.onclick = async () => {
      // Toggle: a second click on an already-loaded panel just hides it.
      if (refsBox) { refsBox.remove(); refsBox = null; refs.textContent = "References"; return; }
      refs.disabled = true;
      refs.textContent = "…";
      try {
        const { refs: paths = [] } = await notesApi.listResourceRefs(slug, sha);
        refsBox = document.createElement("div");
        refsBox.className = "attach-refs-list";
        const count = document.createElement("div");
        count.className = "attach-refs-count";
        count.textContent = paths.length ? `Used in ${paths.length} note${paths.length === 1 ? "" : "s"}:` : "Used in: none";
        refsBox.append(count);
        // Every reference is listed — even at 50+ — with no truncation;
        // the panel itself scrolls instead of growing past a bound, so
        // one heavily-referenced attachment doesn't dwarf the rest of
        // the list.
        for (const p of paths) {
          const a = document.createElement("a");
          a.href = "#";
          a.textContent = p;
          a.onclick = (e) => { e.preventDefault(); closeAttachmentsModal(); closeSettingsModal(); openNote(p, null); };
          refsBox.append(a);
        }
        row.append(refsBox);
        refs.disabled = false;
        refs.textContent = "Hide references";
      } catch (err) {
        console.error(`[attachments] could not load references for ${sha}`, err);
        refs.disabled = false; refs.textContent = "References";
        toast("Could not load references.", true);
      }
    };
    const replaceBtn = document.createElement("button");
    replaceBtn.className = "btn small ghost";
    replaceBtn.textContent = "Replace…";
    const replaceInput = document.createElement("input");
    replaceInput.type = "file";
    replaceInput.hidden = true;
    replaceInput.addEventListener("change", async () => {
      const file = replaceInput.files?.[0];
      replaceInput.value = "";
      if (!file) return;
      replaceBtn.disabled = true;
      replaceBtn.textContent = "Replacing…";
      try {
        const { total, failed, unchanged } = await replaceAttachmentEverywhere(sha, file);
        const { message, isError } = describeReplaceResult(total, failed, unchanged);
        toast(message, isError);
      } catch (e) {
        toast(`Replace failed: ${e.message}`, true);
      } finally {
        loadAttachmentsManager();
      }
    });
    replaceBtn.onclick = () => replaceInput.click();
    const del = document.createElement("button");
    del.className = "btn small ghost";
    del.style.color = "var(--danger)";
    del.textContent = "Delete";
    del.onclick = async () => {
      if (!confirm(`Delete "${name}"?\n\nThis removes the file permanently. Any notes linking to it will show broken links.`)) return;
      del.disabled = true;
      try {
        await notesApi.deleteResource(slug, sha);
        _attachmentsCache = _attachmentsCache.filter((x) => (x.SHA||x.sha) !== sha);
        renderAttachmentsManager(_attachmentsCache);
      } catch (e) {
        del.disabled = false;
        toast(`Delete failed: ${e.message}`, true);
      }
    };
    acts.append(ins, openBtn, copy, refs, replaceBtn, replaceInput, del);
    main.append(statusEl, thumb, meta, acts);
    row.append(main, hint);
    grid.append(row);
  }
  // Click an image thumbnail for the same full-size lightbox a note's
  // own inline images use — this list otherwise had no way to see a
  // thumbnail at its real size short of the separate "Open" button.
  attachImgLightbox(grid);
}

/** Prev/"Page X of Y"/Next controls for the manager's row list (#128);
 * empty (no controls at all) when everything fits on one page. */
function renderAttachmentsPager(pager, pageCount) {
  if (!pager) return;
  pager.replaceChildren();
  if (pageCount <= 1) return;
  const prev = document.createElement("button");
  prev.type = "button";
  prev.className = "btn small ghost";
  prev.textContent = "‹ Prev";
  prev.dataset.pageAction = "prev";
  prev.disabled = _attachmentsPage === 0;
  prev.addEventListener("click", () => {
    _attachmentsPage -= 1;
    renderAttachmentsManager(_attachmentsCache);
  });
  const info = document.createElement("span");
  info.className = "attachments-page-info";
  info.textContent = `Page ${_attachmentsPage + 1} of ${pageCount}`;
  const next = document.createElement("button");
  next.type = "button";
  next.className = "btn small ghost";
  next.textContent = "Next ›";
  next.dataset.pageAction = "next";
  next.disabled = _attachmentsPage >= pageCount - 1;
  next.addEventListener("click", () => {
    _attachmentsPage += 1;
    renderAttachmentsManager(_attachmentsCache);
  });
  pager.append(prev, info, next);
}

/**
 * Re-hash every committed attachment in the current notebook against
 * its recorded sha (server-side; see GET .../resources/{sha}/verify)
 * and cache the per-sha status, driving the manager's status icons.
 * Runs sequentially so the progress bar tracks real completions
 * rather than a guess.
 */
async function runVerifyAll() {
  if (!slug) { toast("Open a notebook first.", true); return; }
  const btn = $("attachments-verify");
  const box = $("attachments-verify-progress");
  const bar = $("attachments-verify-bar");
  const text = $("attachments-verify-text");
  let items;
  try {
    const data = await notesApi.listResources(slug, "committed");
    items = Array.isArray(data) ? data : (data?.resources || []);
  } catch (e) {
    toast(`Verify failed: ${e.message}`, true);
    return;
  }
  if (items.length === 0) { toast("No attachments to verify."); return; }

  if (btn) btn.disabled = true;
  if (box) box.hidden = false;
  const total = items.length;
  let done = 0;
  const update = () => {
    const pct = total ? Math.round((done / total) * 100) : 0;
    if (bar) bar.style.width = `${pct}%`;
    if (text) text.textContent = `${done}/${total} (${pct}%)`;
  };
  update();
  let missing = 0, corrupted = 0;
  for (const res of items) {
    const sha = res.SHA || res.sha;
    try {
      const r = await notesApi.verifyResource(slug, sha);
      _verifyStatus.set(sha, r.status);
      if (r.status === "missing") missing += 1;
      else if (r.status === "corrupted") corrupted += 1;
    } catch (e) {
      console.warn(`[attachments] verify request failed for ${sha}`, e);
      _verifyStatus.set(sha, "error");
    }
    done += 1;
    update();
  }
  if (btn) btn.disabled = false;
  const problems = missing + corrupted;
  toast(problems
    ? `Verified ${total} attachment${total === 1 ? "" : "s"}: ${problems} with issues (${missing} missing, ${corrupted} corrupted).`
    : `Verified ${total} attachment${total === 1 ? "" : "s"}: all OK.`,
    problems > 0);
  if (!$("attachments-modal")?.hidden) renderAttachmentsManager(_attachmentsCache);
}

document.addEventListener("click", (e) => {
  if (e.target && e.target.id === "attachments-manage") {
    e.preventDefault();
    closeSettingsModal();
    openAttachmentsModal();
    return;
  }
});

function initAttachmentsEvents() {
  $("attachments-close")?.addEventListener("click", closeAttachmentsModal);
  $("attachments-modal")?.querySelector(".modal-backdrop")?.addEventListener("click", closeAttachmentsModal);
  $("attachments-refresh2")?.addEventListener("click", loadAttachmentsManager);
  $("attachments-search")?.addEventListener("input", () => { _attachmentsPage = 0; renderAttachmentsManager(_attachmentsCache); });
  $("attachments-filter")?.addEventListener("change", () => { _attachmentsPage = 0; renderAttachmentsManager(_attachmentsCache); });
  $("attachments-upload")?.addEventListener("click", () => $("attachments-upload-file")?.click());
  const uploadFileInput = $("attachments-upload-file");
  if (uploadFileInput) {
    uploadFileInput.addEventListener("change", async (e) => {
      const files = [...(e.target.files || [])];
      e.target.value = "";
      for (const file of files) {
        try {
          const res = await uploadResource(file);
          if (res && res.sha) {
            toast(`Uploaded ${file.name}. Use Insert into note to embed it.`);
          }
        } catch (ex) {
          toast(`Upload failed: ${ex.message}`, true);
        }
      }
      loadAttachmentsManager();
    });
  }
  $("attachments-verify")?.addEventListener("click", runVerifyAll);
}

// Module loads after DOM in both the browser (type=module defer) and jsdom tests.
initAttachmentsEvents();

// --- Bookmarks manager (Karakeep) ---
// There is no separate bookmarks database: this just lists whatever
// the paste handler's "([archived](...))" marker is still sitting in
// notes right now, grouped by URL (see internal/httpapi's
// listKarakeepBookmarks for why that is the right source of truth).

let _bookmarksCache = [];

function openBookmarksModal() {
  if (!slug) { toast("Open a notebook first.", true); return; }
  const m = $("bookmarks-modal");
  if (m) m.hidden = false;
  const s = $("bookmarks-search"); if (s) s.value = "";
  loadBookmarksManager();
}

function closeBookmarksModal() {
  const m = $("bookmarks-modal");
  if (m) m.hidden = true;
}

async function loadBookmarksManager() {
  const grid = $("bookmarks-grid");
  const sum = $("bookmarks-summary");
  if (!grid) return;
  if (!slug) {
    grid.innerHTML = '<p class="muted small">Open a notebook to see its bookmarks.</p>';
    if (sum) sum.textContent = "";
    return;
  }
  grid.innerHTML = '<p class="muted small">Loading…</p>';
  if (sum) sum.textContent = "Loading…";
  try {
    const data = await notesApi.listKarakeepBookmarks(slug);
    const items = data?.bookmarks || [];
    _bookmarksCache = items;
    renderBookmarksManager(items);
  } catch (e) {
    grid.innerHTML = `<p class="muted small">Error loading bookmarks: ${esc(e.message)}</p>`;
    if (sum) sum.textContent = "Error";
  }
}

function renderBookmarksManager(items) {
  const grid = $("bookmarks-grid");
  const sum = $("bookmarks-summary");
  if (!grid) return;
  const qv = ($("bookmarks-search")?.value || "").toLowerCase();
  const filtered = items.filter((b) => {
    if (!qv) return true;
    if (b.url.toLowerCase().includes(qv)) return true;
    if ((b.archiveUrl || "").toLowerCase().includes(qv)) return true;
    return (b.paths || []).some((p) => p.toLowerCase().includes(qv));
  });
  if (sum) sum.textContent = `${filtered.length} of ${items.length} bookmark${items.length === 1 ? "" : "s"}`;
  if (filtered.length === 0) {
    grid.innerHTML = '<p class="muted small attachments-empty">No bookmarks match.</p>';
    return;
  }
  grid.replaceChildren();
  for (const b of filtered) {
    const paths = b.paths || [];
    const card = document.createElement("div");
    card.className = "attach-card";
    const meta = document.createElement("div");
    meta.className = "attach-meta";
    const nm = document.createElement("div");
    nm.className = "attach-name";
    nm.title = b.url;
    nm.textContent = b.url;
    const sub = document.createElement("div");
    sub.className = "attach-sub";
    sub.textContent = `Archived · ${paths.length} note${paths.length === 1 ? "" : "s"}`;
    meta.append(nm, sub);
    const acts = document.createElement("div");
    acts.className = "attach-actions";
    const openOrig = document.createElement("button");
    openOrig.className = "btn small ghost";
    openOrig.textContent = "Open original";
    openOrig.onclick = () => window.open(b.url, "_blank", "noopener,noreferrer");
    const openArchive = document.createElement("button");
    openArchive.className = "btn small ghost";
    openArchive.textContent = "Open archive";
    openArchive.onclick = () => window.open(b.archiveUrl, "_blank", "noopener,noreferrer");
    const copy = document.createElement("button");
    copy.className = "btn small ghost";
    copy.textContent = "Copy archive URL";
    copy.onclick = async () => {
      try { await navigator.clipboard.writeText(b.archiveUrl); toast("Copied archive URL."); } catch { toast(b.archiveUrl, false); }
    };
    acts.append(openOrig, openArchive, copy);
    const refsBox = document.createElement("div");
    refsBox.className = "attach-refs";
    refsBox.append("Used in: ");
    paths.forEach((p, i) => {
      if (i > 0) refsBox.append(", ");
      const a = document.createElement("a");
      a.href = "#";
      a.textContent = p;
      a.onclick = (e) => { e.preventDefault(); closeBookmarksModal(); closeSettingsModal(); openNote(p, null); };
      refsBox.append(a);
    });
    card.append(meta, acts, refsBox);
    grid.append(card);
  }
}

document.addEventListener("click", (e) => {
  if (e.target && e.target.id === "bookmarks-manage") {
    e.preventDefault();
    closeSettingsModal();
    openBookmarksModal();
    return;
  }
});

function initBookmarksEvents() {
  $("bookmarks-close")?.addEventListener("click", closeBookmarksModal);
  $("bookmarks-modal")?.querySelector(".modal-backdrop")?.addEventListener("click", closeBookmarksModal);
  $("bookmarks-refresh")?.addEventListener("click", loadBookmarksManager);
  $("bookmarks-search")?.addEventListener("input", () => renderBookmarksManager(_bookmarksCache));
}

initBookmarksEvents();

// Warm the integration status cache so paste handlers don't add latency,
// and check each configured integration so a failing one is already
// treated as disabled before Settings is ever opened.
fetchIntegrationStatus()
  .then((integ) => checkIntegrations(integ))
  .catch((e) => console.warn("[integrations] status check failed", e));

// --- PWA service worker registration ---
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    // #160: a new worker waits until no tab replays (cross-tab: the replaying
    // tab holds a Web Lock, #153), then takes over; the user reloads from the notice.
    const swUpdater = createSwUpdater({
      container: navigator.serviceWorker,
      target: window,
      banner: $("update-banner"),
      storage: window.sessionStorage,
      isReplaying: () => syncEngine.isReplaying(),
    });
    navigator.serviceWorker.register("/sw.js").then((reg) => swUpdater.watch(reg))
      .catch((e) => console.warn("[sw] service worker registration failed; offline support unavailable", e));
  });
}

// --- offline / read-only mode (#118) ---
//
// navigator.onLine plus its events are the primary signal; see
// lib/offline.js for the self-correction layered on top of that.
// Every mutation is also refused at the data layer (notes-api.js),
// which is the real guarantee — this list is just the small set of
// "start something new" controls worth disabling proactively so an
// attempt doesn't have to fail first to tell the user why.
//
// Editing an existing note is no longer gated (#151): it stays available
// offline for notes that may be kept on this device (offlineEditAllowed);
// creating, renaming, moving and deleting stay gated until #152.
const OFFLINE_GATED_IDS = ["new-note", "new-note-named", "new-more", "todays-note", "split-edit"];
const SAVED_OFFLINE_TEXT = "Saved on this device, will sync when online";

// Whether `path` may be edited without a connection; when not, say why.
function offlineEditAllowed(path) {
  const why = offlineEditBlock(slug, path);
  if (!why) return true;
  toast(why === "excluded" ? EXCLUDED_WRITE_MESSAGE : OFFLINE_WRITE_MESSAGE, true);
  return false;
}

function updateNetStatus() {
  const el = $("netstatus");
  if (!el) return;
  const online = isOnline();
  el.hidden = online;
  el.dataset.state = online ? "online" : "offline";
  el.textContent = online ? "" : "Offline — edits are saved on this device";
  el.title = online ? "" : OFFLINE_WRITE_MESSAGE;
}

// Persistent green/red connectivity dot by the app title (#119),
// unlike .net-status above which only ever appears while offline.
// Colour itself comes from CSS (body.offline, toggled below); this
// just keeps its accessible name in sync.
function updateOnlineDot() {
  const el = $("online-dot");
  if (!el) return;
  const online = isOnline();
  el.setAttribute("aria-label", online ? "Online" : "Offline");
  el.title = online ? "Online" : OFFLINE_WRITE_MESSAGE;
}

function applyOfflineUI() {
  const offline = !isOnline();
  document.body.classList.toggle("offline", offline);
  for (const id of OFFLINE_GATED_IDS) {
    const el = $(id);
    if (el) el.disabled = offline;
  }
  // Edit stays on for a note that may be kept offline; off for the rest.
  const edit = $("editbtn");
  if (edit) edit.disabled = offline && (!slug || !current || offlineEditBlock(slug, current) !== null);
  updateNetStatus();
  updateOnlineDot();
}

window.addEventListener("online", () => setOnline(true));
window.addEventListener("offline", () => setOnline(false));
onOfflineChange(applyOfflineUI);
applyOfflineUI();
// A periodic heartbeat (#127) catches what the events above can't: the
// network interface staying up while the server itself is unreachable.
startHeartbeat();

// Reload: re-fetch the open note over the network (refreshing its
// offline copy on success) and re-render it — works offline too,
// where it just re-confirms what's already cached or, for a note that
// was never opened before, shows the "You're offline" empty state.
$("notereloadbtn")?.addEventListener("click", async () => {
  if (!current) return;
  const btn = $("notereloadbtn");
  btn.disabled = true;
  try {
    await openNote(current, null);
  } finally {
    btn.disabled = false;
  }
});

// --- install entry (#292) ---
{
  const row = $("install-row");
  const btn = $("install-app");
  const hint = $("install-ios-hint");
  if (row && btn && hint) {
    const installer = createInstaller({
      win: window,
      storage: window.localStorage,
      log: (msg, fields) => console.info(`[install] ${msg}`, fields ?? ""),
      onChange: ({ canInstall, showIosHint }) => {
        btn.hidden = !canInstall;
        hint.hidden = !showIosHint;
        row.hidden = !canInstall && !showIosHint;
      },
    });
    btn.addEventListener("click", () => installer.prompt());
    $("install-ios-dismiss")?.addEventListener("click", () => {
      installer.dismissIosHint();
      $("clear-offline-cache")?.focus(); // the hint holding focus just disappeared
    });
  }
}

$("clear-offline-cache")?.addEventListener("click", async () => {
  if (!("caches" in window)) {
    toast("This browser has no offline cache to clear.", true);
    return;
  }
  const had = await caches.delete(OFFLINE_CACHE_NAME);
  toast(had ? "Offline cache cleared." : "Offline cache was already empty.");
  noteCacheTimestamps = new Map();
  drawTree();
  updateOfflineCacheSize();
});

