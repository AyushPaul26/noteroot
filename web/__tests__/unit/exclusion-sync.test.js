/**
 * Exclusions shared between tabs, in memory only (#151).
 */
import { jest } from '@jest/globals';
import { startExclusionSync, EXCLUSION_CHANNEL } from '../../lib/exclusion-sync.js';
import { excludeScope, releaseScope, resetExclusions, isOfflineEligible } from '../../lib/offline-policy.js';

// Two in-memory "tabs": a message posted on one is delivered to the other.
function fakeChannels() {
  const ends = [];
  const make = () => {
    const end = { onmessage: null, closed: false, sent: [] };
    end.postMessage = (data) => {
      end.sent.push(data);
      for (const o of ends) if (o !== end && !o.closed) o.onmessage?.({ data });
    };
    end.close = () => { end.closed = true; };
    ends.push(end);
    return end;
  };
  return { make, ends };
}

beforeEach(() => resetExclusions());

test('an exclusion learned here reaches the other tab, and a release too', () => {
  const { make, ends } = fakeChannels();
  const stopA = startExclusionSync({ createChannel: make });
  expect(ends[0].sent[0]).toEqual({ type: 'hello' });
  excludeScope('work', 'priv', 'lock');
  expect(ends[0].sent).toContainEqual({ type: 'exclude', slug: 'work', path: 'priv', reason: 'lock' });
  releaseScope('work', 'priv', 'lock');
  expect(ends[0].sent).toContainEqual({ type: 'release', slug: 'work', path: 'priv', reason: 'lock' });
  stopA();
});

test('a message from another tab is applied without being echoed back', () => {
  const { make, ends } = fakeChannels();
  const debug = jest.fn();
  const stop = startExclusionSync({ createChannel: make, log: { debug } });
  const sentBefore = ends[0].sent.length;
  ends[0].onmessage({ data: { type: 'exclude', slug: 'work', path: '', reason: 'encryption' } });
  expect(isOfflineEligible('work', 'a.md')).toBe(false);
  expect(ends[0].sent.length).toBe(sentBefore);
  ends[0].onmessage({ data: { type: 'release', slug: 'work', path: '', reason: 'encryption' } });
  expect(isOfflineEligible('work', 'a.md')).toBe(true);
  expect(debug).toHaveBeenCalledWith('exclusions shared between tabs', { type: 'exclude' });
  stop();
});

test('a tab that opens asks, and the others answer with what they know', () => {
  const { make, ends } = fakeChannels();
  const stop = startExclusionSync({ createChannel: make });
  excludeScope('locked', '', 'lock');
  ends[0].onmessage({ data: { type: 'hello' } }); // another tab just opened
  const answer = ends[0].sent.find((m) => m.type === 'state');
  expect(answer).toEqual({ type: 'state', items: [{ slug: 'locked', path: '', reasons: ['lock'] }] });
  resetExclusions(); // ... and that new tab starts empty, then receives the answer
  expect(isOfflineEligible('locked', 'a.md')).toBe(true);
  ends[0].onmessage({ data: answer });
  expect(isOfflineEligible('locked', 'a.md')).toBe(false);
  stop();
});

test('malformed messages change nothing', () => {
  const { make, ends } = fakeChannels();
  const stop = startExclusionSync({ createChannel: make });
  const feed = (data) => ends[0].onmessage({ data });
  feed(null);
  feed('text');
  feed({ type: 'exclude', slug: 1, path: '', reason: 'x' });
  feed({ type: 'release', slug: 'w' });
  feed({ type: 'state', items: 'no' });
  feed({ type: 'state', items: [null, { slug: 'w', path: 1, reasons: [] }, { slug: 'w', path: '', reasons: 'x' }, { slug: 'w', path: '', reasons: [5] }] });
  feed({ type: 'unknown' });
  ends[0].onmessage({});
  ends[0].onmessage(undefined);
  expect(isOfflineEligible('w', 'a.md')).toBe(true);
  stop();
});

test('a reset (sign-out) in one tab is not shared', () => {
  const { make, ends } = fakeChannels();
  const stop = startExclusionSync({ createChannel: make });
  excludeScope('work', '', 'lock');
  const n = ends[0].sent.length;
  resetExclusions();
  expect(ends[0].sent.length).toBe(n);
  stop();
});

test('stopping closes the channel and stops sending', () => {
  const { make, ends } = fakeChannels();
  const stop = startExclusionSync({ createChannel: make });
  stop();
  expect(ends[0].closed).toBe(true);
  excludeScope('work', '', 'lock');
  expect(ends[0].sent).toEqual([{ type: 'hello' }]);
});

test('without BroadcastChannel it does nothing', () => {
  expect(startExclusionSync({ createChannel: () => null })()).toBeUndefined();
});

describe('the default channel', () => {
  afterEach(() => { delete globalThis.BroadcastChannel; });

  test('uses BroadcastChannel under the agreed name when it exists', () => {
    const made = [];
    globalThis.BroadcastChannel = class {
      constructor(name) { made.push(name); this.postMessage = jest.fn(); this.close = jest.fn(); }
    };
    startExclusionSync()();
    expect(made).toEqual([EXCLUSION_CHANNEL]);
  });

  test('is absent where the browser has none', () => {
    delete globalThis.BroadcastChannel;
    expect(startExclusionSync()()).toBeUndefined();
  });
});
