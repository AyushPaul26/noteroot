import { jest } from '@jest/globals';
import {
  isOnline, setOnline, onOfflineChange, syncOnlineFromResponse,
  OfflineError, OFFLINE_WRITE_MESSAGE, OFFLINE_CACHE_HEADER, OFFLINE_CACHE_HEADER_VALUE,
  OFFLINE_CACHE_NAME, purgeOfflineNotebook, whenOnline,
  noteCacheStatus, cachedNoteTimestamps, offlineCacheSize,
  pingServer, startHeartbeat, stopHeartbeat, HEARTBEAT_INTERVAL_MS,
  cacheIfUncontrolled,
} from '../../lib/offline.js';

/** Temporarily stub navigator.serviceWorker for one test. */
function withServiceWorker(controller, fn) {
  const real = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
  Object.defineProperty(navigator, 'serviceWorker', { value: controller ? { controller } : undefined, configurable: true });
  return Promise.resolve(fn()).finally(() => {
    if (real) Object.defineProperty(navigator, 'serviceWorker', real);
    else delete navigator.serviceWorker;
  });
}

beforeEach(() => setOnline(true));

describe('isOnline / setOnline', () => {
  test('defaults to online', () => {
    expect(isOnline()).toBe(true);
  });

  test('setOnline(false) flips state', () => {
    setOnline(false);
    expect(isOnline()).toBe(false);
  });

  test('setOnline coerces truthy/falsy values', () => {
    setOnline(0);
    expect(isOnline()).toBe(false);
    setOnline(1);
    expect(isOnline()).toBe(true);
  });

  test('setOnline to the same value is a no-op (no notification)', () => {
    const cb = jest.fn();
    onOfflineChange(cb);
    setOnline(true); // already true
    expect(cb).not.toHaveBeenCalled();
  });
});

describe('onOfflineChange', () => {
  test('notifies subscribers with the new state on change', () => {
    const cb = jest.fn();
    onOfflineChange(cb);
    setOnline(false);
    expect(cb).toHaveBeenCalledWith(false);
    setOnline(true);
    expect(cb).toHaveBeenCalledWith(true);
    expect(cb).toHaveBeenCalledTimes(2);
  });

  test('supports multiple subscribers', () => {
    const a = jest.fn();
    const b = jest.fn();
    onOfflineChange(a);
    onOfflineChange(b);
    setOnline(false);
    expect(a).toHaveBeenCalledWith(false);
    expect(b).toHaveBeenCalledWith(false);
  });

  test('unsubscribe stops notifications', () => {
    const cb = jest.fn();
    const unsubscribe = onOfflineChange(cb);
    unsubscribe();
    setOnline(false);
    expect(cb).not.toHaveBeenCalled();
  });
});

describe('OfflineError', () => {
  test('defaults to OFFLINE_WRITE_MESSAGE', () => {
    const err = new OfflineError();
    expect(err.message).toBe(OFFLINE_WRITE_MESSAGE);
    expect(err.name).toBe('OfflineError');
    expect(err.offline).toBe(true);
  });

  test('accepts a custom message', () => {
    const err = new OfflineError('custom');
    expect(err.message).toBe('custom');
  });
});

describe('syncOnlineFromResponse', () => {
  test('marks online for a normal response', () => {
    setOnline(false);
    syncOnlineFromResponse({ headers: new Headers() });
    expect(isOnline()).toBe(true);
  });

  test('marks offline when the offline-cache header is present', () => {
    const headers = new Headers();
    headers.set(OFFLINE_CACHE_HEADER, OFFLINE_CACHE_HEADER_VALUE);
    syncOnlineFromResponse({ headers });
    expect(isOnline()).toBe(false);
  });

  test('tolerates a response without a headers object', () => {
    expect(() => syncOnlineFromResponse({})).not.toThrow();
    expect(isOnline()).toBe(true);
  });
});

