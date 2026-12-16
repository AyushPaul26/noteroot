/**
 * UI integration: the real index.html + app.js running in jsdom against
 * an in-memory fake of the noteroot HTTP API. Covers the tree (folders,
 * counts, collapse, decorations), note/folder CRUD through the dialogs,
 * the trash panel, the status bar, theme and tree placement.
 *
 * One app instance per file (ES modules are evaluated once), so the
 * tests form a single ordered scenario.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '..', '..', 'index.html'), 'utf8');

// --- fake server -------------------------------------------------------

const notes = new Map([
  ['welcome.md', '---\nid: abc\n---\nHello brave new world\n\nSecond paragraph here.'],
  ['work/plan.md', 'plan one two three'],
  ['work/deep/x.md', 'x'],
]);
const folders = new Set(['work', 'work/deep', 'empty']);
const folderPrefs = new Map(); // path -> {emoji, color}, the server-side store
const trash = [];
const requests = [];
// Git history for welcome.md, newest first, as the server would report it.
const HISTORY_COMMITS = [
  { hash: 'h1', shortHash: 'aaa1111', date: 1700000200, author: 'a', message: 'third change', isMerge: false },
  { hash: 'h2', shortHash: 'bbb2222', date: 1700000100, author: 'a', message: 'second change', isMerge: false },
  { hash: 'h3', shortHash: 'ccc3333', date: 1700000000, author: 'a', message: 'first change', isMerge: false },
];
// Per-request latency for GET /note/diff, consumed in order (see the
// stale-diff test: the first request must not outshine the second).
let diffDelays = [];
let retention = 0; // notebook trash retention, in days; 0 = never
const DAY = 86400;
const purgeDue = () => {
  let purged = 0;
  for (let i = trash.length - 1; i >= 0; i -= 1) {
    if (retention > 0 && trash[i].deletedAt < Date.now() / 1000 - retention * DAY) {
      trash.splice(i, 1);
      purged += 1;
    }
  }
  return purged;
};

function buildTree() {
  const root = { name: '', path: '', isDir: true, children: [] };
  const byPath = { '': root };
  const dirs = [...folders].sort();
  for (const d of dirs) {
    const parent = d.includes('/') ? d.slice(0, d.lastIndexOf('/')) : '';
    const n = { name: d.slice(d.lastIndexOf('/') + 1), path: d, isDir: true, children: [] };
    byPath[d] = n;
    byPath[parent].children.push(n);
  }
  for (const p of [...notes.keys()].sort()) {
    const parent = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
    byPath[parent].children.push({ name: p.slice(p.lastIndexOf('/') + 1), path: p, isDir: false, size: notes.get(p).length });
  }
  return root;
}

// Like the real vault, writes create missing parent folders.
function addParents(path) {
  const parts = path.split('/').slice(0, -1);
  parts.forEach((_, i) => folders.add(parts.slice(0, i + 1).join('/')));
}

const sha = (p) => `sha-${p}-${notes.get(p)?.length}`;
// A tiny stand-in for the real server's frontmatter.Parse: enough to
// pull the url: line back out of the stored markdown for GET /note.
const urlOf = (p) => /^url: "?([^"\n]*)"?$/m.exec(notes.get(p) || '')?.[1] || '';
const respond = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  statusText: String(status),
  json: async () => body,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

async function fakeFetch(url, init = {}) {
  const u = new URL(url, 'http://x');
  const method = (init.method || 'GET').toUpperCase();
  const p = u.searchParams.get('path');
  requests.push(`${method} ${u.pathname}${u.search}`);
  const body = init.body ? (init.headers?.['Content-Type'] === 'application/json' ? JSON.parse(init.body) : init.body) : null;
  const route = `${method} ${u.pathname}`;
  switch (route) {
    case 'GET /api/v1/notebooks': return respond(200, { notebooks: [{ slug: 'nb' }] });
    case 'GET /n/nb/tree': return respond(200, buildTree());
    case 'GET /n/nb/plugins/panels': return respond(200, {});
    // Same field names as the Go API's plugins.Info (#176).
    case 'GET /n/nb/plugins': return respond(200, [
      { name: 'word-count', description: 'Counts words', enabled: true, loaded: true },
      { name: 'bad-one', enabled: true, loaded: false, problem: 'manifest: version is required' },
      { name: 'tagger', description: 'Tags notes', enabled: false, loaded: false },
    ]);
    case 'GET /n/nb/tags': return respond(200, { tags: { alpha: ['welcome.md'], beta: ['welcome.md', 'fresh-start.md'] } });
    case 'GET /n/nb/note':
      if (!notes.has(p)) return respond(404, { error: 'not found' });
      return respond(200, {
        // welcome.md carries headings (for the panel's table of contents),
        // tags and links; everything else renders as a single paragraph.
        html: `<p>${p}</p>` + (p === 'welcome.md'
          ? '<h1>Alpha heading</h1><h2>Beta heading</h2>' : ''),
        sha: sha(p),
        title: p,
        tags: p === 'welcome.md' ? ['alpha', '#beta'] : [],
        url: urlOf(p),
        outgoing: p === 'welcome.md' ? [{ path: 'work/plan.md', label: 'the plan' }] : [],
        backlinks: p === 'welcome.md' ? [{ path: 'fresh-start.md', title: 'Fresh start' }] : [],
      });
    case 'GET /n/nb/raw':
      return notes.has(p) ? respond(200, notes.get(p)) : respond(404, { error: 'not found' });
    case 'PUT /n/nb/note':
      if (init.headers['If-None-Match'] === '*' && notes.has(p)) return respond(412, { error: 'precondition failed' });
      notes.set(p, body);
      addParents(p);
      return respond(200, { sha: sha(p) });
    case 'PATCH /n/nb/note':
      notes.set(body.to, notes.get(body.from));
      addParents(body.to);
      notes.delete(body.from);
      return respond(200, body);
    case 'DELETE /n/nb/note':
      trash.push({ name: `t-${trash.length}`, origPath: p, deletedAt: 1700000000 });
      notes.delete(p);
      return respond(200, { trashed: [] });
    case 'POST /n/nb/folder': folders.add(body.path); addParents(body.path); return respond(201, body);
    case 'PATCH /n/nb/folder': {
      for (const d of [...folders]) {
        if (d === body.from || d.startsWith(`${body.from}/`)) { folders.delete(d); folders.add(body.to + d.slice(body.from.length)); }
      }
      for (const n of [...notes.keys()]) {
        if (n.startsWith(`${body.from}/`)) { notes.set(body.to + n.slice(body.from.length), notes.get(n)); notes.delete(n); }
      }
      for (const k of [...folderPrefs.keys()]) {
        if (k === body.from || k.startsWith(`${body.from}/`)) {
          const v = folderPrefs.get(k);
          folderPrefs.delete(k);
          folderPrefs.set(body.to + k.slice(body.from.length), v);
        }
      }
      return respond(200, body);
    }
    case 'DELETE /n/nb/folder':
      for (const n of [...notes.keys()]) {
        if (n.startsWith(`${p}/`)) { trash.push({ name: `t-${trash.length}`, origPath: n, deletedAt: 1700000000 }); notes.delete(n); }
      }
      for (const d of [...folders]) if (d === p || d.startsWith(`${p}/`)) folders.delete(d);
      for (const k of [...folderPrefs.keys()]) if (k === p || k.startsWith(`${p}/`)) folderPrefs.delete(k);
      return respond(200, { path: p, trashed: [] });
    case 'GET /n/nb/folder-prefs':
      return respond(200, { prefs: Object.fromEntries(folderPrefs) });
    case 'PUT /n/nb/folder-prefs':
      if (body.emoji || body.color) folderPrefs.set(body.path, { emoji: body.emoji || '', color: body.color || '' });
      else folderPrefs.delete(body.path);
      return respond(200, body);
    case 'GET /n/nb/trash':
      return respond(200, {
        entries: trash.map((t) => (retention > 0
          ? { ...t, expiresAt: t.deletedAt + retention * DAY } : { ...t })),
        retentionDays: retention,
      });
    case 'POST /n/nb/trash/restore': {
      const i = trash.findIndex((t) => t.name === u.searchParams.get('name'));
      const [e] = trash.splice(i, 1);
      notes.set(e.origPath, 'restored');
      return respond(200, { path: e.origPath });
    }
    case 'DELETE /n/nb/trash': {
      const name = u.searchParams.get('name');
      const i = trash.findIndex((t) => t.name === name);
      if (i >= 0) trash.splice(i, 1);
      return respond(200, { deleted: name });
    }
    case 'PUT /n/nb/trash/settings':
      retention = Number(body.retentionDays) || 0;
      return respond(200, { retentionDays: retention, purged: purgeDue() });
    case 'POST /n/nb/trash/purge': {
      if (u.searchParams.get('all') === '1') {
        const purged = trash.length;
        trash.length = 0;
        return respond(200, { purged });
      }
      return respond(200, { purged: purgeDue() });
    }
    case 'GET /n/nb/note/history':
      return respond(200, { commits: HISTORY_COMMITS, hasMore: false });
    case 'GET /n/nb/note/diff': {
      const ms = diffDelays.shift() || 0;
      if (ms) await sleep(ms);
      const from = u.searchParams.get('from');
      const to = u.searchParams.get('to');
      return respond(200, {
        diff: `diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n@@ -1 +1 @@\n-${from}\n+showing ${to}`,
      });
    }
    case 'GET /healthz':
      return respond(200, { status: 'ok', version: '1.2.3-test', timezone: 'UTC' });
    case 'GET /n/nb/resources/stats':
      return respond(200, {
        backend: 'local',
        journal: { committed: 3, pending: 1 },
        usedBytes: 12345,
        reservedBytes: 512,
        quotaBytes: 0,
      });
    case 'GET /n/nb/resources':
      return respond(200, [
        { sha: 'b'.repeat(64), filename: 'pic.png', mime: 'image/png', size: 2048 },
        { sha: 'c'.repeat(64), filename: 'paper.pdf', mime: 'application/pdf', size: 1048576 },
      ]);
    case 'POST /n/nb/resources/presign':
      return respond(200, { direct: true });
    case 'POST /n/nb/resources':
      return respond(201, {
        sha: 'a'.repeat(64),
        filename: u.searchParams.get('filename') || 'upload.bin',
        mime: body && typeof body === 'object' && body.type ? body.type : 'text/plain',
        created: true,
        size: 0,
      });
    case 'POST /n/nb/resources/fetch':
      return respond(201, {
        sha: 'd'.repeat(64),
        filename: new URL(body.url).pathname.split('/').pop(),
        mime: 'image/jpeg',
        created: true,
        size: 0,
      });
    default: return respond(200, {}); // locks etc.
  }
}

// --- helpers -----------------------------------------------------------

const $ = (id) => document.getElementById(id);
const q = (sel) => document.querySelector(sel);
const qa = (sel) => [...document.querySelectorAll(sel)];
const sleep = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function until(cond, label = 'condition') {
  for (let i = 0; i < 200; i += 1) {
    if (cond()) return;
    await sleep(5);
  }
  throw new Error(`timed out waiting for ${label}`);
}
const labels = () => qa('#tree .node .label').map((l) => l.textContent);
const node = (path) => q(`#tree [data-path="${path}"]`);
async function submitDialog(values = {}) {
  await until(() => q('.dialog form'), 'dialog');
  for (const [name, v] of Object.entries(values)) {
    const input = q(`.dialog [name="${name}"]`);
    if (input.type === 'checkbox') input.checked = v;
    else input.value = v;
  }
  q('.dialog form').dispatchEvent(new Event('submit', { cancelable: true }));
}
async function menuAction(path, label) {
  const row = node(path).parentElement;
  row.querySelector('.row-menu').click();
  await until(() => q('.ctx-menu'), 'context menu');
  [...qa('.ctx-menu .ctx-item')].find((b) => b.textContent === label).click();
}

beforeAll(async () => {
  document.documentElement.innerHTML = html.replace(/<script[\s\S]*?<\/script>/g, '');
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (media) => ({ matches: window.__phone === true, media, addEventListener() {}, removeEventListener() {} }),
  });
  globalThis.fetch = fakeFetch;
  window.fetch = fakeFetch;
  localStorage.setItem('nr.editorPref', 'textarea'); // jsdom has no vim.wasm
  await import('../../app.js');
  await until(() => qa('#tree .node').length > 0, 'initial tree');
});

// --- scenario ----------------------------------------------------------

// setup.js clears localStorage before every test; jsdom has no vim.wasm.
beforeEach(() => localStorage.setItem('nr.editorPref', 'textarea'));

describe('tree', () => {
  test('renders folders first with recursive note counts and a status line', () => {
    expect(labels()).toEqual(['empty', 'work', 'deep', 'x', 'plan', 'welcome']);
    expect(qa('#tree .node.dir .count').map((c) => c.textContent)).toEqual(['[0]', '[2]', '[1]']);
    expect($('tree-status').textContent).toBe('3 notes · 3 folders');
  });

  test('clicking a folder collapses it, persists, and updates nothing else', () => {
    node('work').click();
    expect(labels()).toEqual(['empty', 'work', 'welcome']);
    expect(JSON.parse(localStorage.getItem('nr.treeCollapsed')).nb).toEqual(['work']);
    expect($('tree-status').textContent).toBe('3 notes · 3 folders');
    node('work').click();
    expect(labels()).toContain('plan');
  });

  test('collapse all / expand all', () => {
    $('tree-collapse').click();
    expect(labels()).toEqual(['empty', 'work', 'welcome']);
    $('tree-expand').click();
    expect(labels()).toHaveLength(6);
  });

  test('opening a note via search-like navigation reveals collapsed ancestors', async () => {
    $('tree-collapse').click();
    node('welcome.md').click();
    await until(() => $('note').textContent.includes('welcome.md'), 'note view');
    $('tree-expand').click();
  });
});

describe('status bar', () => {
  test('reader mode shows source stats, size, and the Read mode', async () => {
    node('welcome.md').click();
    await until(() => $('sb-words').textContent !== '—', 'reader stats');
    expect($('sb-mode').textContent).toBe('Read');
    // Opening welcome.md (in the tree tests above) gave it a "# welcome"
    // heading: 2 more whitespace-delimited words and 1 more paragraph on
    // top of the fixture's 7 and 2. Frontmatter stays excluded.
    expect(notes.get('welcome.md')).toMatch(/\n---\n# welcome\n\nHello brave new world\n\nSecond paragraph here\.$/);
    expect($('sb-words').textContent).toBe('9');
    expect($('sb-paras').textContent).toBe('3');
    expect($('sb-size').textContent).toMatch(/B$/);
    expect($('sb-pos').textContent).toBe('—');
  });

  test('plain editor: live words, selection, row:col, mode', async () => {
    $('editbtn').click();
    await until(() => !$('editor').hidden, 'editor');
    expect($('sb-mode').textContent).toBe('Plain');
    expect($('editormode').textContent).toBe('plain text');
    const ta = $('editbody');
    ta.value = 'one two\nthree four five';
    ta.setSelectionRange(8, 16); // "three fo"
    ta.dispatchEvent(new Event('input'));
    expect($('sb-words').textContent).toBe('5');
    expect($('sb-selected').textContent).toBe('2');
    expect($('sb-pos').textContent).toBe('2:9');
    ta.setSelectionRange(0, 0);
    ta.dispatchEvent(new Event('keyup'));
    expect($('sb-pos').textContent).toBe('1:1');
    expect($('sb-selected').textContent).toBe('0');
    expect($('sb-size').textContent).toBe('23 B');
  });

  test('closing the editor returns to Read mode', async () => {
    $('closebtn').click();
    await until(() => $('editor').hidden, 'editor closed');
    await until(() => $('sb-mode').textContent === 'Read', 'read mode');
  });
});

describe('plain-text Tab', () => {
  const tab = (shift = false) => {
    const e = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: shift, bubbles: true, cancelable: true });
    $('editbody').dispatchEvent(e);
    return e;
  };

  test('Tab inserts four spaces by default, Shift+Tab removes them', async () => {
    node('welcome.md').click();
    await until(() => !$('note').hidden, 'note open');
    $('editbtn').click();
    await until(() => !$('editor').hidden, 'editor');
    const ta = $('editbody');
    ta.value = 'one';
    ta.setSelectionRange(0, 0);
    expect(tab().defaultPrevented).toBe(true);
    expect(ta.value).toBe('    one');
    expect(ta.selectionStart).toBe(4);
    tab(true);
    expect(ta.value).toBe('one');
    $('closebtn').click();
    await until(() => $('editor').hidden, 'editor closed');
  });

  test('the focus preference leaves Tab to the browser', async () => {
    localStorage.setItem('nr.tabKey', 'focus');
    node('welcome.md').click();
    await until(() => !$('note').hidden, 'note open');
    $('editbtn').click();
    await until(() => !$('editor').hidden, 'editor');
    const ta = $('editbody');
    ta.value = 'one';
    ta.setSelectionRange(0, 0);
    expect(tab().defaultPrevented).toBe(false);
    expect(ta.value).toBe('one');
    $('closebtn').click();
    await until(() => $('editor').hidden, 'editor closed');
  });
});

describe('CRUD', () => {
  test('new note: validated dialog, create-only PUT, opens in the editor', async () => {
    $('new-note-named').click();
    await submitDialog({ name: '../escape' });
    expect(q('.dialog-error').hidden).toBe(false);
    await submitDialog({ name: 'journal/day one' });
    await until(() => notes.has('journal/day one.md'), 'note created');
    expect(requests).toContain('PUT /n/nb/note?path=journal%2Fday%20one.md');
    // created/updated are local date-times (frontmatter.js localDateTime).
    const stamp = String.raw`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}`;
    const fm = new RegExp(String.raw`^---\nid: [0-9A-HJKMNP-TV-Z]{28}\ntitle: day one\ncreated: ${stamp}\nupdated: ${stamp}\n---\n\n# day one\n\n$`);
    await until(() => fm.test(notes.get('journal/day one.md')), 'frontmatter auto-added');
    await until(() => labels().includes('day one'), 'tree refresh');
    await until(() => !$('editor').hidden, 'editor opened');
    expect($('editbody').value).toMatch(fm);
    $('closebtn').click();
    await until(() => $('editor').hidden);
  });

  test('creating an existing note reports a conflict and changes nothing', async () => {
    // Context folder is the open note's folder ("journal").
    const before = new Map(notes);
    $('new-note-named').click();
    await submitDialog({ name: 'day one' });
    await until(() => !$('toast').hidden, 'toast');
    expect($('toast').className).toContain('error');
    expect($('toast').textContent).toMatch(/already exists/);
    expect(notes).toEqual(before);
    expect($('editor').hidden).toBe(true);
  });

  describe('scratchpad (#22, #187, #188)', () => {
    const type = (text) => { $('editbody').value = text; $('editbody').dispatchEvent(new Event('input')); };
    const press = (key, init = {}) => { document.activeElement?.blur?.(); document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })); };
    const openScratch = async () => {
      press('n');
      await until(() => !$('editor').hidden && $('editbody').value === '# ', 'scratchpad');
    };
    const cancelDialog = () => [...qa('.dialog button')].find((b) => b.textContent === 'Discard').click();
    const writes = () => requests.filter((r) => r.startsWith('PUT /n/nb/note'));

    afterEach(async () => {
      if (!$('editor').hidden) { type(''); $('closebtn').click(); await until(() => $('editor').hidden && !q('.dialog'), 'closed'); }
      await new Promise((r) => setTimeout(r, 50));
    });

    test('N opens a scratchpad without creating anything; empty is dropped silently', async () => {
      const before = writes().length;
      await openScratch();
      expect($('editbody').value).toBe('# ');
      expect(writes().length).toBe(before);
      $('closebtn').click();
      await until(() => $('editor').hidden, 'closed');
      expect(q('.dialog')).toBeNull();
      expect(writes().length).toBe(before);
    });

    test('leaving a non-empty scratchpad asks; Discard drops it without a write', async () => {
      const before = writes().length;
      await openScratch();
      type('# Idea\n\nwords');
      $('closebtn').click();
      await until(() => q('.dialog'), 'save or discard');
      expect(q('.dialog').textContent).toContain('Save this scratchpad?');
      cancelDialog();
      await until(() => $('editor').hidden, 'closed');
      expect(writes().length).toBe(before);
    });

    test('Save names the note after its H1 and creates it once, create-only', async () => {
      await openScratch();
      type('# Scratch idea\n\nbody words');
      $('savebtn')?.click();
      await until(() => q('.dialog [name="name"]'), 'name dialog');
      expect(q('.dialog [name="name"]').value).toBe('Scratch idea');
      await submitDialog({});
      await until(() => [...notes.keys()].some((k) => k.endsWith('Scratch idea.md')), 'note created');
      const path = [...notes.keys()].find((k) => k.endsWith('Scratch idea.md'));
      expect(notes.get(path)).toContain('# Scratch idea');
      await until(() => !$('editor').hidden && !/Scratchpad/.test($('lockstate').textContent), 'editor continues on the note');
    });

    test('without an H1 the dialog asks for a name that becomes the heading; cancel keeps the scratchpad', async () => {
      await openScratch();
      type('just words, no heading');
      $('savebtn')?.click();
      await until(() => q('.dialog [name="name"]'), 'name dialog');
      expect(q('.dialog [name="name"]').value).toBe('');
      [...qa('.dialog button')].find((b) => b.textContent === 'Cancel').click();
      await until(() => !q('.dialog'), 'dialog closed');
      expect($('editbody').value).toBe('just words, no heading');
      $('savebtn')?.click();
      await submitDialog({ name: 'named-from-dialog' });
      await until(() => [...notes.keys()].some((k) => k.endsWith('named-from-dialog.md')), 'note created');
      const path = [...notes.keys()].find((k) => k.endsWith('named-from-dialog.md'));
      expect(notes.get(path)).toContain('# named-from-dialog');
      expect(notes.get(path)).toContain('just words, no heading');
      await until(() => !$('editor').hidden && !/Scratchpad/.test($('lockstate').textContent), 'editor continues on the note');
    });

    test('an existing name is refused and the scratchpad stays open', async () => {
      await openScratch();
      type('# day one\n\nclash');
      $('savebtn')?.click();
      await until(() => q('.dialog [name="name"]'), 'name dialog');
      await submitDialog({ folder: 'journal' });
      await until(() => !$('toast').hidden && /already exists/.test($('toast').textContent), 'conflict toast');
      expect($('editbody').value).toBe('# day one\n\nclash');
    });

    test('the word-count setting offers to save once, and never when off (#189)', async () => {
      await openScratch();
      type('# Long\n\n' + 'word '.repeat(40));
      await new Promise((r) => setTimeout(r, 30));
      expect(q('.dialog')).toBeNull(); // default is Never
      $('closebtn').click();
      await until(() => q('.dialog'), 'leave prompt');
      cancelDialog();
      await until(() => $('editor').hidden, 'closed');

      localStorage.setItem('nr.scratchMinWords', '25');
      await openScratch();
      type('# Short\n\nfew words');
      await new Promise((r) => setTimeout(r, 30));
      expect(q('.dialog')).toBeNull();
      type('# Long\n\n' + 'word '.repeat(40));
      await until(() => q('.dialog [name="name"]'), 'automatic save dialog');
      expect(q('.dialog [name="name"]').value).toBe('Long');
      [...qa('.dialog button')].find((b) => b.textContent === 'Cancel').click();
      await until(() => !q('.dialog'), 'dialog closed');
      type('# Long\n\n' + 'word '.repeat(60));
      await new Promise((r) => setTimeout(r, 30));
      expect(q('.dialog')).toBeNull(); // once per scratchpad
      expect($('editbody').value).toContain('word word');
      localStorage.removeItem('nr.scratchMinWords');
    });

    test('Shift+N still opens the name-first dialog', async () => {
      press('N', { shiftKey: true });
      await until(() => q('.dialog [name="name"]'), 'named dialog');
      expect($('editor').hidden).toBe(true);
      [...qa('.dialog button')].find((b) => b.textContent === 'Cancel').click();
    });
  });

  test('new folder inside the selected folder', async () => {
    node('work').click(); // collapse + select
    node('work').click(); // expand again, still selected
    $('new-folder').click();
    await submitDialog({ name: 'ideas' });
    await until(() => folders.has('work/ideas'), 'folder created');
    await until(() => labels().includes('ideas'), 'tree refresh');
    expect($('tree-status').textContent).toMatch(/folders$/);
  });

  test('the New folder dialog offers a destination picker, not just the context-menu default (#113)', async () => {
    $('new-folder').click();
    await until(() => q('.dialog [name="folder"]'), 'destination select');
    expect(q('.dialog [name="folder"]').tagName).toBe('SELECT');
    await submitDialog({ name: 'notes', folder: 'work/ideas' });
    await until(() => folders.has('work/ideas/notes'), 'folder created at the picked destination');
  });

  test('rename a note via the row menu', async () => {
    await menuAction('work/plan.md', 'Rename…');
    await submitDialog({ name: 'plan2' });
    await until(() => notes.has('work/plan2.md'), 'note renamed');
    await until(() => labels().includes('plan2'), 'tree shows renamed note');
    expect(notes.has('work/plan.md')).toBe(false);
  });

  test('move a note into another folder via the row menu', async () => {
    await menuAction('work/plan2.md', 'Move…');
    await submitDialog({ dest: 'work/ideas' });
    await until(() => notes.has('work/ideas/plan2.md'), 'note moved');
    await until(() => labels().includes('plan2'), 'tree shows moved note');
    expect(notes.has('work/plan2.md')).toBe(false);
  });

  test('folder icon & color are user-assigned, stored server-side and rendered', async () => {
    await menuAction('empty', 'Icon & color…');
    await until(() => q('.icon-choice[data-icon="🌱"]'), 'icon picker');
    q('.icon-choice[data-icon="🌱"]').click();
    await submitDialog({ useColor: true, color: '#00ff00' });
    await until(() => node('empty').querySelector('.icon').textContent === '🌱', 'icon');
    expect(node('empty').querySelector('.label').style.color).toBe('rgb(0, 255, 0)');
    expect(folderPrefs.get('empty')).toEqual({ emoji: '🌱', color: '#00ff00' });
    expect(localStorage.getItem('nr.folderDeco')).toBeNull();

    // Reset clears both.
    await menuAction('empty', 'Icon & color…');
    await until(() => q('.dialog'), 'dialog');
    q('.dialog button[data-action=reset]').click();
    await until(() => node('empty').querySelector('.icon').textContent === '📂', 'icon reset');
  });

  test('renaming a folder carries its decoration with it', async () => {
    await menuAction('empty', 'Icon & color…');
    await until(() => q('.icon-choice[data-icon="⭐"]'), 'icon picker');
    q('.icon-choice[data-icon="⭐"]').click();
    await submitDialog({ useColor: false });
    await until(() => node('empty').querySelector('.icon').textContent === '⭐');
    await menuAction('empty', 'Rename…');
    await submitDialog({ name: 'starred' });
    await until(() => node('starred'), 'renamed folder');
    expect(node('starred').querySelector('.icon').textContent).toBe('⭐');
  });

  test('delete note → sidebar Trash section → restore', async () => {
    await menuAction('welcome.md', 'Delete note…');
    await submitDialog();
    await until(() => !node('welcome.md'), 'note removed from tree');
    expect(requests).toContain('DELETE /n/nb/note?path=welcome.md');

    await until(() => qa('#trash-sidebar-list .trash-item').length === 1, 'trash entry');
    expect(q('#trash-sidebar-list .trash-path').textContent).toBe('welcome.md');
    // Each row offers Restore and a permanent Delete.
    expect(qa('#trash-sidebar-list .trash-item button').map((b) => b.getAttribute('aria-label')))
      .toEqual(['Restore welcome.md', 'Delete welcome.md permanently']);
    q('#trash-sidebar-list .trash-item button').click();
    await until(() => node('welcome.md'), 'note restored in tree');
    await until(() => q('#trash-sidebar-list .muted'), 'empty trash message');
  });

  test('delete a folder moves its notes to the trash after confirmation', async () => {
    await menuAction('work', 'Delete folder…');
    await until(() => q('.dialog-message'), 'confirm');
    expect(q('.dialog-message').textContent).toMatch(/Move 2 notes/);
    await submitDialog();
    await until(() => !node('work'), 'folder gone');
    expect(trash.map((t) => t.origPath).sort()).toEqual(['work/deep/x.md', 'work/ideas/plan2.md']);
  });

  test('cancelling a destructive dialog changes nothing', async () => {
    const before = notes.size;
    await menuAction('welcome.md', 'Delete note…');
    await until(() => q('.dialog'));
    q('.dialog .modal-backdrop').click();
    await sleep(10);
    expect(notes.size).toBe(before);
  });
});

describe('theme', () => {
  test('header button cycles auto → light → dark → auto and persists', () => {
    const root = document.documentElement;
    expect($('themebtn').getAttribute('aria-label')).toBe('Theme: auto');
    $('themebtn').click();
    expect(root.dataset.theme).toBe('light');
    $('themebtn').click();
    expect(root.dataset.theme).toBe('dark');
    expect(localStorage.getItem('nr.theme')).toBe('dark');
    expect($('themebtn').getAttribute('aria-label')).toBe('Theme: dark');
    $('themebtn').click();
    expect(root.dataset.theme).toBeUndefined();
    expect(localStorage.getItem('nr.theme')).toBe('auto');
  });

  test('settings radio selects a theme', () => {
    const dark = q('input[name="theme"][value="dark"]');
    dark.checked = true;
    dark.dispatchEvent(new Event('change'));
    expect(document.documentElement.dataset.theme).toBe('dark');
    q('input[name="theme"][value="auto"]').checked = true;
    q('input[name="theme"][value="auto"]').dispatchEvent(new Event('change'));
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });
});

describe('top bar layout (#82, #166, #172)', () => {
  const FIXED = ['treebtn', 'settingsbtn'];
  const domOrder = () => ['themebtn', 'helpbtn']
    .map((id) => [id, [...document.querySelector('header.topbar').children].indexOf($(id))])
    .sort((a, b) => a[1] - b[1]).map(([id]) => id);

  afterEach(() => {
    localStorage.removeItem('nr.topbarLayout');
    window.dispatchEvent(new Event('nr:topbar-layout'));
  });

  test('with no saved layout the top bar is unchanged', () => {
    expect(domOrder()).toEqual(['themebtn', 'helpbtn']);
    expect(document.querySelector('header.topbar .topbar-hidden')).toBeNull();
  });

  test('a saved layout reorders and hides configurable items live, and shortcuts still work', () => {
    localStorage.setItem('nr.topbarLayout', JSON.stringify({ order: ['help', 'theme'], hidden: ['help'] }));
    window.dispatchEvent(new Event('nr:topbar-layout'));
    expect(domOrder()).toEqual(['helpbtn', 'themebtn']);
    expect($('helpbtn').classList.contains('topbar-hidden')).toBe(true);
    // Hidden items keep their handlers: theme still cycles when clicked.
    $('themebtn').click();
    expect(localStorage.getItem('nr.theme')).toBeTruthy();
  });

  test('fixed items cannot be hidden, whatever a stored layout says', () => {
    localStorage.setItem('nr.topbarLayout', JSON.stringify({
      order: ['settings', 'sidebar-toggle'], hidden: ['settings', 'sidebar-toggle', 'search'],
    }));
    window.dispatchEvent(new Event('nr:topbar-layout'));
    for (const id of [...FIXED, 'q', 'splitbtn', 'readpanebtn', 'notebooks']) {
      expect($(id).classList.contains('topbar-hidden')).toBe(false);
    }
  });

  test('Settings > Top bar lists only the configurable items, flat, and edits the live top bar', () => {
    $('settingsbtn').click();
    const row = (id) => q(`#topbar-settings .topbar-row[data-id="${id}"]`);
    expect(qa('#topbar-settings .topbar-row').map((r) => r.dataset.id)).toEqual(['theme', 'help']);
    expect(q('#topbar-settings h4, #topbar-settings .topbar-group')).toBeNull();

    const cb = row('help').querySelector('input[type=checkbox]');
    cb.checked = false;
    cb.dispatchEvent(new Event('change'));
    expect($('helpbtn').classList.contains('topbar-hidden')).toBe(true);
    expect(JSON.parse(localStorage.getItem('nr.topbarLayout')).hidden).toEqual(['help']);

    row('help').querySelector('.topbar-up').click();
    expect(domOrder()).toEqual(['helpbtn', 'themebtn']);

    q('#topbar-settings .topbar-reset').click();
    expect(localStorage.getItem('nr.topbarLayout')).toBeNull();
    expect(domOrder()).toEqual(['themebtn', 'helpbtn']);
    expect($('helpbtn').classList.contains('topbar-hidden')).toBe(false);
    $('settings-close').click();
  });

  test('a corrupt saved layout falls back to the default', () => {
    localStorage.setItem('nr.topbarLayout', 'not json');
    window.dispatchEvent(new Event('nr:topbar-layout'));
    expect(domOrder()).toEqual(['themebtn', 'helpbtn']);
  });
});

describe('tree placement', () => {
  test('defaults to left; settings can move it right or hide it', () => {
    expect(document.body.dataset.tree).toBe('left');
    for (const v of ['right', 'hidden', 'left']) {
      const r = q(`input[name="tree-placement"][value="${v}"]`);
      r.checked = true;
      r.dispatchEvent(new Event('change'));
      expect(document.body.dataset.tree).toBe(v);
      expect(localStorage.getItem('nr.treePlacement')).toBe(v);
    }
  });

  test('☰ hides and restores the tree on desktop', () => {
    $('treebtn').click();
    expect(document.body.dataset.tree).toBe('hidden');
    expect($('treebtn').getAttribute('aria-expanded')).toBe('false');
    $('treebtn').click();
    expect(document.body.dataset.tree).toBe('left');
    expect($('treebtn').getAttribute('aria-expanded')).toBe('true');
  });

  test('settings modal reflects stored choices when opened', () => {
    localStorage.setItem('nr.treePlacement', 'right');
    localStorage.setItem('nr.theme', 'light');
    $('settingsbtn').click();
    expect(q('input[name="tree-placement"][value="right"]').checked).toBe(true);
    expect(q('input[name="theme"][value="light"]').checked).toBe(true);
    $('settings-close').click();
  });
});

describe('phone layout', () => {
  beforeAll(() => { window.__phone = true; });
  afterAll(() => { window.__phone = false; });

  test('☰ opens and closes the slide-in drawer instead of changing placement', () => {
    const placement = document.body.dataset.tree;
    const open = () => document.body.classList.contains('tree-open');
    const start = open();
    $('treebtn').click();
    expect(open()).toBe(!start);
    expect(document.body.dataset.tree).toBe(placement);
    expect($('treebtn').getAttribute('aria-expanded')).toBe(String(!start));
    $('treebtn').click();
    expect(open()).toBe(start);
  });

  test('the scrim closes the drawer', () => {
    $('treebtn').click();
    if (!document.body.classList.contains('tree-open')) $('treebtn').click();
    expect(document.body.classList.contains('tree-open')).toBe(true);
    $('tree-scrim').click();
    expect(document.body.classList.contains('tree-open')).toBe(false);
  });

  test('opening a note from the drawer closes it', async () => {
    document.body.classList.add('tree-open');
    node('welcome.md').click();
    await until(() => !document.body.classList.contains('tree-open'), 'drawer closed');
  });
});

describe('view transitions', () => {
  test('the Edit action shows only while reading, never while editing', async () => {
    node('welcome.md').click();
    await until(() => !$('note').hidden && !$('editbtn').hidden, 'reading');
    expect($('editor').hidden).toBe(true);

    $('editbtn').click();
    await until(() => !$('editor').hidden, 'editor');
    expect($('editbtn').hidden).toBe(true);
    expect($('notemenu').hidden).toBe(false); // note actions stay reachable

    $('closebtn').click();
    await until(() => !$('editbtn').hidden, 'edit action back');
    expect($('editor').hidden).toBe(true);
  });

  test('a note that auto-opens in the editor hides the Edit action', async () => {
    $('new-note-named').click();
    await submitDialog({ name: 'fresh-start' });
    await until(() => !$('editor').hidden, 'editor opened');
    expect($('editbtn').hidden).toBe(true);
    expect($('notemenu').hidden).toBe(false);
    $('closebtn').click();
    await until(() => !$('editbtn').hidden, 'edit action back');
  });
});

describe('attach', () => {
  const openEditor = async () => {
    if ($('editor').hidden) {
      $('editbtn').click();
      await until(() => !$('editor').hidden, 'editor');
    }
  };
  const openAttachMenu = async () => {
    $('attachbtn').click();
    await until(() => q('.ctx-menu'), 'attach menu');
    return qa('.ctx-menu .ctx-item');
  };
  const setField = (name, value) => {
    const el = q(`.dialog [name="${name}"]`);
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const submitOpenDialog = () => {
    q('.dialog form').dispatchEvent(new Event('submit', { cancelable: true }));
  };

  test('the menu only exists while editing and validates URL links', async () => {
    node('welcome.md').click();
    await until(() => $('note').textContent.includes('welcome.md'), 'welcome open');
    expect($('editor').hidden).toBe(true);
    await openEditor();

    const items = await openAttachMenu();
    expect(items.map((b) => b.textContent)).toEqual([
      'Upload file…', 'Attach existing resource…', 'Insert link (URL)…', 'Link to note…',
    ]);

    items[2].click();
    await until(() => q('.dialog form'), 'url dialog');
    setField('url', 'javascript:alert(1)');
    submitOpenDialog();
    await until(() => !q('.dialog .dialog-error').hidden, 'scheme rejected');
    expect(q('.dialog .dialog-error').textContent).toMatch(/http, https or mailto/);

    setField('url', 'https://example.com/a b');
    setField('text', 'Example');
    expect(q('.dialog .dialog-preview').textContent).toBe('[Example](https://example.com/a%20b)');
    submitOpenDialog();
    await until(() => !q('.dialog'), 'dialog closed');
    expect($('editbody').value).toContain('[Example](https://example.com/a%20b)');
    $('closebtn').click();
    await until(() => !$('editbtn').hidden, 'saved and closed');
  });

  test('the note picker filters, resolves and inserts a wikilink', async () => {
    await openEditor();
    const items = await openAttachMenu();
    items[3].click();
    await until(() => q('.attach-note-list'), 'note dialog');

    // The tree at this point holds welcome.md and fresh-start.md (the
    // CRUD tests renamed and trashed the work notes).
    const target = q('.dialog [name="target"]');
    target.value = 'fresh-start';
    target.dispatchEvent(new Event('input', { bubbles: true }));
    expect(qa('.attach-note-item').map((b) => b.textContent)).toEqual(['fresh-start.md']);
    expect(q('.dialog .dialog-preview').textContent).toBe('[[fresh-start.md]]');

    qa('.attach-note-item')[0].click(); // pick fills the field (and preview)
    expect(target.value).toBe('fresh-start.md');

    setField('target', 'plan'); // nothing matches any more
    expect(qa('.attach-note-item')).toHaveLength(0);
    submitOpenDialog();
    await until(() => !q('.dialog .dialog-error').hidden, 'unresolvable rejected');

    setField('target', 'welcome'); // unique bare name resolves anywhere
    expect(q('.dialog .dialog-preview').textContent).toBe('[[welcome.md]]');
    setField('label', 'Hello');
    expect(q('.dialog .dialog-preview').textContent).toBe('[[welcome.md|Hello]]');
    submitOpenDialog();
    await until(() => !q('.dialog'), 'dialog closed');
    expect($('editbody').value).toContain('[[welcome.md|Hello]]');
    $('closebtn').click();
    await until(() => !$('editbtn').hidden, 'saved and closed');
  });

  test('attach existing resource opens the resource manager and inserts via its Insert button', async () => {
    node('welcome.md').click();
    await until(() => $('note').textContent.includes('welcome.md'), 'welcome open');
    await openEditor();
    const items = await openAttachMenu();
    expect(items.map((b) => b.textContent)).toEqual([
      'Upload file…', 'Attach existing resource…', 'Insert link (URL)…', 'Link to note…',
    ]);
    items[1].click(); // opens the attachments manager modal
    await until(() => !$('attachments-modal').hidden, 'attachments modal open');
    await until(() => qa('#attachments-grid .attach-row').length === 2, 'rows loaded');

    // The search box filters by name.
    $('attachments-search').value = 'pic';
    $('attachments-search').dispatchEvent(new Event('input'));
    expect(qa('#attachments-grid .attach-row').length).toBe(1);
    expect(q('#attachments-grid .attach-name').textContent).toBe('pic.png');

    // Clear the filter.
    $('attachments-search').value = '';
    $('attachments-search').dispatchEvent(new Event('input'));
    await until(() => qa('#attachments-grid .attach-row').length === 2, 'all rows back');

    // "Insert into note" inserts the markdown embed and does not upload.
    const picRow = [...qa('#attachments-grid .attach-row')]
      .find((c) => c.querySelector('.attach-name').textContent === 'pic.png');
    picRow.querySelector('.attach-actions button').click(); // first action button is Insert into note
    await until(() => $('editbody').value.includes(`/n/nb/resources/${'b'.repeat(64)}`), 'link inserted');
    expect($('editbody').value).toContain(`![pic.png](/n/nb/resources/${'b'.repeat(64)})`);
    expect(requests.some((r) => r.startsWith('POST /n/nb/resources?'))).toBe(false);

    // Modal stays open; close it manually, then close the editor.
    $('attachments-close').click();
    await until(() => $('attachments-modal').hidden, 'modal closed');
    $('closebtn').click();
    await until(() => !$('editbtn').hidden, 'saved and closed');
  });

  test('uploading from the menu embeds a content-addressed link', async () => {
    await openEditor();
    const items = await openAttachMenu();
    items[0].click(); // "Upload file…" — opens the hidden file input
    await until(() => !q('.ctx-menu'), 'menu closed after select');

    const file = new File(['hello attachments'], 'note.txt', { type: 'text/plain' });
    const input = $('attach-file');
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change'));

    const link = `[note.txt](/n/nb/resources/${'a'.repeat(64)})`;
    await until(() => $('editbody').value.includes(link), 'upload embedded');
    expect(requests).toContain('POST /n/nb/resources?filename=note.txt');
    expect($('savestate').textContent).toMatch(/Uploaded note\.txt/);
    $('closebtn').click();
    await until(() => !$('editbtn').hidden, 'saved and closed');
  });

  test('server storage rows count committed bytes and show the version', async () => {
    $('settingsbtn').click();
    await until(() => q('#settings-modal .settings-nav'), 'settings open');
    q('#settings-modal .settings-nav button[data-target="set-server"]').click();
    await until(() => /Uploading now/.test($('server-info').textContent), 'stats rows');

    const dds = qa('#server-info dd');
    const rows = Object.fromEntries(qa('#server-info dt').map((dt, i) => [dt.textContent, dds[i].textContent]));
    expect(rows['File storage']).toBe('Server disk');
    expect(rows['Uploads stored']).toBe('12 KB'); // committed only — reserved is not double-counted
    expect(rows['Uploading now']).toBe('512 B');
    expect(rows['Upload limit']).toBe('none (unlimited)');
    expect(rows['Unfinished uploads']).toBe('1'); // journal.pending — Number(map) was always 0
    expect(q('#set-server').textContent).toContain('NOTEROOT_QUOTA_BYTES');

    q('#settings-modal .settings-nav button[data-target="set-about"]').click();
    await until(() => $('about-version').textContent === '1.2.3-test', 'version in About');
    expect($('app-version').hidden).toBe(false);
    expect($('app-version').textContent).toBe('1.2.3-test');
    $('settings-close').click();
  });
});

describe('trash retention', () => {
  test('settings report the notebook retention and the trash size', async () => {
    $('settingsbtn').click();
    await until(() => /2 notes/.test($('trash-count').textContent), 'trash count');
    expect($('trash-retention').value).toBe('0'); // the server never set one
    expect($('retention-info').textContent).toMatch(/until you delete them/);
    expect($('trash-empty').disabled).toBe(false);
    $('settings-close').click();
  });

  test('a trashed note can be deleted permanently from the sidebar section', async () => {
    // work/deep/x.md and work/ideas/plan2.md, flat (no folder grouping).
    await until(() => qa('#trash-sidebar-list .trash-item').length === 2, 'trash entries');
    expect(qa('#trash-sidebar-list .trash-path').map((p) => p.textContent).sort())
      .toEqual(['work/deep/x.md', 'work/ideas/plan2.md']);
    expect(q('#trash-sidebar-list .trash-days-left').textContent).toBe(''); // retention is "never"
    const row = q('#trash-sidebar-list .trash-item');
    row.querySelectorAll('button')[1].click(); // the permanent-delete icon
    await until(() => q('.dialog'), 'confirm');
    await submitDialog();
    await until(() => trash.length === 1, 'one entry left');
    await until(() => qa('#trash-sidebar-list .trash-item').length === 1, 'section refreshed');
  });

  test('choosing a retention persists it and sweeps what is already due', async () => {
    $('settingsbtn').click();
    await until(() => $('trash-retention').options.length > 1, 'menu ready');
    const sel = $('trash-retention');
    sel.value = '30';
    sel.dispatchEvent(new Event('change'));
    await until(() => retention === 30, 'retention saved');
    await until(() => trash.length === 0, 'stale entry swept');
    await until(() => /0 notes/.test($('trash-count').textContent), 'count refreshed');
    expect($('retention-info').textContent).toContain('30 days');
    $('settings-close').click();
  });
});

describe('trash sidebar section (#109)', () => {
  // Retention is 30 days from the previous describe block: these trash
  // two fresh notes to exercise the days-left prefix and the sort menu's
  // "Days until delete" option, which only appears while retention is on.
  test('two notes land in the sidebar section, sorted by title numeric-aware, with days left shown', async () => {
    for (const name of ['zz13', 'zz2']) {
      $('new-note-named').click();
      await submitDialog({ name });
      await until(() => notes.has(`${name}.md`), `${name} created`);
      $('closebtn').click();
      await until(() => $('editor').hidden, `${name} editor closed`);
    }
    await menuAction('zz13.md', 'Delete note…');
    await submitDialog();
    await menuAction('zz2.md', 'Delete note…');
    await submitDialog();

    await until(() => qa('#trash-sidebar-list .trash-item').length === 2, 'both trashed');
    // Plain lexicographic order would read "zz13" before "zz2"; numeric-aware does not.
    expect(qa('#trash-sidebar-list .trash-path').map((p) => p.textContent)).toEqual(['zz2.md', 'zz13.md']);
    expect(qa('#trash-sidebar-list .trash-days-left').every((el) => /^\(\d+\)$/.test(el.textContent))).toBe(true);
  });

  test('the sort direction button reverses the order', () => {
    $('trash-sort-dir').click();
    expect(qa('#trash-sidebar-list .trash-path').map((p) => p.textContent)).toEqual(['zz13.md', 'zz2.md']);
    $('trash-sort-dir').click(); // back to ascending for the next test
    expect(qa('#trash-sidebar-list .trash-path').map((p) => p.textContent)).toEqual(['zz2.md', 'zz13.md']);
  });

  test('the sort-by menu offers "Days until delete" while retention is enabled, and re-selecting Title keeps it closed', async () => {
    $('trash-sort-field').click();
    await until(() => q('.ctx-menu'), 'sort menu');
    expect(qa('.ctx-menu .ctx-item').map((b) => b.textContent)).toEqual(['✓ Title (A→Z)', 'Days until delete']);
    qa('.ctx-menu .ctx-item')[0].click(); // re-pick Title; also closes the menu
    expect(q('.ctx-menu')).toBeNull();
  });

  test('the Trash header folds the list away and remembers it', () => {
    $('trash-toggle').click();
    expect($('trash-sidebar-list').hidden).toBe(true);
    expect(localStorage.getItem('nr.trashCollapsed')).toBe('1');
    $('trash-toggle').click();
    expect($('trash-sidebar-list').hidden).toBe(false);
  });

  test('emptying the trash purges everything after confirmation', async () => {
    $('trash-empty-all').click();
    await until(() => q('.dialog'), 'confirm');
    expect(q('.dialog-message').textContent).toMatch(/2 notes/);
    await submitDialog();
    await until(() => qa('#trash-sidebar-list .trash-item').length === 0, 'trash emptied');
    expect(trash.length).toBe(0);
  });
});

describe('tags', () => {
  test('the sidebar lists tags; one click lists its notes, another opens one', async () => {
    await until(() => qa('#tags-list .tag-item').length === 2, 'tags listed');
    expect($('tags-section').hidden).toBe(false);
    expect(qa('#tags-list .tag-item')[1].textContent).toBe('#beta2');
    qa('#tags-list .tag-item')[1].click();
    await until(() => qa('.dialog .attach-note-item').length === 2, 'tag notes');
    qa('.dialog .attach-note-item')[1].click();
    await until(() => $('note').textContent.includes('fresh-start'), 'note opened from tag');
    expect(q('.dialog')).toBeNull();
  });

  test('the note panel lists the note contents, tags and links; a chip lists the notes with that tag', async () => {
    node('welcome.md').click();
    await until(() => qa('#readpane .note-tags .tag-chip').length === 2, 'chips');
    // The reading column carries only the note itself.
    expect(q('#note .note-tags')).toBeNull();
    expect(q('#note .links-panel')).toBeNull();
    // Contents, from the rendered headings.
    expect(q('#rp-toc').hidden).toBe(false);
    expect(qa('#rp-toc a').map((a) => a.textContent)).toEqual(['Alpha heading', 'Beta heading']);
    // Tags and links live in the panel too.
    expect(q('#rp-tags').hidden).toBe(false);
    expect(qa('#rp-tags .tag-chip').map((c) => c.textContent)).toEqual(['#alpha', '#beta']);
    expect(q('#rp-out').hidden).toBe(false);
    expect(q('#rp-out .rp-list').textContent).toContain('the plan');
    expect(q('#rp-back').hidden).toBe(false);
    expect(q('#rp-back .rp-list').textContent).toContain('Fresh start');
    // The panel can be hidden and shown from the top bar.
    $('readpanebtn').click();
    expect($('readpane').hidden).toBe(true);
    $('readpanebtn').click();
    expect($('readpane').hidden).toBe(false);
    qa('#readpane .tag-chip')[1].click();
    await until(() => qa('.dialog .attach-note-item').length === 2, 'tag notes');
    q('.dialog .dialog-buttons button:last-child').click();
    node('fresh-start.md').click();
    await until(() => $('note').textContent.includes('fresh-start'), 'untagged note');
    expect(q('#note .note-tags')).toBeNull();
    expect(q('#rp-tags').hidden).toBe(true); // nothing to show for tags
  });

  test('the Copy button puts the note body on the clipboard, frontmatter left out', async () => {
    let copied = null;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (t) => { copied = t; } },
    });

    // Earlier tests overwrite welcome.md; give it frontmatter again so
    // the assertion below is about this note, not about leftover state.
    notes.set('welcome.md', '---\nid: abc\n---\nHello brave new world\n\nSecond paragraph here.');
    node('welcome.md').click();
    await until(() => !$('copybtn').hidden && !$('note').hidden, 'reading with copy button');
    $('copybtn').click();
    await until(() => copied !== null, 'copied to the clipboard');

    expect(copied.startsWith('---')).toBe(false);
    expect(copied).not.toContain('id: abc');
    expect(copied.trim()).toBe('Hello brave new world\n\nSecond paragraph here.');
    await until(() => !$('toast').hidden, 'toast shown');
    expect($('toast').textContent).toContain('Note copied');

    // The button belongs to read mode only.
    $('editbtn').click();
    await until(() => !$('editor').hidden, 'editor open');
    expect($('copybtn').hidden).toBe(true);
    $('closebtn').click();
    await until(() => !$('copybtn').hidden, 'back in read mode');

    // Hand the suite on with a note open, as the neighbouring tests
    // expect: an editor action taken before the next note finishes
    // opening would abort against the stale path.
    node('fresh-start.md').click();
    await until(() => $('note').textContent.includes('fresh-start'), 'next note open');
  });

  test('saving a note (autosave or manual) refreshes the tag list', async () => {
    await until(() => qa('#tags-list .tag-item').length === 2, 'tags listed');
    node('fresh-start.md').click();
    await until(() => !$('editbtn').hidden, 'reading');
    const before = requests.filter((r) => r === 'GET /n/nb/tags').length;
    $('editbtn').click();
    await until(() => !$('editor').hidden, 'editor open');
    $('editbody').value += '\ntags: [new]';
    $('editbody').dispatchEvent(new Event('input', { bubbles: true }));
    $('savebtn').click();
    await until(() => requests.filter((r) => r === 'GET /n/nb/tags').length > before, 'tags refetched');
    $('closebtn').click();
    await until(() => !$('editbtn').hidden, 'closed');
  });

  test('the Tags header folds the list away and remembers it', async () => {
    await until(() => qa('#tags-list .tag-item').length === 2, 'tags listed');
    $('tags-toggle').click();
    expect($('tags-list').hidden).toBe(true);
    expect(localStorage.getItem('nr.tagsCollapsed')).toBe('1');
    $('tags-toggle').click();
    expect($('tags-list').hidden).toBe(false);
  });
});

describe('homepage', () => {
  // localStorage is cleared before every test (setup.js), so the whole
  // homepage flow lives in one test.
  const esc = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

  test('a configured homepage opens after Esc from any note, until cleared', async () => {
    // Adopt the open note as homepage via Settings.
    node('welcome.md').click();
    await until(() => $('note').textContent.includes('welcome.md'), 'welcome open');
    $('settingsbtn').click();
    const nav = q('#settings-modal .settings-nav button[data-target="set-homepage"]');
    expect(nav).toBeTruthy();
    nav.click();
    await until(() => $('homepage-path').disabled === false, 'homepage section ready');
    expect($('homepage-path').value).toBe('_blank');
    $('homepage-use-current').click();
    expect($('homepage-path').value).toBe('welcome.md');
    $('settings-close').click();

    // Esc while ON the homepage is a no-op.
    esc();
    await sleep(30);
    expect($('note').textContent).toContain('welcome.md');

    // Esc from another note falls back to the homepage. (The work folder
    // was deleted by the trash tests; fresh-start.md is root-level.)
    node('fresh-start.md').click();
    await until(() => $('note').textContent.includes('fresh-start'), 'other note open');
    esc();
    await until(() => $('note').textContent.includes('welcome.md'), 'homepage reopened');
    expect(node('welcome.md').classList.contains('active')).toBe(true);

    // A loose path (no .md, other case) still finds the note.
    $('settingsbtn').click();
    nav.click();
    $('homepage-path').value = 'WELCOME';
    $('homepage-path').dispatchEvent(new Event('change'));
    $('settings-close').click();
    node('fresh-start.md').click();
    await until(() => $('note').textContent.includes('fresh-start'), 'other note for loose homepage');
    esc();
    await until(() => $('note').textContent.includes('welcome.md'), 'loose homepage reopened');

    // A stale homepage path falls back to the empty state.
    $('settingsbtn').click();
    nav.click();
    $('homepage-path').value = 'does/not/exist.md';
    $('homepage-path').dispatchEvent(new Event('change'));
    $('settings-close').click();
    node('fresh-start.md').click();
    await until(() => $('note').textContent.includes('fresh-start'), 'other note open again');
    esc();
    await until(() => $('note').textContent.includes('Nothing open'), 'empty fallback');

    // Clearing the homepage restores the plain empty state.
    $('settingsbtn').click();
    nav.click();
    $('homepage-clear').click();
    expect($('homepage-path').value).toBe('_blank');
    // Typing the sentinel (or nothing) is also a clear.
    $('homepage-path').value = 'welcome.md';
    $('homepage-path').dispatchEvent(new Event('change'));
    expect($('homepage-path').value).toBe('welcome.md');
    $('homepage-path').value = '_blank';
    $('homepage-path').dispatchEvent(new Event('change'));
    expect($('homepage-path').value).toBe('_blank');
    $('settings-close').click();
    node('welcome.md').click();
    await until(() => $('note').textContent.includes('welcome.md'), 'welcome again');
    esc();
    await until(() => $('note').textContent.includes('Nothing open'), 'plain empty state');
  });
});

describe('templates settings', () => {
  test('create, edit, make default and delete all go through in-app dialogs, never window.prompt', async () => {
    const realPrompt = window.prompt;
    let promptCalls = 0;
    window.prompt = () => { promptCalls += 1; return null; };
    $('settingsbtn').click();
    const nav = q('#settings-modal .settings-nav button[data-target="set-templates"]');
    expect(nav).toBeTruthy();
    nav.click();
    await until(() => $('templates-list').textContent.includes('No templates yet'), 'empty templates list');

    // Create: a dialog with a name field and a multi-line content field,
    // not a single-line window.prompt.
    $('create-template').click();
    await until(() => q('.dialog [name="content"]'), 'create dialog');
    expect(q('.dialog [name="content"]').tagName).toBe('TEXTAREA');
    await submitDialog({ name: 'meeting', content: '# {{title}}\n\nAttendees:\n' });
    await until(() => $('templates-list').textContent.includes('meeting'), 'template row');
    expect(JSON.parse(localStorage.getItem('nr.templates')).nb.meeting.content).toBe('# {{title}}\n\nAttendees:\n');

    // A duplicate name is rejected without creating a second one.
    $('create-template').click();
    await until(() => q('.dialog [name="content"]'), 'create dialog again');
    await submitDialog({ name: 'meeting', content: 'x' });
    await until(() => q('.dialog-error:not([hidden])'), 'duplicate name error');
    expect(q('.dialog-error').textContent).toMatch(/already exists/);
    q('.dialog .btn').click(); // Cancel (first button)

    // Edit: another dialog, pre-filled with the stored content. Each
    // action re-renders #templates-list from scratch, so the row is
    // re-queried fresh before every click rather than reused.
    const templateRow = () => [...qa('.template-row')].find((r) => r.textContent.includes('meeting'));
    templateRow().querySelector('[data-action="edit"]').click();
    await until(() => q('.dialog [name="content"]'), 'edit dialog');
    expect(q('.dialog [name="content"]').value).toBe('# {{title}}\n\nAttendees:\n');
    await submitDialog({ content: '# {{title}}\n\nAttendees:\n\nNotes:\n' });
    await until(
      () => JSON.parse(localStorage.getItem('nr.templates')).nb.meeting.content.includes('Notes:'),
      'edited content persisted',
    );

    // Make default.
    templateRow().querySelector('[data-action="set-default"]').click();
    await until(() => templateRow().querySelector('.badge.default'), 'default badge');
    expect(JSON.parse(localStorage.getItem('nr.templates')).nb.meeting.isDefault).toBe(true);

    // Delete, behind the existing confirm dialog.
    templateRow().querySelector('[data-action="delete"]').click();
    await submitDialog();
    await until(() => $('templates-list').textContent.includes('No templates yet'), 'list empty again');
    expect(JSON.parse(localStorage.getItem('nr.templates')).nb).toEqual({});

    expect(promptCalls).toBe(0);
    window.prompt = realPrompt;
    $('settings-close').click();
  });
});

describe('editor title/H1 rename sync', () => {
  test('editing the H1 syncs the frontmatter title and, once confirmed, renames the file', async () => {
    $('new-note-named').click();
    await submitDialog({ name: 'rename-sync-demo' });
    await until(() => notes.has('rename-sync-demo.md'), 'note created');
    await until(() => !$('editor').hidden, 'editor opened');
    await until(() => /title: rename-sync-demo/.test($('editbody').value), 'frontmatter settled');

    const ta = $('editbody');
    ta.value = ta.value.replace('# rename-sync-demo', '# Renamed Title');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    $('savebtn').click();

    await until(() => q('.dialog'), 'rename confirmation');
    expect(q('.dialog h2').textContent).toMatch(/Rename/);
    expect(q('.dialog-message').textContent).toContain('rename-sync-demo.md');
    expect(q('.dialog-message').textContent).toContain('Renamed Title.md');
    await submitDialog();

    await until(() => notes.has('Renamed Title.md'), 'file renamed');
    expect(notes.has('rename-sync-demo.md')).toBe(false);
    const saved = notes.get('Renamed Title.md');
    expect(saved).toMatch(/title: Renamed Title/);
    expect(saved).toMatch(/# Renamed Title/);
    await until(() => labels().includes('Renamed Title'), 'tree shows the new name');

    $('closebtn').click();
    await until(() => $('editor').hidden, 'editor closed');
  });

  test('editing only the frontmatter title syncs the H1; declining the rename keeps the filename', async () => {
    $('new-note-named').click();
    await submitDialog({ name: 'decline-rename-demo' });
    await until(() => notes.has('decline-rename-demo.md'), 'note created');
    await until(() => !$('editor').hidden, 'editor opened');
    await until(() => /title: decline-rename-demo/.test($('editbody').value), 'frontmatter settled');

    const ta = $('editbody');
    ta.value = ta.value.replace('title: decline-rename-demo', 'title: Different Title');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    $('savebtn').click();

    await until(() => q('.dialog'), 'rename confirmation');
    [...qa('.dialog .dialog-buttons .btn')].find((b) => b.textContent === 'Cancel').click();

    await until(() => /# Different Title/.test(notes.get('decline-rename-demo.md') || ''), 'H1 synced in place');
    expect(notes.has('decline-rename-demo.md')).toBe(true); // filename unchanged
    expect(notes.get('decline-rename-demo.md')).toMatch(/title: Different Title/);

    $('closebtn').click();
    await until(() => $('editor').hidden, 'editor closed');
  });

  test('autosave never offers a rename, even when the H1 changed', async () => {
    localStorage.setItem('nr.autosave', '1000'); // smallest valid choice; real timer, not mocked
    $('new-note-named').click();
    await submitDialog({ name: 'autosave-no-rename-demo' });
    await until(() => notes.has('autosave-no-rename-demo.md'), 'note created');
    await until(() => !$('editor').hidden, 'editor opened');
    await until(() => /title: autosave-no-rename-demo/.test($('editbody').value), 'frontmatter settled');

    const ta = $('editbody');
    ta.value = ta.value.replace('# autosave-no-rename-demo', '# Autosave Should Not Rename');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(1050); // past the autosave debounce above
    await until(
      () => /# Autosave Should Not Rename/.test(notes.get('autosave-no-rename-demo.md') || ''),
      'autosaved',
    );
    localStorage.removeItem('nr.autosave'); // back to the 2s fallback every other test runs under
    expect(q('.dialog')).toBeNull();
    expect(notes.has('autosave-no-rename-demo.md')).toBe(true); // never renamed

    $('closebtn').click();
    await until(() => $('editor').hidden, 'editor closed');
  });
});

describe('localization settings', () => {
  test('a timezone preference changes how dates are displayed, server default shown first', async () => {
    // A throwaway note, trashed so it lands on the fake server's fixed
    // deletedAt (1700000000) to compare formatted output against.
    $('new-note-named').click();
    await submitDialog({ name: 'tz-demo' });
    await until(() => notes.has('tz-demo.md'), 'note created');
    await until(() => !$('editor').hidden, 'editor opened');
    $('closebtn').click();
    await until(() => $('editor').hidden, 'editor closed');
    await until(() => node('tz-demo.md'), 'note visible in tree');
    await menuAction('tz-demo.md', 'Delete note…');
    await submitDialog();
    await until(() => !node('tz-demo.md'), 'note removed from tree');

    // The formatted date lives in the row's own title tooltip (the row
    // itself just shows the path; days-left-until-delete is the only
    // other thing shown inline, per #109).
    const trashRow = () => qa('#trash-sidebar-list .trash-item').find((item) => item.querySelector('.trash-path')?.textContent === 'tz-demo.md');
    const whenText = () => trashRow().querySelector('.trash-path').title.split(' — deleted ')[1];
    await until(() => trashRow(), 'trash entry');
    const utcText = whenText();
    expect(utcText).toBe(new Date(1700000000 * 1000).toLocaleString(undefined, { timeZone: 'UTC' })); // the fake server's reported default

    $('settingsbtn').click();
    const nav = q('#settings-modal .settings-nav button[data-target="set-localization"]');
    expect(nav).toBeTruthy();
    nav.click();
    const sel = $('timezone-select');
    await until(() => sel.options.length > 1, 'timezone options populated');
    expect(sel.options[0].value).toBe('');
    expect(sel.options[0].textContent).toBe('Server default (UTC)');
    expect([...sel.options].some((o) => o.value === 'America/New_York')).toBe(true);
    sel.value = 'America/New_York';
    sel.dispatchEvent(new Event('change', { bubbles: true })); // the data-setting handler is delegated on document
    expect(localStorage.getItem('nr.timezone')).toBe('America/New_York');
    $('settings-close').click();

    await until(() => trashRow(), 'trash entry still there');
    const nyText = whenText();
    expect(nyText).toBe(new Date(1700000000 * 1000).toLocaleString(undefined, { timeZone: 'America/New_York' }));
    expect(nyText).not.toBe(utcText);

    // Clean up: back to server default, and permanently remove the
    // throwaway trash entry so later trash-count assertions stay exact.
    localStorage.removeItem('nr.timezone');
    trashRow().querySelectorAll('button')[1].click(); // Delete (permanent)
    await submitDialog();
    await until(() => !trashRow(), 'trash entry gone');
  });

  test('language only offers English today and still sets <html lang>', async () => {
    $('settingsbtn').click();
    q('#settings-modal .settings-nav button[data-target="set-localization"]').click();
    const sel = q('#set-localization [data-setting="language"]');
    expect([...sel.options].map((o) => o.value)).toEqual(['en']);
    expect(sel.value).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    $('settings-close').click();
  });
});

describe('url frontmatter (#103)', () => {
  test('New note from URL has no Karakeep checkbox when it is not configured, and the body carries no reference line', async () => {
    $('new-more').click();
    await until(() => q('.ctx-menu'), 'new-note menu');
    const item = [...qa('.ctx-menu .ctx-item')].find((b) => b.textContent === 'New note from URL…');
    expect(item).toBeTruthy();
    item.click();
    await until(() => q('.dialog [name="url"]'), 'dialog');
    expect(q('.dialog [name="archive"]')).toBeNull(); // Karakeep isn't configured in this fixture

    await submitDialog({ url: 'https://example.com/no-karakeep', name: 'no-karakeep-demo' });
    await until(() => notes.has('no-karakeep-demo.md'), 'note created');
    const content = notes.get('no-karakeep-demo.md');
    expect(content).toMatch(/url: "https:\/\/example\.com\/no-karakeep"/);
    const body = content.slice(content.indexOf('\n---\n', 4) + 5);
    expect(body.trim()).toBe('# no-karakeep-demo'); // no reference line; the url: field is the only copy

    await until(() => !$('editor').hidden, 'editor opened');
    $('closebtn').click();
    await until(() => $('editor').hidden, 'editor closed');
  });

  test('an invalid URL is rejected without creating anything', async () => {
    const before = notes.size;
    $('new-more').click();
    await until(() => q('.ctx-menu'), 'new-note menu');
    [...qa('.ctx-menu .ctx-item')].find((b) => b.textContent === 'New note from URL…').click();
    await until(() => q('.dialog [name="url"]'), 'dialog');
    await submitDialog({ url: 'not a url', name: 'bad-url-demo' });
    expect(q('.dialog-error').hidden).toBe(false);
    [...qa('.dialog-buttons .btn')].find((b) => b.textContent === 'Cancel').click();
    expect(notes.size).toBe(before);
  });

  test('Set source URL… adds, changes and removes the url: field, and the note panel follows it', async () => {
    $('new-note-named').click();
    await submitDialog({ name: 'set-url-demo' });
    await until(() => notes.has('set-url-demo.md'), 'note created');
    await until(() => !$('editor').hidden, 'editor opened');
    $('closebtn').click();
    await until(() => $('editor').hidden, 'editor closed');

    await menuAction('set-url-demo.md', 'Set source URL…');
    await submitDialog({ url: 'https://example.com/one' });
    await until(() => /url: "https:\/\/example\.com\/one"/.test(notes.get('set-url-demo.md') || ''), 'url set');

    node('set-url-demo.md').click();
    await until(() => !q('#rp-source').hidden, 'source section shown');
    expect(q('#rp-source .rp-source-link').textContent).toBe('https://example.com/one');

    await menuAction('set-url-demo.md', 'Set source URL…');
    await until(() => q('.dialog [name="url"]'), 'edit dialog');
    expect(q('.dialog [name="url"]').value).toBe('https://example.com/one');
    await submitDialog({ url: 'https://example.com/two' });
    await until(() => /url: "https:\/\/example\.com\/two"/.test(notes.get('set-url-demo.md') || ''), 'url changed');
    await until(() => q('#rp-source .rp-source-link').textContent === 'https://example.com/two', 'panel followed the change');

    await menuAction('set-url-demo.md', 'Set source URL…');
    await submitDialog({ url: '' });
    await until(() => !/url:/.test(notes.get('set-url-demo.md') || ''), 'url removed');
    await until(() => q('#rp-source').hidden, 'source section hidden again');
  });
});

describe('frontmatter from an imported note (#110)', () => {
  // Import itself writes bytes verbatim (no normalization happens
  // there, same as every other write path) — the fix-up runs the
  // first time the note is opened, same mechanism that already adds a
  // missing id/title. A note is created normally (so the tree already
  // has the row) and its stored content is then swapped out directly,
  // standing in for "this is what actually landed on disk from an
  // import" — the test then opens it exactly like a user would.
  test('created_at/updated_at are migrated and reformatted instead of losing the original moment', async () => {
    $('new-note-named').click();
    await submitDialog({ name: 'imported-1' });
    await until(() => notes.has('imported-1.md'), 'note created');
    await until(() => !$('editor').hidden, 'editor opened');
    $('closebtn').click();
    // closebtn's handler closes the editor and then re-opens the note
    // in the read view as one continuous async chain; editor.hidden
    // flips true partway through it, so wait for the chain's own end
    // state (back on #note, no longer editing) before going further —
    // otherwise its still-in-flight tail can race the content swap
    // below and save over it.
    await until(() => $('editor').hidden && $('note').textContent.includes('imported-1'), 'back on the read view');

    notes.set('imported-1.md', [
      '---',
      'title: "test1"',
      'created_at: 02-04-2025 10:00 PM',
      'updated_at: 21-06-2025 11:08 AM',
      'tags: ',
      '  - tag1',
      '  - tag2',
      '---',
      '# test1',
    ].join('\n'));

    node('imported-1.md').click();
    await until(
      () => /created: 2025-04-02T22:00:00/.test(notes.get('imported-1.md') || ''),
      'created migrated and reformatted',
    );
    const saved = notes.get('imported-1.md');
    expect(saved).toMatch(/updated: 2025-06-21T11:08:00/);
    expect(saved).not.toContain('created_at');
    expect(saved).not.toContain('updated_at');
    expect(saved).toContain('tags: \n  - tag1\n  - tag2'); // untouched
    expect(saved).toMatch(/^id: /m);
  });

  test('an already-canonical key with a non-canonical format (trailing Z) is reformatted on open', async () => {
    $('new-note-named').click();
    await submitDialog({ name: 'imported-2' });
    await until(() => notes.has('imported-2.md'), 'note created');
    await until(() => !$('editor').hidden, 'editor opened');
    $('closebtn').click();
    await until(() => $('editor').hidden && $('note').textContent.includes('imported-2'), 'back on the read view');

    notes.set('imported-2.md', [
      '---',
      'created: 2024-04-23T12:22:40Z',
      'title: "test2"',
      'updated: 2024-04-23T12:23:01Z',
      '---',
      '# test2',
    ].join('\n'));

    node('imported-2.md').click();
    // Checking for the absence of "Z" anywhere in the file is too broad:
    // the minted id is Crockford base32, which legitimately includes "Z".
    await until(() => !/^(created|updated): .*Z$/m.test(notes.get('imported-2.md') || ''), 'Z-suffixed dates reformatted');
    const saved = notes.get('imported-2.md');
    const { localDateTime } = await import('../../lib/frontmatter.js');
    expect(saved).toContain(`created: ${localDateTime(new Date('2024-04-23T12:22:40Z'))}`);
    expect(saved).toContain(`updated: ${localDateTime(new Date('2024-04-23T12:23:01Z'))}`);
  });
});

describe('sidebar multi-select', () => {
  test('Ctrl-click picks notes and the bar deletes the picked ones', async () => {
    const click = (path, opts = {}) => node(path).dispatchEvent(new MouseEvent('click', { bubbles: true, ...opts }));
    const picks = () => [...qa('#tree .node.multi')].map((n) => n.dataset.path);
    expect($('multi-bar').hidden).toBe(true);

    // Pick two existing notes via ctrl-click.
    const [a, b] = [...qa('#tree .node:not(.dir)')].slice(0, 2).map((n) => n.dataset.path);
    click(a, { ctrlKey: true });
    expect($('multi-bar').hidden).toBe(false);
    expect($('multi-count').textContent).toBe('1');
    click(b, { ctrlKey: true });
    expect(picks()).toEqual([a, b]);
    click(b, { ctrlKey: true }); // toggles off
    expect(picks()).toEqual([a]);
    click(a, { ctrlKey: true });
    expect($('multi-bar').hidden).toBe(true);

    // Shift-click fills a range from the anchor.
    click(a, { ctrlKey: true });
    const order = [...qa('#tree .node:not(.dir)')].map((n) => n.dataset.path);
    click(order[order.length - 1], { shiftKey: true });
    expect(picks().length).toBeGreaterThan(1);
    $('multi-clear').click();
    expect($('multi-bar').hidden).toBe(true);

    // Bulk delete uses the regular delete API, one note at a time.
    const make = async (name) => {
      $('new-note-named').click();
      await submitDialog({ name });
      await until(() => !$('editor').hidden, 'new note editor');
      $('closebtn').click();
      await until(() => $('editor').hidden, 'editor closed');
    };
    await make('multi-one');
    await make('multi-two');
    const find = (name) => [...qa('#tree .node')].find((n) => n.dataset.path.endsWith(name))?.dataset.path;
    await until(() => find('multi-one.md') && find('multi-two.md'), 'new notes in tree');
    const one = find('multi-one.md');
    const two = find('multi-two.md');
    click(one, { ctrlKey: true });
    click(two, { ctrlKey: true });
    expect($('multi-count').textContent).toBe('2');
    $('multi-delete').click();
    await until(() => q('.dialog .btn[type="submit"]'), 'delete confirm');
    expect(q('.dialog').textContent).toContain('Delete 2 notes');
    q('.dialog .btn[type="submit"]').click();
    await until(() => !node(one) && !node(two), 'picked notes trashed');
    expect(requests).toContain(`DELETE /n/nb/note?path=${encodeURIComponent(one)}`);
    expect(requests).toContain(`DELETE /n/nb/note?path=${encodeURIComponent(two)}`);
    await until(() => $('multi-bar').hidden, 'bar cleared after delete');
  });

  test('Move… button moves selected notes via formDialog', async () => {
    const click = (path, opts = {}) => node(path).dispatchEvent(new MouseEvent('click', { bubbles: true, ...opts }));

    // Create two fresh notes to move
    const make = async (name) => {
      $('new-note-named').click();
      await submitDialog({ name });
      await until(() => !$('editor').hidden, 'new note editor');
      $('closebtn').click();
      await until(() => $('editor').hidden, 'editor closed');
    };
    await make('move-a');
    await make('move-b');
    const find = (name) => [...qa('#tree .node')].find((n) => n.dataset.path.endsWith(name))?.dataset.path;
    await until(() => find('move-a.md') && find('move-b.md'), 'new notes in tree');
    const pathA = find('move-a.md');
    const pathB = find('move-b.md');
    const before = requests.filter((r) => r.startsWith('PATCH /n/nb/note')).length;

    // Multi-select both
    click(pathA, { ctrlKey: true });
    click(pathB, { ctrlKey: true });
    expect($('multi-count').textContent).toBe('2');
    expect($('multi-bar').hidden).toBe(false);

    // Click Move… — dialog should appear
    $('multi-move').click();
    await until(() => q('.dialog'), 'move dialog');
    expect(q('.dialog').textContent).toContain('Move 2 notes');

    // Pick a destination folder from the select, then submit
    const sel = q('.dialog select[name="dest"]');
    expect(sel).toBeTruthy();
    // Use newFolder to create a new destination
    q('.dialog input[name="newFolder"]').value = 'archive';
    q('.dialog input[name="newFolder"]').dispatchEvent(new Event('input', { bubbles: true }));
    q('.dialog .btn[type="submit"]').click();

    await until(() => !q('.dialog'), 'dialog dismissed');
    await until(() => $('multi-bar').hidden, 'bar cleared after move');

    // Both notes should have been moved (PATCH requests issued)
    const patches = requests.filter((r) => r.startsWith('PATCH /n/nb/note'));
    expect(patches.length).toBe(before + 2);
    expect(node('archive/move-a.md')).toBeTruthy();
    expect(node('archive/move-b.md')).toBeTruthy();
  });

  test('row-menu Move… moves the whole multi-selection, not just the clicked note', async () => {
    const click = (path, opts = {}) => node(path).dispatchEvent(new MouseEvent('click', { bubbles: true, ...opts }));
    const before = requests.filter((r) => r.startsWith('PATCH /n/nb/note')).length;

    // Pick the two notes the previous test moved into archive/
    const pathA = 'archive/move-a.md';
    const pathB = 'archive/move-b.md';
    expect(node(pathA)).toBeTruthy();
    expect(node(pathB)).toBeTruthy();
    click(pathA, { ctrlKey: true });
    click(pathB, { ctrlKey: true });
    expect($('multi-count').textContent).toBe('2');

    // Right-click one of them: the menu must offer a bulk move
    await menuAction(pathB, 'Move 2 notes…');
    await until(() => q('.dialog'), 'move dialog');
    expect(q('.dialog').textContent).toContain('Move 2 notes');
    q('.dialog input[name="newFolder"]').value = 'round2';
    q('.dialog input[name="newFolder"]').dispatchEvent(new Event('input', { bubbles: true }));
    q('.dialog .btn[type="submit"]').click();

    await until(() => !q('.dialog'), 'dialog dismissed');
    await until(() => node('round2/move-a.md') && node('round2/move-b.md'), 'both notes in round2');
    expect(requests.filter((r) => r.startsWith('PATCH /n/nb/note')).length).toBe(before + 2);
    expect(node(pathA)).toBeFalsy();
    expect(node(pathB)).toBeFalsy();
    await until(() => $('multi-bar').hidden, 'bar cleared after menu move');
  });

  test('bulk move refuses same-name collisions instead of moving half', async () => {
    const click = (path, opts = {}) => node(path).dispatchEvent(new MouseEvent('click', { bubbles: true, ...opts }));

    // Create starred/move-a.md so it collides with the existing round2/move-a.md
    // when both are targeted at the notebook root. Clicking the folder pins
    // contextDir() for the new-note dialog.
    node('starred').click();
    $('new-note-named').click();
    await submitDialog({ name: 'move-a' });
    await until(() => !$('editor').hidden, 'new note editor');
    $('closebtn').click();
    await until(() => $('editor').hidden, 'editor closed');
    await until(() => node('starred/move-a.md') && node('round2/move-a.md'), 'both move-a notes in tree');

    click('starred/move-a.md', { ctrlKey: true });
    click('round2/move-a.md', { ctrlKey: true });
    expect($('multi-count').textContent).toBe('2');
    const before = requests.filter((r) => r.startsWith('PATCH /n/nb/note')).length;

    // Destination: notebook root (the select's default). Both would become
    // "move-a.md", so the plan must refuse rather than move just one.
    $('multi-move').click();
    await until(() => q('.dialog'), 'move dialog');
    q('.dialog .btn[type="submit"]').click();
    await until(() => !q('.dialog .dialog-error').hidden, 'validation error shown');
    expect(q('.dialog .dialog-error').textContent).toContain('both named');
    expect(q('.dialog')).toBeTruthy(); // dialog stays open
    expect(requests.filter((r) => r.startsWith('PATCH /n/nb/note')).length).toBe(before);

    // Cancel, drop one of the twins, and reopen: with a single distinct
    // target the move goes through and only that note moves.
    [...qa('.dialog .btn')].find((b) => b.textContent === 'Cancel').click();
    await until(() => !q('.dialog'), 'dialog cancelled');
    click('starred/move-a.md', { ctrlKey: true }); // toggle off
    expect($('multi-count').textContent).toBe('1');
    $('multi-move').click();
    await until(() => q('.dialog'), 'move dialog reopened');
    q('.dialog .btn[type="submit"]').click();
    await until(() => !q('.dialog'), 'dialog dismissed');
    await until(() => !node('round2/move-a.md'), 'round2/move-a.md moved');
    expect(node('move-a.md')).toBeTruthy(); // now at the root
    expect(node('starred/move-a.md')).toBeTruthy(); // untouched
    expect(requests.filter((r) => r.startsWith('PATCH /n/nb/note')).length).toBe(before + 1);
    await until(() => $('multi-bar').hidden, 'bar cleared');
  });
});

describe('line-number gutter', () => {
  const gutterLines = (id) => [...qa(`#${id} .ln`)].map((s) => s.textContent);

  test('the plain editor gutter tracks the line count as you edit', async () => {
    $('new-note-named').click();
    await submitDialog({ name: 'gutter-note' });
    await until(() => !$('editor').hidden, 'editor opened');
    const ta = $('editbody');
    ta.value = 'one\ntwo\nthree';
    ta.dispatchEvent(new Event('input'));
    expect(gutterLines('editgutter')).toEqual(['1', '2', '3']);
    ta.value = 'one\ntwo';
    ta.dispatchEvent(new Event('input'));
    expect(gutterLines('editgutter')).toEqual(['1', '2']);
    ta.value = 'one\ntwo\nthree\nfour\nfive';
    ta.dispatchEvent(new Event('input'));
    expect(gutterLines('editgutter')).toEqual(['1', '2', '3', '4', '5']);
    $('closebtn').click();
    await until(() => $('editor').hidden, 'editor closed');
  });
});

describe('paste image upload', () => {
  const pasteImage = (target, name = 'shot.png', html = '') => {
    const file = new File(['\x89PNG'], name, { type: 'image/png' });
    const item = { type: 'image/png', getAsFile: () => file };
    const e = new Event('paste', { bubbles: true, cancelable: true });
    e.clipboardData = { items: [item], getData: (t) => (t === 'text/html' ? html : '') };
    target.dispatchEvent(e);
    return e;
  };

  test('pasting a clipboard image into the editor uploads and embeds it', async () => {
    $('new-note-named').click();
    await submitDialog({ name: 'paste-note' });
    await until(() => !$('editor').hidden, 'editor opened');
    pasteImage($('editbody'));
    const link = `![shot.png](/n/nb/resources/${'a'.repeat(64)})`;
    await until(() => $('editbody').value.includes(link), 'image embedded');
    expect(requests).toContain('POST /n/nb/resources?filename=shot.png');
    $('closebtn').click();
    await until(() => $('editor').hidden, 'editor closed');
  });

  // #111: pasting a web image gives a browser-generic "image.png" File
  // alongside HTML that still has the real <img src> — recover the
  // original filename from that instead of uploading it as "image.png".
  test('pasting a copied web image recovers its original filename from the paste HTML', async () => {
    $('new-note-named').click();
    await submitDialog({ name: 'paste-source-note' });
    await until(() => !$('editor').hidden, 'editor opened');
    pasteImage(
      $('editbody'),
      'image.png',
      '<img src="https://example.com/photos/sunset-vacation.jpg" alt="">',
    );
    const link = `![sunset-vacation.jpg](/n/nb/resources/${'a'.repeat(64)})`;
    await until(() => $('editbody').value.includes(link), 'image embedded under source filename');
    expect(requests).toContain('POST /n/nb/resources?filename=sunset-vacation.jpg');
    expect(requests).not.toContain('POST /n/nb/resources?filename=image.png');
    $('closebtn').click();
    await until(() => $('editor').hidden, 'editor closed');
  });

  test('pasting a genuinely named clipboard image is left untouched', async () => {
    $('new-note-named').click();
    await submitDialog({ name: 'paste-named-note' });
    await until(() => !$('editor').hidden, 'editor opened');
    pasteImage(
      $('editbody'),
      'vacation-photo.png',
      '<img src="https://example.com/photos/other.jpg">',
    );
    const link = `![vacation-photo.png](/n/nb/resources/${'a'.repeat(64)})`;
    await until(() => $('editbody').value.includes(link), 'image embedded under its own name');
    expect(requests).toContain('POST /n/nb/resources?filename=vacation-photo.png');
    $('closebtn').click();
    await until(() => $('editor').hidden, 'editor closed');
  });

  test('falls back to the generic name if the File cannot be reconstructed', async () => {
    $('new-note-named').click();
    await submitDialog({ name: 'paste-unreconstructible-note' });
    await until(() => !$('editor').hidden, 'editor opened');
    // Build the clipboard File with the real constructor first; only
    // the rename attempt inside app.js (triggered during dispatch)
    // should see the patched, throwing one.
    const file = new File(['\x89PNG'], 'image.png', { type: 'image/png' });
    const item = { type: 'image/png', getAsFile: () => file };
    const e = new Event('paste', { bubbles: true, cancelable: true });
    e.clipboardData = {
      items: [item],
      getData: (t) => (t === 'text/html' ? '<img src="https://example.com/photos/sunset-vacation.jpg">' : ''),
    };
    const OrigFile = window.File;
    window.File = class {
      constructor() { throw new Error('boom'); }
    };
    try {
      $('editbody').dispatchEvent(e);
      const link = `![image.png](/n/nb/resources/${'a'.repeat(64)})`;
      await until(() => $('editbody').value.includes(link), 'image embedded under the generic name');
      expect(requests).toContain('POST /n/nb/resources?filename=image.png');
    } finally {
      window.File = OrigFile;
    }
    $('closebtn').click();
    await until(() => $('editor').hidden, 'editor closed');
  });
});

describe('drop image upload (#111)', () => {
  const dropFile = (target, name, html = '') => {
    const file = new File(['\x89PNG'], name, { type: 'image/png' });
    const e = new Event('drop', { bubbles: true, cancelable: true });
    e.dataTransfer = { files: [file], getData: (t) => (t === 'text/html' ? html : '') };
    target.dispatchEvent(e);
    return e;
  };

  test('dropping a dragged web image recovers its original filename from the drop HTML', async () => {
    $('new-note-named').click();
    await submitDialog({ name: 'drop-source-note' });
    await until(() => !$('editor').hidden, 'editor opened');
    dropFile(
      $('editor'),
      'image.jpg',
      '<img src="https://example.com/gallery/mountain-view.jpg">',
    );
    const link = `![mountain-view.jpg](/n/nb/resources/${'a'.repeat(64)})`;
    await until(() => $('editbody').value.includes(link), 'image embedded under source filename');
    expect(requests).toContain('POST /n/nb/resources?filename=mountain-view.jpg');
    expect(requests).not.toContain('POST /n/nb/resources?filename=image.jpg');
    $('closebtn').click();
    await until(() => $('editor').hidden, 'editor closed');
  });

  test('dropping a real file (OS drag) keeps its own filename', async () => {
    $('new-note-named').click();
    await submitDialog({ name: 'drop-named-note' });
    await until(() => !$('editor').hidden, 'editor opened');
    dropFile($('editor'), 'report.png');
    const link = `![report.png](/n/nb/resources/${'a'.repeat(64)})`;
    await until(() => $('editbody').value.includes(link), 'image embedded under its own name');
    expect(requests).toContain('POST /n/nb/resources?filename=report.png');
    $('closebtn').click();
    await until(() => $('editor').hidden, 'editor closed');
  });
});

describe('import attachment resolution (#107)', () => {
  // jsdom's File has no .text()/.arrayBuffer() (see upload.test.js's
  // fileNamed helper for the same workaround): a plain object matching
  // the File contract that importMarkdown/uploadResource actually use.
  const textFile = (name, text, type = 'text/markdown') => ({
    name, type, size: text.length,
    text: async () => text,
    arrayBuffer: async () => new TextEncoder().encode(text).buffer,
  });
  const binaryFile = (name, type = 'image/png') => ({
    name, type, size: 4,
    text: async () => '',
    arrayBuffer: async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer,
  });
  const dropOnSidebar = (files) => {
    const e = new Event('drop', { bubbles: true, cancelable: true });
    e.dataTransfer = { files, getData: () => '' };
    $('sidebar').dispatchEvent(e);
  };

  test('auto-resolves a sibling file match and an external URL, then prompts for the rest', async () => {
    const noteText = [
      '# Imported',
      '![local](sidecar-107.png)',
      '![remote](https://example.com/photo-107.jpg)',
      '![missing](ghost-107.png)',
    ].join('\n');
    const noteFile = textFile('imported-107.md', noteText);
    const sidecarFile = binaryFile('sidecar-107.png');

    dropOnSidebar([noteFile, sidecarFile]);
    await submitDialog({ dest: '' }); // "Import note" destination dialog
    await until(() => q('.dialog form'), 'attachment resolution dialog');
    await submitDialog({ url: 'https://example.com/ghost-107-resolved.jpg' });

    await until(() => notes.has('imported-107.md'), 'note imported');
    const saved = notes.get('imported-107.md');
    expect(saved).toContain(`/n/nb/resources/${'a'.repeat(64)}`); // sibling file upload
    expect(saved).toContain(`/n/nb/resources/${'d'.repeat(64)}`); // url fetch(es)
    expect(saved).not.toContain('sidecar-107.png');
    expect(saved).not.toContain('example.com');
    expect(saved).not.toContain('ghost-107.png');
    expect(requests).toContain('POST /n/nb/resources?filename=sidecar-107.png');
    expect(requests.filter((r) => r === 'POST /n/nb/resources/fetch')).toHaveLength(2);
  });

  test('skipping the resolution dialog leaves the original reference untouched', async () => {
    const noteText = '![missing](ghost-skip-107.png)';
    const noteFile = textFile('imported-skip-107.md', noteText);

    dropOnSidebar([noteFile]);
    await submitDialog({ dest: '' });
    await until(() => q('.dialog form'), 'attachment resolution dialog');
    [...qa('.dialog-buttons .btn')].find((b) => b.textContent === 'Skip').click();

    await until(() => notes.has('imported-skip-107.md'), 'note imported');
    expect(notes.get('imported-skip-107.md')).toBe(noteText);
  });

  test('a note with no attachment references imports without any resolution dialog', async () => {
    const noteFile = textFile('imported-plain-107.md', '# Plain note, nothing to resolve');
    dropOnSidebar([noteFile]);
    await submitDialog({ dest: '' });
    await until(() => notes.has('imported-plain-107.md'), 'note imported');
    expect(notes.get('imported-plain-107.md')).toBe('# Plain note, nothing to resolve');
  });
});

describe('history window', () => {
  const diffText = () => $('history-diff').textContent;
  async function openHistory() {
    node('welcome.md').click();
    await until(() => !$('historybtn').hidden, 'history button in read mode');
    $('historybtn').click();
    await until(() => qa('#history-list .history-item').length === 3, 'commit list');
    await until(() => diffText().includes('showing h1'), 'newest diff shown');
  }

  test('clicking a row opens that commit, not the newest one', async () => {
    await openHistory();
    expect($('history-modal').hidden).toBe(false);
    expect($('history-position').textContent).toBe('1 of 3');
    expect(q('#history-list .history-item.active').dataset.index).toBe('0');

    qa('#history-list .history-item')[1].click();
    await until(() => diffText().includes('showing h2'), 'middle diff');
    expect($('history-position').textContent).toBe('2 of 3');
    expect(q('#history-list .history-item.active').dataset.index).toBe('1');

    qa('#history-list .history-item')[2].click();
    await until(() => diffText().includes('showing h3'), 'oldest diff');
    expect($('history-position').textContent).toBe('3 of 3');
    expect(qa('#history-list .history-item.active').map((li) => li.dataset.index)).toEqual(['2']);
    // the diff is rendered as coloured lines, not raw text
    expect(qa('#history-diff .diff-add').map((d) => d.textContent)).toContain('+showing h3');
    expect(qa('#history-diff .diff-del').map((d) => d.textContent)).toContain('-h3^');
    expect(qa('#history-diff .diff-hunk').length).toBe(1);

    // the ◀/▶ buttons walk on from where the click landed
    $('history-newer').click();
    await until(() => diffText().includes('showing h2'), 'newer diff');
    expect($('history-position').textContent).toBe('2 of 3');
    expect($('history-newer').disabled).toBe(false);
    expect($('history-older').disabled).toBe(false);

    $('history-close').click();
    expect($('history-modal').hidden).toBe(true);
  });

  test('a slow diff for an older click never overwrites a newer one', async () => {
    await openHistory();
    diffDelays = [80, 0]; // the first request is the slow one
    qa('#history-list .history-item')[0].click();
    await sleep(5);
    qa('#history-list .history-item')[1].click();
    await until(() => diffText().includes('showing h2'), 'newer selection rendered');
    await sleep(140); // the stale response lands now and must be dropped
    expect(diffText()).toContain('showing h2');
    expect(diffText()).not.toContain('showing h1');
    expect($('history-position').textContent).toBe('2 of 3');
    diffDelays = [];
    $('history-close').click();
  });
});

describe('keyboard focus: sidebar arrows and the Tab switch (#185, #10)', () => {
  const key = (el, k, init = {}) => {
    const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
    el.dispatchEvent(e);
    return e;
  };
  const tab = () => key(document.activeElement || document.body, 'Tab');
  const rowLabel = () => document.activeElement?.textContent.trim();

  beforeEach(async () => {
    $('help-modal').hidden = true; // an earlier test may have left the guide open
    node('welcome.md').click();
    await until(() => !$('note').hidden && $('note').textContent.includes('welcome.md'), 'note open');
    document.activeElement?.blur?.();
  });

  test('Tab from the note moves to the sidebar (the open note\'s row), and back again', () => {
    expect(tab().defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(node('welcome.md'));
    expect(node('welcome.md').tabIndex).toBe(0);
    expect(tab().defaultPrevented).toBe(true);
    expect(document.activeElement).toBe($('note'));
  });

  test('arrow keys, Home and End move between sidebar rows; Tab goes back to the note', () => {
    tab();
    key(document.activeElement, 'Home');
    const first = document.activeElement;
    expect(first.closest('#sidebar')).not.toBeNull();
    key(first, 'ArrowDown');
    expect(document.activeElement).not.toBe(first);
    key(document.activeElement, 'End');
    key(document.activeElement, 'ArrowUp');
    expect(document.activeElement.closest('#sidebar')).not.toBeNull();
    expect(tab().defaultPrevented).toBe(true);
    expect(document.activeElement).toBe($('note'));
  });

  test('Left and Right fold and unfold a folder through the real tree', async () => {
    tab();
    const dir = qa('#tree .node.dir')[0];
    const path = dir.dataset.path;
    const folder = () => q(`#tree .node.dir[data-path="${path}"]`);
    if (folder().getAttribute('aria-expanded') === 'false') {
      folder().click();
      await until(() => folder().getAttribute('aria-expanded') === 'true', 'folder open');
    }
    const before = qa('#tree .node').length;
    folder().focus();
    key(folder(), 'ArrowLeft'); // collapse
    await until(() => folder().getAttribute('aria-expanded') === 'false', 'folder collapsed');
    expect(qa('#tree .node').length).toBeLessThanOrEqual(before);
    key(folder(), 'ArrowRight'); // expand again
    await until(() => folder().getAttribute('aria-expanded') === 'true', 'folder expanded');
    expect(qa('#tree .node').length).toBe(before);
  });

  test('Tab is left alone while a dialog is open, while editing, and from the top bar', async () => {
    $('themebtn').focus();
    expect(tab().defaultPrevented).toBe(false);

    $('editbtn').click();
    await until(() => !$('editor').hidden, 'editor');
    $('editbody').focus();
    expect(key($('editbody'), 'Tab').defaultPrevented).toBe(true); // the editor's own indent, not the switch
    expect(document.activeElement).toBe($('editbody'));
    $('closebtn').click();
    await until(() => $('editor').hidden, 'editor closed');

    $('settingsbtn').click();
    document.activeElement?.blur?.();
    expect(tab().defaultPrevented).toBe(false);
    $('settings-close').click();
  });

  test('the switch can be rebound in Settings > Shortcuts storage', () => {
    localStorage.setItem('nr.keybindings', JSON.stringify({ 'switch-focus': null }));
    expect(tab().defaultPrevented).toBe(false);
    localStorage.removeItem('nr.keybindings');
  });
});

describe('Settings lists server-side (Lua) plugins (#176)', () => {
  test('loaded, broken and disabled plugins get the right badge and text', async () => {
    $('settingsbtn').click();
    await until(() => qa('#lua-plugins-list .plugin-row').length === 3, 'lua plugin rows');
    const rows = qa('#lua-plugins-list .plugin-row').map((r) => [
      r.querySelector('.plugin-name').textContent,
      r.querySelector('.plugin-badge').textContent,
      r.querySelector('.plugin-desc').textContent,
    ]);
    expect(rows).toEqual([
      ['word-count', 'loaded', 'Counts words'],
      ['bad-one', 'error', 'Error: manifest: version is required'],
      ['tagger', 'disabled', 'Tags notes'],
    ]);
    $('settings-close').click();
  });
});

describe('plugin buttons in the top bar layout (#82, #168)', () => {
  const rowFor = (id) => q(`#topbar-settings .topbar-row[data-id="${id}"]`);
  const pluginToggle = (name) => qa('#ui-plugins-list .plugin-row')
    .find((r) => r.textContent.toLowerCase().includes(name)).querySelector('input[type=checkbox]');
  const setPlugin = async (name, on, mount) => {
    const cb = pluginToggle(name);
    cb.checked = on;
    cb.dispatchEvent(new Event('change'));
    await until(() => Boolean($(mount)) === on, `${name} ${on ? 'mounted' : 'removed'}`);
  };

  afterAll(() => { window.__phone = false; });

  // One scenario: setup.js clears localStorage between tests, and both the
  // plugin's enabled flag and the layout live there.
  test('rows follow the enabled plugins; hidden stays hidden; phone folds them into one menu', async () => {
    $('settingsbtn').click();
    expect($('cal-toggle')).toBeNull();
    expect(rowFor('calendar')).toBeNull();

    await setPlugin('calendar', true, 'cal-toggle');
    await until(() => rowFor('calendar'), 'calendar row');
    expect(rowFor('pomodoro')).toBeNull();

    // Hiding in Settings hides the button but keeps the plugin running.
    const cb = () => rowFor('calendar').querySelector('input[type=checkbox]');
    cb().checked = false;
    cb().dispatchEvent(new Event('change'));
    expect($('cal-toggle').classList.contains('topbar-hidden')).toBe(true);

    // Phone width: one ⋮ icon; its menu lists the visible icons, not the hidden plugin.
    window.__phone = true;
    window.dispatchEvent(new Event('nr:topbar-layout'));
    $('morebtn').click();
    const labels = () => qa('.ctx-menu .ctx-item').map((b) => b.textContent);
    expect(labels()).toContain('⚙ Settings');
    expect(labels().some((l) => l.endsWith('Calendar'))).toBe(false);
    document.body.click();

    // Shown again => the plugin is in the menu; choosing it activates it.
    cb().checked = true;
    cb().dispatchEvent(new Event('change'));
    $('morebtn').click();
    expect(labels()).toContain('📅 Calendar');
    let clicks = 0;
    $('cal-toggle').addEventListener('click', () => { clicks += 1; });
    qa('.ctx-menu .ctx-item').find((b) => b.textContent.endsWith('Calendar')).click();
    expect(clicks).toBe(1);
    window.__phone = false;

    // Disabling the plugin removes its button and its row.
    await setPlugin('calendar', false, 'cal-toggle');
    await until(() => rowFor('calendar') === null, 'row removed');
    $('settings-close').click();
  });
});

describe('edit toolbar Table menu (#86, #170)', () => {
  const TBL = '| A | B |\n| --- | --- |\n| 1 | 2 |';
  const menuItems = () => qa('.ctx-menu .ctx-item');
  const pick = (label) => menuItems().find((b) => b.textContent === label).click();

  beforeEach(async () => {
    notes.set('welcome.md', `intro\n\n${TBL}\n\noutro`);
    node('welcome.md').click();
    await until(() => !$('note').hidden && !$('editbtn').hidden, 'note open');
    $('editbtn').click();
    await until(() => !$('editor').hidden, 'editor');
  });
  afterEach(async () => {
    document.body.click();
    $('closebtn').click();
    await until(() => $('editor').hidden, 'editor closed');
  });

  test('the Table button shows in the plain editor and opens the menu: seven tools plus the aid', () => {
    expect($('tablebtn').hidden).toBe(false);
    $('tablebtn').click();
    expect(menuItems().map((b) => b.textContent)).toEqual([
      'Add row above', 'Add row below', 'Add column before', 'Add column after',
      'Delete row', 'Delete column', 'Delete table', 'Edit table…',
    ]);
  });

  test('entries are disabled outside a table', () => {
    const ta = $('editbody');
    ta.setSelectionRange(0, 0);
    $('tablebtn').click();
    const tools = menuItems().filter((b) => b.textContent !== 'Edit table…');
    expect(tools).toHaveLength(7);
    expect(tools.every((b) => b.disabled)).toBe(true);
  });

  test('Add row below acts on the table under the cursor and marks the note dirty', () => {
    const ta = $('editbody');
    const at = ta.value.indexOf('| 1 |');
    ta.setSelectionRange(at, at);
    $('tablebtn').click();
    pick('Add row below');
    expect(ta.value).toBe('intro\n\n| A   | B   |\n| --- | --- |\n| 1   | 2   |\n|     |     |\n\noutro');
    expect($('savestate').textContent).toMatch(/Editing/);
  });

  test('deleting the header row is refused with a message and changes nothing', () => {
    const ta = $('editbody');
    const at = ta.value.indexOf('| A |');
    ta.setSelectionRange(at, at);
    $('tablebtn').click();
    expect(menuItems().find((b) => b.textContent === 'Delete row').disabled).toBe(true);
  });

  test('Delete table removes it', () => {
    const ta = $('editbody');
    const at = ta.value.indexOf('| 1 |');
    ta.setSelectionRange(at, at);
    $('tablebtn').click();
    pick('Delete table');
    expect(ta.value).toBe('intro\n\noutro');
  });

  test('Edit table… opens the grid for the table under the cursor and Apply writes it back', async () => {
    const ta = $('editbody');
    const at = ta.value.indexOf('| 1 |');
    ta.setSelectionRange(at, at);
    $('tablebtn').click();
    pick('Edit table…');
    await until(() => q('.dialog .table-grid'), 'grid dialog');
    q('.dialog input[aria-label="Row 1, column 2"]').value = 'two';
    q('.dialog form').dispatchEvent(new Event('submit', { cancelable: true }));
    await until(() => ta.value.includes('two'), 'applied');
    expect(ta.value).toBe('intro\n\n| A   | B   |\n| --- | --- |\n| 1   | two |\n\noutro');
  });

  test('Edit table… with Cancel changes nothing', async () => {
    const ta = $('editbody');
    const before = ta.value;
    $('tablebtn').click();
    pick('Edit table…');
    await until(() => q('.dialog .table-grid'), 'grid dialog');
    q('.dialog .dialog-buttons .btn:not(.primary)').click();
    expect(ta.value).toBe(before);
  });

  test('Edit table… in a note without tables says so', async () => {
    const ta = $('editbody');
    ta.value = 'no tables here';
    $('tablebtn').click();
    pick('Edit table…');
    await until(() => $('toast').textContent === 'No tables found in this note.', 'message');
    expect($('toast').className).toContain('error');
  });

  test('the button is hidden again once the editor closes', async () => {
    $('closebtn').click();
    await until(() => $('editor').hidden, 'editor closed');
    expect($('tablebtn').hidden).toBe(true);
    $('editbtn').click();
    await until(() => !$('editor').hidden, 'editor reopened');
  });
});

describe('edit toolbar Copy and Paste (#11)', () => {
  let written;
  let clip;
  function setClipboard(impl) {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: impl });
  }
  beforeEach(async () => {
    written = null;
    clip = 'pasted text';
    setClipboard({ writeText: async (t) => { written = t; }, readText: async () => clip });
    notes.set('welcome.md', 'Hello brave world');
    node('welcome.md').click();
    await until(() => !$('note').hidden && !$('editbtn').hidden, 'note open');
    $('editbtn').click();
    await until(() => !$('editor').hidden, 'editor');
  });
  afterEach(async () => {
    $('closebtn').click();
    await until(() => $('editor').hidden, 'editor closed');
  });

  test('both buttons live in the edit toolbar only', () => {
    expect($('edit-copybtn').closest('#editor .toolbar')).not.toBeNull();
    expect($('edit-pastebtn').closest('#editor .toolbar')).not.toBeNull();
    expect($('copybtn').closest('#editor')).toBeNull();
  });

  test('Copy sends the selection when there is one', async () => {
    const ta = $('editbody');
    ta.value = 'alpha beta gamma';
    ta.setSelectionRange(6, 10);
    $('edit-copybtn').click();
    await until(() => written !== null, 'copied');
    expect(written).toBe('beta');
    await until(() => $('toast').textContent === 'Selection copied.', 'selection toast');
  });

  test('Copy sends the whole note when nothing is selected', async () => {
    const ta = $('editbody');
    ta.value = 'alpha beta';
    ta.setSelectionRange(3, 3);
    $('edit-copybtn').click();
    await until(() => written !== null, 'copied');
    expect(written).toBe('alpha beta');
    await until(() => $('toast').textContent === 'Note copied.', 'note toast');
  });

  test('Paste inserts the clipboard text at the cursor', async () => {
    const ta = $('editbody');
    ta.value = 'ab';
    ta.setSelectionRange(1, 1);
    $('edit-pastebtn').click();
    await until(() => ta.value === 'apasted textb', 'pasted');
    await until(() => !$('edit-pastebtn').disabled, 'button re-enabled');
  });

  test('Paste inserts rich-looking text verbatim, with no conversion', async () => {
    clip = '<b>bold</b> **x**';
    const ta = $('editbody');
    ta.value = '';
    ta.setSelectionRange(0, 0);
    $('edit-pastebtn').click();
    await until(() => ta.value !== '', 'pasted');
    expect(ta.value).toBe('<b>bold</b> **x**');
  });

  // #286: the button reads typed clipboard items, like the paste event.
  const clipItem = (parts) => ({
    types: Object.keys(parts),
    // jsdom's Blob has no text(); real browsers do.
    getType: async (t) => Object.assign(new Blob([parts[t]], { type: t }), { text: async () => parts[t] }),
  });

  test('Paste converts rich text on the clipboard to Markdown', async () => {
    setClipboard({
      read: async () => [clipItem({ 'text/html': '<h2>Heading</h2><p><strong>bold</strong></p>', 'text/plain': 'Heading bold' })],
      readText: async () => 'Heading bold',
    });
    const ta = $('editbody');
    ta.value = '';
    ta.setSelectionRange(0, 0);
    $('edit-pastebtn').click();
    await until(() => ta.value !== '', 'pasted');
    expect(ta.value).toContain('## Heading');
    expect(ta.value).toContain('**bold**');
    expect(ta.value).not.toContain('<h2>');
  });

  test('Paste uploads a clipboard image and embeds it', async () => {
    setClipboard({
      read: async () => [clipItem({ 'image/png': '\x89PNG' })],
      readText: async () => '',
    });
    const ta = $('editbody');
    ta.value = '';
    ta.setSelectionRange(0, 0);
    $('edit-pastebtn').click();
    const link = `![image.png](/n/nb/resources/${'a'.repeat(64)})`;
    await until(() => ta.value.includes(link), 'image embedded');
    expect(requests.filter((r) => r.startsWith('POST /n/nb/resources?filename=image.png'))).not.toHaveLength(0);
    await until(() => !$('edit-pastebtn').disabled, 'button re-enabled');
  });

  test('Paste inserts plain text from a typed clipboard as it is', async () => {
    setClipboard({
      read: async () => [clipItem({ 'text/plain': 'just <b>text</b>' })],
      readText: async () => 'unused',
    });
    const ta = $('editbody');
    ta.value = '';
    ta.setSelectionRange(0, 0);
    $('edit-pastebtn').click();
    await until(() => ta.value !== '', 'pasted');
    expect(ta.value).toBe('just <b>text</b>');
  });

  test('Paste falls back to readText when typed reading is refused', async () => {
    setClipboard({
      read: async () => { throw new Error('refused'); },
      readText: async () => 'plain fallback',
    });
    const ta = $('editbody');
    ta.value = '';
    ta.setSelectionRange(0, 0);
    $('edit-pastebtn').click();
    await until(() => ta.value === 'plain fallback', 'fallback pasted');
  });

  test('a paste event with rich text and no image is converted to Markdown (#286)', async () => {
    const ta = $('editbody');
    ta.value = '';
    ta.setSelectionRange(0, 0);
    const e = new Event('paste', { bubbles: true, cancelable: true });
    const data = { 'text/html': '<h2>Event</h2><ul><li>one</li></ul>', 'text/plain': 'Event one' };
    e.clipboardData = { items: [], getData: (t) => data[t] || '' };
    ta.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true); // decided synchronously, or the browser pastes it too
    await until(() => ta.value.includes('## Event'), 'converted');
    expect(ta.value).toMatch(/-\s+one/);
  });

  test('an empty clipboard reports it and changes nothing', async () => {
    clip = '';
    const ta = $('editbody');
    ta.value = 'keep';
    $('edit-pastebtn').click();
    await until(() => $('toast').textContent === 'Clipboard is empty.', 'empty message');
    expect(ta.value).toBe('keep');
  });

  test('a denied clipboard shows an error and leaves the note unchanged', async () => {
    setClipboard({ readText: async () => { throw new Error('Read permission denied.'); } });
    const ta = $('editbody');
    ta.value = 'keep';
    $('edit-pastebtn').click();
    await until(() => $('toast').textContent === 'Read permission denied.', 'error toast');
    expect($('toast').className).toContain('error');
    expect(ta.value).toBe('keep');
    await until(() => !$('edit-pastebtn').disabled, 'button re-enabled');
  });

  test('Copy reports an unreachable clipboard', async () => {
    setClipboard({ writeText: async () => { throw new Error('nope'); } });
    const exec = document.execCommand;
    document.execCommand = () => false;
    $('edit-copybtn').click();
    await until(() => $('toast').textContent === 'Could not reach the clipboard.', 'error toast');
    expect($('toast').className).toContain('error');
    document.execCommand = exec;
  });
});

describe('unregistering a plugin at runtime (#179)', () => {
  test('its button, top bar row and Settings row go, and it stops running', async () => {
    $('settingsbtn').click();
    const cb = qa('#ui-plugins-list .plugin-row')
      .find((r) => r.textContent.toLowerCase().includes('calendar')).querySelector('input[type=checkbox]');
    cb.checked = true;
    cb.dispatchEvent(new Event('change'));
    await until(() => $('cal-toggle'), 'calendar mounted');
    await until(() => q('#topbar-settings .topbar-row[data-id="calendar"]'), 'top bar row');

    expect(window.nr.unregisterPlugin('calendar')).toBe(true);
    await until(() => !$('cal-toggle'), 'button removed');
    expect(q('#topbar-settings .topbar-row[data-id="calendar"]')).toBeNull();
    expect(qa('#ui-plugins-list .plugin-row').some((r) => r.textContent.toLowerCase().includes('calendar'))).toBe(false);
    expect(window.nr.unregisterPlugin('calendar')).toBe(false);
    $('settings-close').click();
  });
});
