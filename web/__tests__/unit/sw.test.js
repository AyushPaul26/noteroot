/**
 * @jest-environment node
 */
import { jest } from '@jest/globals';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const webDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const swSource = readFileSync(join(webDir, 'sw.js'), 'utf8');
const manifest = JSON.parse(readFileSync(join(webDir, 'manifest.json'), 'utf8'));
const indexHtml = readFileSync(join(webDir, 'index.html'), 'utf8');

// Evaluates sw.js against fakes and returns its listeners and asset list.
function loadSw({ cacheStore = new Map(), fetchImpl = async () => new Response('net') } = {}) {
  const listeners = {};
  const self = {
    location: { origin: 'http://localhost' },
    skipWaiting: jest.fn(async () => {}),
    clients: { claim: jest.fn(async () => {}) },
    addEventListener: (type, fn) => { listeners[type] = fn; },
  };
  const opened = (name) => {
    if (!cacheStore.has(name)) cacheStore.set(name, new Map());
    const m = cacheStore.get(name);
    return {
      addAll: jest.fn(async (urls) => { for (const u of urls) m.set(u, new Response(`cached ${u}`)); }),
      put: jest.fn(async (req, res) => { m.set(new URL(req.url ?? req, 'http://localhost').pathname, res); }),
      delete: jest.fn(async (req) => m.delete(new URL(req.url ?? req, 'http://localhost').pathname)),
    };
  };
  const caches = {
    open: jest.fn(async (n) => opened(n)),
    keys: jest.fn(async () => [...cacheStore.keys()]),
    delete: jest.fn(async (n) => cacheStore.delete(n)),
    match: jest.fn(async (req, opts) => {
      const path = typeof req === 'string' ? req : new URL(req.url).pathname;
      const names = opts?.cacheName ? [opts.cacheName] : [...cacheStore.keys()];
      for (const n of names) {
        const hit = cacheStore.get(n)?.get(path);
        if (hit) return hit.clone();
      }
      return undefined;
    }),
  };
  const fetchFn = jest.fn(fetchImpl);
  // eslint-disable-next-line no-new-func
  const logs = [];
  const console = { debug: (...a) => logs.push(['debug', ...a]) };
  const run = new Function('self', 'caches', 'fetch', 'console', `${swSource}\n;return { STATIC_ASSETS, STATIC_CACHE, OFFLINE_CACHE };`);
  const consts = run(self, caches, fetchFn, console);
  return { listeners, self, caches, cacheStore, fetchFn, logs, ...consts };
}

const fetchEvent = (path, { mode = 'cors', method = 'GET' } = {}) => {
  const ev = { request: { url: `http://localhost${path}`, method, mode }, respondWith: jest.fn() };
  return ev;
};
const respond = async (ev) => ev.respondWith.mock.calls[0][0];

// The static import graph of app.js: what the browser must fetch to boot.
function staticGraph() {
  const seen = new Set();
  const re = /(?:^|[\n;}])\s*(?:import|export)\b[^;'"()]*?\bfrom\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g;
  const walk = (url) => {
    if (seen.has(url)) return;
    seen.add(url);
    const src = readFileSync(join(webDir, url), 'utf8');
    for (const m of src.matchAll(re)) {
      let spec = m[1] || m[2];
      if (spec.startsWith('.')) spec = posix.join(posix.dirname(url), spec);
      if (spec.startsWith('/')) walk(spec);
    }
  };
  walk('/app.js');
  return [...seen];
}

describe('precache list', () => {
  const { STATIC_ASSETS } = loadSw();

  test('covers the whole static import graph of app.js', () => {
    const graph = staticGraph();
    expect(graph.length).toBeGreaterThan(30);
    expect(graph.filter((u) => !STATIC_ASSETS.includes(u))).toEqual([]);
  });

  test('lists the modules app.js reaches only through a dynamic import() of an offline module (#160)', () => {
    const app = readFileSync(join(webDir, 'app.js'), 'utf8');
    const dynamic = [...app.matchAll(/import\(\s*['"](\/lib\/[^'"]+)['"]\s*\)/g)].map((m) => m[1]);
    expect(dynamic).toContain('/lib/offline-store.js');
    for (const u of dynamic.filter((x) => /offline|sw-update/.test(x))) expect(STATIC_ASSETS).toContain(u);
    expect(STATIC_ASSETS).toEqual(expect.arrayContaining(['/lib/offline-store.js', '/lib/sw-update.js']));
  });

  test('covers the page shell, manifest and every icon the manifest or HTML names', () => {
    const icons = manifest.icons.map((i) => i.src);
    const linked = [...indexHtml.matchAll(/(?:href|src)="(\/[^"]+)"/g)].map((m) => m[1]);
    for (const u of ['/', '/manifest.json', '/style.css', '/app.js', ...icons, ...linked]) {
      expect(STATIC_ASSETS).toContain(u);
    }
    expect(STATIC_ASSETS).toEqual(expect.arrayContaining([
      '/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-maskable-512.png', '/icons/apple-touch-icon.png',
    ]));
  });

  test('does not store /index.html: the server redirects it, and a navigation rejects a redirected response', () => {
    expect(STATIC_ASSETS).not.toContain('/index.html');
  });

  test('every entry exists on disk and none is listed twice', () => {
    for (const u of STATIC_ASSETS) if (u !== '/') expect(existsSync(join(webDir, u))).toBe(true);
    expect(new Set(STATIC_ASSETS).size).toBe(STATIC_ASSETS.length);
  });
});