describe('purgeOfflineNotebook', () => {
  function fakeCaches(urls) {
    const store = new Map(urls.map((u) => [u, { url: u }]));
    const cache = {
      keys: async () => [...store.values()],
      delete: jest.fn(async (req) => store.delete(req.url)),
    };
    return { open: jest.fn(async () => cache), store };
  }

  test("drops every cached entry of that notebook and nothing else", async () => {
    const c = fakeCaches([
      'http://localhost/n/work/note?path=a.md',
      'http://localhost/n/work/raw?path=a.md',
      'http://localhost/n/work/tree',
      `http://localhost/n/work/resources/${'a'.repeat(64)}/thumb?w=320`,
      'http://localhost/n/work2/note?path=a.md', // a different notebook sharing the prefix
      'http://localhost/n/home/tree',
      'http://localhost/api/v1/notebooks',
    ]);
    expect(await purgeOfflineNotebook('work', c)).toBe(4);
    expect(c.open).toHaveBeenCalledWith(OFFLINE_CACHE_NAME);
    expect([...c.store.keys()]).toEqual([
      'http://localhost/n/work2/note?path=a.md',
      'http://localhost/n/home/tree',
      'http://localhost/api/v1/notebooks',
    ]);
  });

  test('matches the slug the way request URLs encode it', async () => {
    const c = fakeCaches(['http://localhost/n/my%20nb/tree']);
    expect(await purgeOfflineNotebook('my nb', c)).toBe(1);
  });

  test('is a no-op where Cache Storage does not exist', async () => {
    expect(globalThis.caches).toBeUndefined();
    expect(await purgeOfflineNotebook('work')).toBe(0);
  });

  test('never throws: a failing cache counts as nothing purged', async () => {
    const broken = { open: async () => { throw new Error('quota'); } };
    expect(await purgeOfflineNotebook('work', broken)).toBe(0);
  });
});

describe('noteCacheStatus (#119)', () => {
  test('no cached copy at all is "uncached", regardless of server mtime', () => {
    expect(noteCacheStatus(1000, null)).toBe('uncached');
    expect(noteCacheStatus(undefined, null)).toBe('uncached');
  });

  test('a cached copy at least as new as the server mtime is "fresh"', () => {
    expect(noteCacheStatus(1000, 1000 * 1000)).toBe('fresh'); // exactly equal
    expect(noteCacheStatus(1000, 2000 * 1000)).toBe('fresh'); // cached after the server's mtime
  });

  test('a cached copy older than the server mtime is "stale"', () => {
    expect(noteCacheStatus(2000, 1000 * 1000)).toBe('stale');
  });

  test('with a cached copy but no comparable server mtime, trust the cache ("fresh")', () => {
    expect(noteCacheStatus(0, 500)).toBe('fresh');
    expect(noteCacheStatus(undefined, 500)).toBe('fresh');
  });
});

describe('cachedNoteTimestamps (#119)', () => {
  function fakeCaches(entries) {
    // entries: [{url, lastModified}]
    const store = entries.map(({ url, lastModified }) => ({
      req: { url },
      res: { headers: { get: (n) => (n === 'Last-Modified' && lastModified ? lastModified : '') } },
    }));
    const cache = {
      keys: async () => store.map((e) => e.req),
      match: async (req) => store.find((e) => e.req === req)?.res,
    };
    return { open: jest.fn(async () => cache) };
  }

  test('maps each cached note GET to its Last-Modified time, in ms', async () => {
    const c = fakeCaches([
      { url: 'http://localhost/n/work/note?path=a.md', lastModified: 'Thu, 01 Jan 2026 00:00:00 GMT' },
      { url: 'http://localhost/n/work/note?path=sub%2Fb.md', lastModified: 'Fri, 02 Jan 2026 00:00:00 GMT' },
    ]);
    const map = await cachedNoteTimestamps('work', c);
    expect(c.open).toHaveBeenCalledWith(OFFLINE_CACHE_NAME);
    expect(map.get('a.md')).toBe(Date.parse('Thu, 01 Jan 2026 00:00:00 GMT'));
    expect(map.get('sub/b.md')).toBe(Date.parse('Fri, 02 Jan 2026 00:00:00 GMT'));
  });

  test('ignores entries for a different notebook, a different route, or missing the path query', async () => {
    const c = fakeCaches([
      { url: 'http://localhost/n/other/note?path=a.md', lastModified: 'Thu, 01 Jan 2026 00:00:00 GMT' },
      { url: 'http://localhost/n/work/raw?path=a.md', lastModified: 'Thu, 01 Jan 2026 00:00:00 GMT' },
      { url: 'http://localhost/n/work/tree', lastModified: 'Thu, 01 Jan 2026 00:00:00 GMT' },
      { url: 'http://localhost/n/work/note', lastModified: 'Thu, 01 Jan 2026 00:00:00 GMT' },
    ]);
    const map = await cachedNoteTimestamps('work', c);
    expect(map.size).toBe(0);
  });

  test('ignores an entry with no (or an unparsable) Last-Modified header', async () => {
    const c = fakeCaches([
      { url: 'http://localhost/n/work/note?path=a.md', lastModified: '' },
      { url: 'http://localhost/n/work/note?path=b.md', lastModified: 'not a date' },
    ]);
    const map = await cachedNoteTimestamps('work', c);
    expect(map.size).toBe(0);
  });

  test('matches the slug the way request URLs encode it', async () => {
    const c = fakeCaches([
      { url: 'http://localhost/n/my%20nb/note?path=a.md', lastModified: 'Thu, 01 Jan 2026 00:00:00 GMT' },
    ]);
    const map = await cachedNoteTimestamps('my nb', c);
    expect(map.size).toBe(1);
  });

  test('is a no-op where Cache Storage does not exist', async () => {
    const map = await cachedNoteTimestamps('work');
    expect(map.size).toBe(0);
  });

  test('never throws: a failing cache counts as nothing cached', async () => {
    const broken = { open: async () => { throw new Error('quota'); } };
    const map = await cachedNoteTimestamps('work', broken);
    expect(map.size).toBe(0);
  });
});

