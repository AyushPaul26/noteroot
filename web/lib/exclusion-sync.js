/**
 * Keeps the memory-only exclusion list (offline-policy.js, #158) the same
 * in every tab of this browser (#151).
 *
 * A tab that learns a notebook, folder or note is protected (a lock, an
 * encrypted notebook, a denied response) tells the others over a
 * BroadcastChannel, and a tab that opens asks the others for what they
 * already know. Nothing is written to localStorage or IndexedDB: the paths
 * of protected items only ever travel between live tabs.
 *
 * A reset (sign-out) is deliberately not shared: dropping another tab's
 * knowledge could only make it less careful.
 */

import { onExclusionChange, listExclusions, excludeScope, releaseScope } from './offline-policy.js';

export const EXCLUSION_CHANNEL = 'noteroot-offline-exclusions';

const isStr = (v) => typeof v === 'string';
const wellFormed = (m) => isStr(m.slug) && isStr(m.path) && isStr(m.reason);

function defaultChannel(name) {
  return typeof BroadcastChannel === 'function' ? new BroadcastChannel(name) : null;
}

/**
 * Start sharing exclusions with the other tabs. Returns a function that
 * stops it. Without BroadcastChannel it does nothing: each tab then relies
 * on its own rebuild of the list.
 */
export function startExclusionSync({ createChannel = defaultChannel, log = { debug() {} } } = {}) {
  const channel = createChannel(EXCLUSION_CHANNEL);
  if (!channel) return () => {};
  let applying = false;
  const apply = (fn) => {
    applying = true;
    try { fn(); } finally { applying = false; }
  };

  const off = onExclusionChange((change) => {
    if (applying || change.type === 'reset') return;
    channel.postMessage(change);
  });

  channel.onmessage = (ev) => {
    const m = ev?.data;
    if (!m || typeof m !== 'object') return;
    if (m.type === 'exclude' && wellFormed(m)) {
      apply(() => excludeScope(m.slug, m.path, m.reason));
    } else if (m.type === 'release' && wellFormed(m)) {
      apply(() => releaseScope(m.slug, m.path, m.reason));
    } else if (m.type === 'hello') {
      channel.postMessage({ type: 'state', items: listExclusions() });
    } else if (m.type === 'state' && Array.isArray(m.items)) {
      apply(() => {
        for (const it of m.items) {
          if (!isStr(it?.slug) || !isStr(it.path) || !Array.isArray(it.reasons)) continue;
          for (const reason of it.reasons) if (isStr(reason)) excludeScope(it.slug, it.path, reason);
        }
      });
    } else {
      return;
    }
    log.debug('exclusions shared between tabs', { type: m.type });
  };
  channel.postMessage({ type: 'hello' });

  return () => {
    off();
    channel.onmessage = null;
    channel.close();
  };
}
