// noteroot service worker: offline shell for static assets, plus a
// read-only offline cache for notes (#118).
//
// Static files are cache-first (they change only on deploy). Note
// content, the tree and resized images are network-first and only
// fall back to a cached copy once the network genuinely fails — so
// opening a note never serves stale text while online, but a
// previously-opened note (and its already-rendered thumbnails) still
// works offline, read-only. Everything else (originals, exports,
// backups, uploads, every other mutation) is never cached: either it
// would be too large to keep around, or it must never be served stale.

// BEGIN generated:plugins (scripts/gen-plugins.mjs, do not edit by hand)
const PLUGIN_VERSION = "64af7ee7";
const PLUGIN_ASSETS = [
  "/plugins/index.js",
  "/plugins/calendar/plugin.js",
  "/plugins/html-renderer/plugin.js",
  "/plugins/pomodoro/plugin.js",
];
// END generated:plugins

// The plugin version is a hash of the plugin files: a changed plugin file gets a new
// cache name, and the old one is deleted on activate (#180).
const STATIC_CACHE = `noteroot-static-v9-${PLUGIN_VERSION}`;
const OFFLINE_CACHE = "noteroot-offline-v1";
// app.js is loaded as `<script type="module">`: the browser must fetch
// its entire static `import` graph before any of it can run, so every
// file on that graph has to be listed here or the whole shell fails to
// boot offline (cache.addAll is all-or-nothing, so a single missing
// entry — as this list used to have — also silently breaks install
// for every other file; #118 is what finally exercised this path).
// Modules app.js only ever reaches via a dynamic `import()` (templates.js,
// turndown) aren't needed to boot and are left out. The icons the
// manifest and the apple-touch-icon link name are listed too, so an
// installed app shows them offline (#293). /index.html is deliberately
// absent: the server redirects it to "/", and a navigation refuses a
// redirected response from the cache; web/__tests__/unit/sw.test.js
// checks this list against the real import graph.
const STATIC_ASSETS = [
  ...PLUGIN_ASSETS,
  "/",
  "/app.js",
  "/style.css",
  "/manifest.json",
  "/icon.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/icons/apple-touch-icon.png",
  "/lib/attach.js",
  "/lib/auth.js",
  "/lib/collections.js",
  "/lib/daily-notes.js",
  "/lib/dialog.js",
  "/lib/duplicates.js",
  "/lib/encryption.js",
  "/lib/error-log.js",
  "/lib/frame.js",
  "/lib/frontmatter.js",
  "/lib/help.js",
  "/lib/import-attachments.js",
  "/lib/install.js",
  "/lib/lua-plugins.js",
  "/lib/mobile.js",
  "/lib/notes-api.js",
  "/lib/offline-policy.js",
  "/lib/offline-store.js",
  "/lib/offline-writes.js",
  "/lib/offline.js",
  "/lib/conflicts.js",
  "/lib/exclusion-sync.js",
  "/lib/panels.js",
  "/lib/paste.js",
  "/lib/plugin-registry.js",
  "/lib/prefs.js",
  "/lib/scratchpad.js",
  "/lib/services.js",
  "/lib/sidebar-nav.js",
  "/lib/sheet-dock.js",
  "/lib/sidebar-visibility.js",
  "/lib/stats.js",
  "/lib/storage-capabilities.js",
  "/lib/storage-change.js",
  "/lib/storage-status.js",
  "/lib/sw-update.js",
  "/lib/sync-engine.js",
  "/lib/sync-lock.js",
  "/lib/table-dialog.js",
  "/lib/table-tools.js",
  "/lib/tables.js",
  "/lib/templates.js",
  "/lib/textedit.js",
  "/lib/topbar-menu.js",
  "/lib/topbar-settings.js",
  "/lib/topbar.js",
  "/lib/transfer.js",
  "/lib/trash.js",
  "/lib/tree-view.js",
  "/lib/tree.js",
  "/lib/turndown.js",
  "/lib/turndown.umd.js",
  "/lib/ui-plugins.js",
  "/lib/upload.js",
  "/lib/vim-editor.js",
  "/lib/vim-mode.js",
  "/lib/whitespace.js",
  "/vim/vimwasm.js",
];

// Header tagging a response that came from OFFLINE_CACHE rather than
// the network, so the page (web/lib/offline.js) can tell the two apart
// even though both resolve its fetch() the same way.
const OFFLINE_HEADER = "X-Noteroot-Served-From";
const OFFLINE_HEADER_VALUE = "offline-cache";

// The server's side of the same bargain: a response carrying this
// header is content from behind a content lock the session has opened
// (internal/httpapi/contentlock.go). It is passed through but never
// kept — a cached copy would still be served offline after the lock is
// re-engaged. A 423 says the lock is closed right now; both evict
// whatever this request cached earlier.
const NO_OFFLINE_HEADER = "X-Noteroot-Offline-Cache";
const NO_OFFLINE_VALUE = "deny";