describe('offlineCacheSize (#126)', () => {
  // entries: [{url, contentLength?, blobSize?}]. A missing contentLength
  // forces the blob()-fallback path; omit both to simulate a key whose
  // match() comes back empty (evicted between keys() and match()).
  function fakeCaches(entries) {
    const store = entries.map(({ url, contentLength, blobSize }) => ({
      req: { url },
      res: contentLength === undefined && blobSize === undefined ? null : {
        headers: { get: (n) => (n === 'Content-Length' && contentLength !== undefined ? String(contentLength) : '') },
        clone: () => ({ blob: async () => ({ size: blobSize }) }),
      },
    }));
    const cache = {
      keys: async () => store.map((e) => e.req),
      match: async (req) => store.find((e) => e.req === req)?.res ?? undefined,
    };
    return { open: jest.fn(async () => cache) };
  }

  test('sums Content-Length across every cached entry', async () => {
    const c = fakeCaches([
      { url: 'http://localhost/n/work/note?path=a.md', contentLength: 100 },
      { url: 'http://localhost/n/work/note?path=b.md', contentLength: 250 },
    ]);
    expect(await offlineCacheSize(c)).toBe(350);
    expect(c.open).toHaveBeenCalledWith(OFFLINE_CACHE_NAME);
  });

  test('falls back to the blob size when Content-Length is missing', async () => {
    const c = fakeCaches([
      { url: 'http://localhost/n/work/note?path=a.md', blobSize: 64 },
    ]);
    expect(await offlineCacheSize(c)).toBe(64);
  });

  test('falls back to the blob size when Content-Length is present but not a number', async () => {
    const c = fakeCaches([{ url: 'http://localhost/n/work/note?path=a.md', contentLength: 'bogus', blobSize: 9 }]);
    expect(await offlineCacheSize(c)).toBe(9);
  });

  test('skips a key whose match() comes back empty', async () => {
    const c = fakeCaches([
      { url: 'http://localhost/n/work/note?path=a.md', contentLength: 10 },
      { url: 'http://localhost/n/work/gone' }, // no res at all
    ]);
    expect(await offlineCacheSize(c)).toBe(10);
  });

  test('an empty cache is 0', async () => {
    expect(await offlineCacheSize(fakeCaches([]))).toBe(0);
  });

  test('is 0 where Cache Storage does not exist', async () => {
    expect(await offlineCacheSize()).toBe(0);
  });

  test('never throws: a failing cache counts as 0', async () => {
    const broken = { open: async () => { throw new Error('quota'); } };
    expect(await offlineCacheSize(broken)).toBe(0);
  });
});

