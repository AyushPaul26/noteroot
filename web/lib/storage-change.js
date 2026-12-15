/**
 * Settings, Server: change where notes are stored (#252, ADR 0007).
 * The server only inspects a candidate location on check and applies
 * nothing; a confirmed choice takes effect at the next start. Credentials
 * are never entered or shown here: they stay in the server's environment.
 */

const URL_CHANGE = '/api/v1/storage/change';

export const STATE_TEXT = {
  empty: 'The location is empty.',
  data: 'The location holds data that is not a NoteRoot store.',
  same: 'The location is the store this server already uses.',
  other: 'The location holds another NoteRoot store.',
  corrupt: 'The location has a store marker that cannot be read.',
  unsupported: 'The location was written by a newer version of NoteRoot.',
};

const CHOICE_TEXT = {
  migrate: 'Migrate',
  start_fresh: 'Start fresh',
  attach: 'Attach',
};

async function call(url, method, body, f) {
  const init = { method, headers: { Accept: 'application/json' } };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  if (method !== 'GET') init.headers['X-CSRF-Token'] = '1';
  const r = await f(url, init);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}

/** Read what a candidate location holds and which choices exist. Writes nothing. */
export const checkStorageChange = (loc, f = fetch) => call(URL_CHANGE, 'POST', loc, f);

/** Perform start_fresh or attach; the switch happens at the next start. */
export const confirmStorageChange = (loc, choice, f = fetch) =>
  call(`${URL_CHANGE}/confirm`, 'POST', { ...loc, choice }, f);

/** The queued change, if any. */
export const readStorageChange = (f = fetch) => call(URL_CHANGE, 'GET', undefined, f);

/** Drop a queued change; the current location stays. */
export const cancelStorageChange = (f = fetch) => call(URL_CHANGE, 'DELETE', undefined, f);

/**
 * Render the check answer into `container`. Every choice is a button;
 * the unavailable ones are disabled and say why in text.
 */
export function renderChangeOptions(container, answer, onPick) {
  if (!container) return;
  if (!answer) {
    container.replaceChildren();
    return;
  }
  const head = document.createElement('p');
  head.className = 'help-text';
  head.textContent = STATE_TEXT[answer.state] || '';
  const list = document.createElement('ul');
  list.className = 'storage-change-options';
  for (const o of answer.options || []) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn';
    b.textContent = CHOICE_TEXT[o.choice] || o.choice;
    b.disabled = !o.available;
    b.addEventListener('click', () => onPick(o.choice));
    li.append(b);
    if (!o.available && o.reason) {
      const why = document.createElement('small');
      why.className = 'muted';
      why.textContent = ` ${o.reason}`;
      li.append(why);
    }
    list.append(li);
  }
  container.replaceChildren(head, list);
}