describe('install and activate', () => {
  test('install precaches every asset into the static cache and does not take over by itself (#160)', async () => {
    const sw = loadSw();
    let waited;
    sw.listeners.install({ waitUntil: (p) => { waited = p; } });
    await waited;
    expect(sw.cacheStore.get(sw.STATIC_CACHE).size).toBe(sw.STATIC_ASSETS.length);
    expect(sw.self.skipWaiting).not.toHaveBeenCalled();
  });

  test('only a SKIP_WAITING message activates a waiting worker; other messages are ignored', () => {
    const sw = loadSw();
    sw.listeners.message({ data: { type: 'something-else' } });
    sw.listeners.message({ data: null });
    sw.listeners.message({});
    expect(sw.self.skipWaiting).not.toHaveBeenCalled();
    sw.listeners.message({ data: { type: 'SKIP_WAITING' } });
    expect(sw.self.skipWaiting).toHaveBeenCalledTimes(1);
  });

  test('a failed precache fails install and leaves the old worker and caches alone', async () => {
    const sw = loadSw({ cacheStore: new Map([['noteroot-static-v1', new Map()]]) });
    sw.caches.open.mockImplementationOnce(async () => ({ addAll: async () => { throw new Error('404'); } }));
    let waited;
    sw.listeners.install({ waitUntil: (p) => { waited = p; } });
    await expect(waited).rejects.toThrow('404');
    expect(sw.self.skipWaiting).not.toHaveBeenCalled();
    expect(sw.cacheStore.has('noteroot-static-v1')).toBe(true);
  });

  test('activate removes old static caches but keeps the current and offline ones', async () => {
    const store = new Map([['noteroot-static-v1', new Map()], [loadSw().STATIC_CACHE, new Map()], ['noteroot-offline-v1', new Map()], ['other', new Map()]]);
    const sw = loadSw({ cacheStore: store });
    let waited;
    sw.listeners.activate({ waitUntil: (p) => { waited = p; } });
    await waited;
    expect([...store.keys()].sort()).toEqual([sw.OFFLINE_CACHE, sw.STATIC_CACHE].sort());
    expect(sw.self.clients.claim).toHaveBeenCalled();
  });
});