describe('pingServer (#127)', () => {
  test('a successful (ok) response marks online and resolves true', async () => {
    setOnline(false);
    const fetchFn = jest.fn(async () => ({ ok: true }));
    await expect(pingServer(fetchFn)).resolves.toBe(true);
    expect(isOnline()).toBe(true);
    expect(fetchFn).toHaveBeenCalledWith('/healthz', { cache: 'no-store' });
  });

  test('a non-ok response marks offline and resolves false', async () => {
    setOnline(true);
    const fetchFn = jest.fn(async () => ({ ok: false }));
    await expect(pingServer(fetchFn)).resolves.toBe(false);
    expect(isOnline()).toBe(false);
  });

  test('a network error (rejected fetch) marks offline and resolves false, never throwing', async () => {
    setOnline(true);
    const fetchFn = jest.fn(async () => { throw new Error('network down'); });
    await expect(pingServer(fetchFn)).resolves.toBe(false);
    expect(isOnline()).toBe(false);
  });

  test('defaults to the global fetch when no fetchFn is given', async () => {
    setOnline(false);
    const real = globalThis.fetch;
    globalThis.fetch = jest.fn(async () => ({ ok: true }));
    try {
      await expect(pingServer()).resolves.toBe(true);
      expect(isOnline()).toBe(true);
      expect(globalThis.fetch).toHaveBeenCalledWith('/healthz', { cache: 'no-store' });
    } finally {
      globalThis.fetch = real;
    }
  });
});