// A note's text, its folder tree and tags, and the already-resized
// images a note actually renders (never the full-size original — #118
// asks for the resized copy, not the original). Query strings (the
// note path, the thumbnail's w/h) are part of the cache key, so each
// opened note/size gets its own entry. The notebook list is included
// too, so the notebook picker can still offer the last-used notebook
// after a reload with no connection at all.
const OFFLINE_GET_RE = /^\/n\/[^/]+\/(note|raw|tree|tags|folder-prefs)$/;
const OFFLINE_RESOURCE_RE = /^\/n\/[^/]+\/resources\/[a-f0-9]{64}\/(thumb|poster)$/;
const OFFLINE_NOTEBOOKS_RE = /^\/api\/v1\/notebooks$/;

function isOfflineCacheable(pathname) {
  return OFFLINE_GET_RE.test(pathname) || OFFLINE_RESOURCE_RE.test(pathname) || OFFLINE_NOTEBOOKS_RE.test(pathname);
}

// A new worker waits instead of taking over at once (#160): taking over
// mid-replay could swap the assets under a running page. A first install
// has no waiting worker, so it still activates immediately. The page
// (lib/sw-update.js) asks for activation with SKIP_WAITING once no replay
// is running, or when the user accepts the update.
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(STATIC_CACHE).then((cache) => cache.addAll(STATIC_ASSETS)));
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") self.skipWaiting();
});

// What must never be kept: a redirected answer (the auth redirect to the
// login page, followed by fetch) and an HTML page where data was asked for
// (a login page served with 200). The page still gets the live response.
function isKeepable(response) {
  return !response.redirected && !(response.headers.get("Content-Type") || "").startsWith("text/html");
}

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== STATIC_CACHE && k !== OFFLINE_CACHE).map((k) => caches.delete(k))),
    ).then(() => self.clients.claim()),
  );
});

/**
 * Network-first with a tagged offline fallback: fetch, cache the
 * response on success, and on failure serve whatever this exact
 * request cached last time — tagged so the page can tell a true
 * network answer from a cached one even though both resolve the same
 * fetch() the same way.
 *
 * The cache write is awaited before this returns (#125): the page's
 * own fetch() only resolves once this does, so anything the page does
 * right after that resolution (notably app.js's per-note cache-status
 * dot, #119) is guaranteed to see the write already landed — no
 * fire-and-forget write racing against the page's very next read of
 * Cache Storage.
 */
async function networkFirstOffline(request) {
  try {
    const response = await fetch(request);
    const lockProtected = response.status === 423 || response.headers.get(NO_OFFLINE_HEADER) === NO_OFFLINE_VALUE;
    if (lockProtected) {
      const cache = await caches.open(OFFLINE_CACHE);
      await cache.delete(request);
    } else if (response.ok && response.status !== 202 && isKeepable(response)) {
      // 202 is a progress answer (tags while the index builds, #222),
      // not content worth serving offline.
      const cache = await caches.open(OFFLINE_CACHE);
      await cache.put(request, response.clone());
    }
    return response;
  } catch {
    const cached = await caches.match(request, { cacheName: OFFLINE_CACHE });
    if (!cached) throw new Error("offline and not cached");
    const headers = new Headers(cached.headers);
    headers.set(OFFLINE_HEADER, OFFLINE_HEADER_VALUE);
    return new Response(cached.body, { status: cached.status, statusText: cached.statusText, headers });
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  // Only handle GET; never intercept a mutation.
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // The app's heartbeat (#127) pings this to find out whether the
  // server itself is actually reachable — left uncontrolled (no
  // respondWith) rather than falling into the static-shell branch
  // below, which would cache the first answer and then serve that
  // same stale answer to every later ping forever, defeating the
  // entire point of a liveness probe.
  if (url.pathname === "/healthz") return;

  if (isOfflineCacheable(url.pathname)) {
    event.respondWith(networkFirstOffline(request));
    return;
  }

  // Everything else under /n/ or /api/ (originals, exports, backups,
  // search, ...): network only. Caching it would either grow without
  // bound or risk serving stale/sensitive data.
  if (url.pathname.startsWith("/n/") || url.pathname.startsWith("/api/")) {
    event.respondWith(fetch(request));
    return;
  }

  // Static shell: cache-first, refresh in background on miss. A page
  // navigation that finds neither the network nor its own cache entry
  // (a deep link, a query string, a path the app routes itself) gets
  // the cached shell, so an installed app opens offline (#293).
  const navigation = request.mode === "navigate";
  event.respondWith(
    caches.match(request).then((cached) => {
      const fetched = fetch(request).then((response) => {
        if (response.ok && !response.redirected) {
          const clone = response.clone();
          caches.open(STATIC_CACHE).then((cache) => cache.put(request, clone));
        }
        return response;
      }).catch(async () => {
        if (cached) return cached;
        const shell = navigation ? await caches.match("/", { cacheName: STATIC_CACHE }) : undefined;
        if (shell) console.debug("[sw] offline navigation served the cached shell", new URL(request.url).pathname);
        return shell || Response.error();
      });
      return cached || fetched;
    }),
  );
});

// Settings > Offline > "Clear cache" (#118) deletes OFFLINE_CACHE
// directly via the page's own `caches` global (Cache Storage is
// shared between a page and its service worker on the same origin),
// so no message round-trip through this worker is needed.