describe('fetch', () => {
  const warm = () => new Map([[loadSw().STATIC_CACHE, new Map([['/', new Response('shell')], ['/app.js', new Response('app')]])]]);

  test('ignores mutations and other origins', () => {
    const sw = loadSw();
    const post = fetchEvent('/n/x/note', { method: 'POST' });
    sw.listeners.fetch(post);
    const other = fetchEvent('/x');
    other.request.url = 'http://elsewhere.test/x';
    sw.listeners.fetch(other);
    const health = fetchEvent('/healthz');
    sw.listeners.fetch(health);
    for (const ev of [post, other, health]) expect(ev.respondWith).not.toHaveBeenCalled();
  });

  test('precache hit is served without waiting for the network', async () => {
    const sw = loadSw({ cacheStore: warm(), fetchImpl: async () => { throw new TypeError('offline'); } });
    const ev = fetchEvent('/app.js');
    sw.listeners.fetch(ev);
    expect(await (await respond(ev)).text()).toBe('app');
  });

  test('offline navigation to the root serves the cached shell', async () => {
    const sw = loadSw({ cacheStore: warm(), fetchImpl: async () => { throw new TypeError('offline'); } });
    const ev = fetchEvent('/', { mode: 'navigate' });
    sw.listeners.fetch(ev);
    const res = await respond(ev);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('shell');
  });

  test('offline navigation to an unknown route falls back to the shell with 200', async () => {
    const sw = loadSw({ cacheStore: warm(), fetchImpl: async () => { throw new TypeError('offline'); } });
    const ev = fetchEvent('/some/deep/link', { mode: 'navigate' });
    sw.listeners.fetch(ev);
    const res = await respond(ev);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('shell');
    expect(sw.logs).toContainEqual(['debug', '[sw] offline navigation served the cached shell', '/some/deep/link']);
  });

  test('an offline sub-resource that was never cached is a network error, not a shell', async () => {
    const sw = loadSw({ cacheStore: warm(), fetchImpl: async () => { throw new TypeError('offline'); } });
    const ev = fetchEvent('/lib/unknown.js');
    sw.listeners.fetch(ev);
    expect((await respond(ev)).type).toBe('error');
  });

  test('an offline navigation with an empty cache is a network error', async () => {
    const sw = loadSw({ fetchImpl: async () => { throw new TypeError('offline'); } });
    const ev = fetchEvent('/x', { mode: 'navigate' });
    sw.listeners.fetch(ev);
    expect((await respond(ev)).type).toBe('error');
  });

  test('a cache miss online is fetched and stored; a failing response is not', async () => {
    const sw = loadSw({ fetchImpl: async (req) => (req.url.endsWith('/bad.js') ? new Response('x', { status: 404 }) : new Response('fresh')) });
    const ok = fetchEvent('/new.js');
    sw.listeners.fetch(ok);
    expect(await (await respond(ok)).text()).toBe('fresh');
    await new Promise((r) => setImmediate(r));
    expect(sw.cacheStore.get(sw.STATIC_CACHE).has('/new.js')).toBe(true);
    const bad = fetchEvent('/bad.js');
    sw.listeners.fetch(bad);
    expect((await respond(bad)).status).toBe(404);
    await new Promise((r) => setImmediate(r));
    expect(sw.cacheStore.get(sw.STATIC_CACHE).has('/bad.js')).toBe(false);
  });

  test('api and note paths other than the offline-cacheable ones go straight to the network', async () => {
    const sw = loadSw();
    const ev = fetchEvent('/api/v1/other');
    sw.listeners.fetch(ev);
    expect(await (await respond(ev)).text()).toBe('net');
  });

  test('a note read is network-first and falls back to its offline copy, tagged', async () => {
    const sw = loadSw();
    const ev = fetchEvent('/n/a/note');
    sw.listeners.fetch(ev);
    expect(await (await respond(ev)).text()).toBe('net');
    sw.fetchFn.mockImplementation(async () => { throw new TypeError('offline'); });
    const again = fetchEvent('/n/a/note');
    sw.listeners.fetch(again);
    const res = await respond(again);
    expect(res.headers.get('X-Noteroot-Served-From')).toBe('offline-cache');
    expect(await res.text()).toBe('net');
  });

  test('a note read that was never cached rejects offline', async () => {
    const sw = loadSw({ fetchImpl: async () => { throw new TypeError('offline'); } });
    const ev = fetchEvent('/n/a/tree');
    sw.listeners.fetch(ev);
    await expect(respond(ev)).rejects.toThrow('offline and not cached');
  });

  test('lock-protected and 202 answers are not kept; a lock evicts the earlier copy', async () => {
    const sw = loadSw();
    sw.fetchFn.mockImplementation(async () => new Response('x', { status: 200 }));
    const a = fetchEvent('/n/a/raw');
    sw.listeners.fetch(a);
    await respond(a);
    expect(sw.cacheStore.get(sw.OFFLINE_CACHE).has('/n/a/raw')).toBe(true);
    sw.fetchFn.mockImplementation(async () => new Response('x', { status: 423 }));
    const b = fetchEvent('/n/a/raw');
    sw.listeners.fetch(b);
    await respond(b);
    expect(sw.cacheStore.get(sw.OFFLINE_CACHE).has('/n/a/raw')).toBe(false);
    sw.fetchFn.mockImplementation(async () => new Response('x', { status: 200, headers: { 'X-Noteroot-Offline-Cache': 'deny' } }));
    const c = fetchEvent('/n/a/tags');
    sw.listeners.fetch(c);
    await respond(c);
    expect(sw.cacheStore.get(sw.OFFLINE_CACHE).has('/n/a/tags')).toBe(false);
    sw.fetchFn.mockImplementation(async () => new Response('x', { status: 202 }));
    const d = fetchEvent('/n/a/tags');
    sw.listeners.fetch(d);
    await respond(d);
    expect(sw.cacheStore.get(sw.OFFLINE_CACHE).has('/n/a/tags')).toBe(false);
  });
});