describe('startHeartbeat / stopHeartbeat (#127)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => { stopHeartbeat(); jest.useRealTimers(); });

  test('pings once immediately, then every HEARTBEAT_INTERVAL_MS by default', () => {
    const fetchFn = jest.fn(async () => ({ ok: true }));
    startHeartbeat(fetchFn);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  test('accepts a custom interval', () => {
    const fetchFn = jest.fn(async () => ({ ok: true }));
    startHeartbeat(fetchFn, 5000);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(4999);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  test('is idempotent: starting again replaces the previous timer rather than stacking another', () => {
    const fetchFn = jest.fn(async () => ({ ok: true }));
    startHeartbeat(fetchFn, 5000);
    jest.advanceTimersByTime(4000);
    startHeartbeat(fetchFn, 5000); // restarts the countdown, +1 immediate ping
    expect(fetchFn).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(4000);
    expect(fetchFn).toHaveBeenCalledTimes(2); // the old timer did NOT also fire at the 9s mark
    jest.advanceTimersByTime(1000);
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  test('stopHeartbeat clears the timer; a second call is a harmless no-op', () => {
    const fetchFn = jest.fn(async () => ({ ok: true }));
    startHeartbeat(fetchFn, 5000);
    stopHeartbeat();
    jest.advanceTimersByTime(20000);
    expect(fetchFn).toHaveBeenCalledTimes(1); // only the immediate one
    expect(() => stopHeartbeat()).not.toThrow();
  });

  describe('hidden tabs (#26)', () => {
    function setHidden(hidden) {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    }
    afterEach(() => { delete document.hidden; });

    test('interval ticks are skipped while the tab is hidden', () => {
      const fetchFn = jest.fn(async () => ({ ok: true }));
      startHeartbeat(fetchFn, 5000);
      setHidden(true);
      jest.advanceTimersByTime(20000);
      expect(fetchFn).toHaveBeenCalledTimes(1); // only the immediate one
      setHidden(false);
      jest.advanceTimersByTime(5000);
      expect(fetchFn).toHaveBeenCalledTimes(2);
    });

    test('becoming visible again pings right away', () => {
      const fetchFn = jest.fn(async () => ({ ok: true }));
      startHeartbeat(fetchFn, 5000);
      setHidden(true);
      document.dispatchEvent(new Event('visibilitychange'));
      expect(fetchFn).toHaveBeenCalledTimes(1);
      setHidden(false);
      document.dispatchEvent(new Event('visibilitychange'));
      expect(fetchFn).toHaveBeenCalledTimes(2);
    });

    test('stopHeartbeat removes the visibility listener; restarting does not stack it', () => {
      const fetchFn = jest.fn(async () => ({ ok: true }));
      startHeartbeat(fetchFn, 5000);
      startHeartbeat(fetchFn, 5000);
      expect(fetchFn).toHaveBeenCalledTimes(2);
      document.dispatchEvent(new Event('visibilitychange'));
      expect(fetchFn).toHaveBeenCalledTimes(3); // one listener, not two
      stopHeartbeat();
      document.dispatchEvent(new Event('visibilitychange'));
      expect(fetchFn).toHaveBeenCalledTimes(3);
    });
  });

  test('defaults to the global fetch and HEARTBEAT_INTERVAL_MS when neither is given', () => {
    const real = globalThis.fetch;
    globalThis.fetch = jest.fn(async () => ({ ok: true }));
    try {
      startHeartbeat();
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
      expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    } finally {
      globalThis.fetch = real;
    }
  });
});

describe('cacheIfUncontrolled (#125)', () => {
  function fakeCaches() {
    const cache = { put: jest.fn(async () => {}) };
    return { open: jest.fn(async () => cache), cache };
  }

  test('writes directly to the offline cache when the page is not service-worker controlled', async () => {
    const c = fakeCaches();
    const res = { clone: () => 'cloned-response' };
    await withServiceWorker(null, () => cacheIfUncontrolled('/n/nb/note?path=a.md', res, c));
    expect(c.open).toHaveBeenCalledWith(OFFLINE_CACHE_NAME);
    // The original response is cloned before being handed to cache.put —
    // a caller still needs the original, unconsumed, for its own use.
    expect(c.cache.put).toHaveBeenCalledWith('/n/nb/note?path=a.md', 'cloned-response');
  });

  test('content behind a lock is never written: the deny header and a 423 are refused (#158)', async () => {
    const c = fakeCaches();
    const clone = () => 'cloned-response';
    const denied = { clone, status: 200, headers: new Headers({ 'X-Noteroot-Offline-Cache': 'deny' }) };
    const locked = { clone, status: 423, headers: new Headers() };
    await withServiceWorker(null, () => cacheIfUncontrolled('/n/nb/note?path=a.md', denied, c));
    await withServiceWorker(null, () => cacheIfUncontrolled('/n/nb/note?path=a.md', locked, c));
    expect(c.open).not.toHaveBeenCalled();
    const plain = { clone, status: 200, headers: new Headers() };
    await withServiceWorker(null, () => cacheIfUncontrolled('/n/nb/note?path=a.md', plain, c));
    expect(c.cache.put).toHaveBeenCalledTimes(1);
  });

  test('a response without a working clone() is swallowed, not thrown', async () => {
    const c = fakeCaches();
    await withServiceWorker(null, () => expect(cacheIfUncontrolled('/n/nb/note?path=a.md', {}, c)).resolves.toBeUndefined());
    expect(c.cache.put).not.toHaveBeenCalled();
  });

  test('does nothing once the service worker is controlling the page — its own fetch interception already caches it', async () => {
    const c = fakeCaches();
    await withServiceWorker({}, () => cacheIfUncontrolled('/n/nb/note?path=a.md', {}, c));
    expect(c.open).not.toHaveBeenCalled();
  });

  test('is a no-op where Cache Storage does not exist', async () => {
    await expect(cacheIfUncontrolled('/n/nb/note?path=a.md', {}, undefined)).resolves.toBeUndefined();
  });

  test('never throws: a failing cache is swallowed', async () => {
    const broken = { open: async () => { throw new Error('quota'); } };
    await withServiceWorker(null, () => expect(cacheIfUncontrolled('/n/nb/note?path=a.md', {}, broken)).resolves.toBeUndefined());
  });
});

describe('whenOnline', () => {
  test('resolves at once when already online', async () => {
    await expect(whenOnline()).resolves.toBeUndefined();
  });

  test('waits for the connection to come back, then stops listening', async () => {
    setOnline(false);
    let done = false;
    const waiting = whenOnline().then(() => { done = true; });
    await Promise.resolve();
    expect(done).toBe(false);

    setOnline(true);
    await waiting;
    expect(done).toBe(true);

    // A later drop and return must not disturb the settled promise.
    setOnline(false);
    setOnline(true);
  });
});