describe('upgrade safety and cache hygiene (#160)', () => {
  afterEach(() => { delete globalThis.indexedDB; });

  test('install and activate never touch IndexedDB, only Cache Storage', async () => {
    const trip = new Proxy({}, { get(_, k) { throw new Error(`indexedDB.${String(k)} touched`); } });
    globalThis.indexedDB = trip;
    const store = new Map([['noteroot-static-v1', new Map()], ['noteroot-offline-v1', new Map([['/n/a/note', new Response('n')]])]]);
    const sw = loadSw({ cacheStore: store });
    sw.self.indexedDB = trip;
    let waited;
    sw.listeners.install({ waitUntil: (p) => { waited = p; } });
    await waited;
    sw.listeners.activate({ waitUntil: (p) => { waited = p; } });
    await waited;
    sw.listeners.message({ data: { type: 'SKIP_WAITING' } });
    expect(store.has('noteroot-static-v1')).toBe(false);
    expect(store.get('noteroot-offline-v1').has('/n/a/note')).toBe(true);
  });

  test.each(['POST', 'PUT', 'PATCH', 'DELETE'])('%s is never intercepted or cached, for a note, an api and a static URL', async (method) => {
    const sw = loadSw();
    for (const path of ['/n/a/note?path=x.md', '/api/v1/notebooks', '/n/a/tree', '/app.js', '/lib/new.js']) {
      const ev = fetchEvent(path, { method });
      sw.listeners.fetch(ev);
      expect(ev.respondWith).not.toHaveBeenCalled();
    }
    await new Promise((r) => setImmediate(r));
    expect(sw.fetchFn).not.toHaveBeenCalled();
    expect(sw.cacheStore.size).toBe(0);
  });

  const redirected = (res) => { Object.defineProperty(res, 'redirected', { value: true }); return res; };
  const html = () => new Response('<html>login</html>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } });

  test('a redirected 200 HTML answer for a note is passed through, not stored, and the cached note survives', async () => {
    const sw = loadSw();
    sw.fetchFn.mockImplementation(async () => new Response('# Note', { headers: { 'Content-Type': 'text/markdown' } }));
    const first = fetchEvent('/n/a/note?path=x.md');
    sw.listeners.fetch(first);
    await respond(first);
    expect(sw.cacheStore.get(sw.OFFLINE_CACHE).has('/n/a/note')).toBe(true);

    const login = redirected(html());
    sw.fetchFn.mockImplementation(async () => login);
    const second = fetchEvent('/n/a/note?path=x.md');
    sw.listeners.fetch(second);
    const live = await respond(second);
    expect(live).toBe(login);
    expect(await live.text()).toContain('login');
    expect(await (await sw.caches.match(second.request, { cacheName: sw.OFFLINE_CACHE })).text()).toBe('# Note');

    sw.fetchFn.mockImplementation(async () => { throw new TypeError('offline'); });
    const third = fetchEvent('/n/a/note?path=x.md');
    sw.listeners.fetch(third);
    const served = await respond(third);
    expect(served.headers.get('X-Noteroot-Served-From')).toBe('offline-cache');
    expect(await served.text()).toBe('# Note');
  });

  test.each(['/n/a/note', '/n/a/tree', '/n/a/tags', '/api/v1/notebooks'])('an HTML answer (no redirect flag) for %s is not stored', async (path) => {
    const sw = loadSw();
    sw.fetchFn.mockImplementation(async () => html());
    const ev = fetchEvent(path);
    sw.listeners.fetch(ev);
    expect(await (await respond(ev)).text()).toContain('login');
    expect(sw.cacheStore.get(sw.OFFLINE_CACHE)?.has(path) ?? false).toBe(false);
  });

  test('a redirected answer for a static URL is not stored in the static cache', async () => {
    const sw = loadSw({ fetchImpl: async () => redirected(new Response('login page')) });
    const ev = fetchEvent('/lib/new.js');
    sw.listeners.fetch(ev);
    expect(await (await respond(ev)).text()).toBe('login page');
    await new Promise((r) => setImmediate(r));
    expect(sw.cacheStore.get(sw.STATIC_CACHE)?.has('/lib/new.js') ?? false).toBe(false);
  });

  test('an offline note that was only ever answered with a login page is not served', async () => {
    const sw = loadSw();
    sw.fetchFn.mockImplementation(async () => redirected(html()));
    const a = fetchEvent('/n/a/note');
    sw.listeners.fetch(a);
    await respond(a);
    sw.fetchFn.mockImplementation(async () => { throw new TypeError('offline'); });
    const b = fetchEvent('/n/a/note');
    sw.listeners.fetch(b);
    await expect(respond(b)).rejects.toThrow('offline and not cached');
  });
});
