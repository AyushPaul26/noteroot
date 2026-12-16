import {
  THEMES, PLACEMENTS, getTheme, setTheme, nextTheme, applyTheme,
  getPlacement, setPlacement, togglePlacement, applyPlacement,
  moveFolderPrefs, removeFolderPrefs,
  getCollapsed, setCollapsed, replaceCollapsed,
  getHomepage, setHomepage,
  SETTINGS, getSetting, setSetting, getSettings,
  STATUS_FIELDS, getStatusFields, setStatusField,
  isHelpSeen, markHelpSeen, resetPreferences, listDrafts, clearDrafts,
  exportPreferences, importPreferences,
  getTagsCollapsed, setTagsCollapsed, getCollectionsCollapsed, setCollectionsCollapsed, getDailyNotesCollapsed, setDailyNotesCollapsed, getVimrc, setVimrc,
  getTrashCollapsed, setTrashCollapsed, getTrashSort, setTrashSort,
  getBookmarks, addBookmark, removeBookmark, toggleBookmark,
  SIDEBAR_SECTIONS, getSidebarSectionOrder, setSidebarSectionOrder,
  TOPBAR_ITEMS, addTopbarItem, removeTopbarItem, getTopbarLayout, setTopbarLayout, resetTopbarLayout,
  getLastNotebook, setLastNotebook,
  DEFAULT_KEYBINDINGS, KEYBINDING_LABELS, getKeybindings, setKeybinding,
  resetKeybindings, matchesBinding,
  formatDateTime, formatTime,
} from '../../lib/prefs.js';

const broken = {
  getItem() { throw new Error('denied'); },
  setItem() { throw new Error('quota'); },
};

describe('theme', () => {
  test('defaults to auto, persists, rejects unknown', () => {
    expect(getTheme()).toBe('auto');
    expect(setTheme('dark')).toBe('dark');
    expect(getTheme()).toBe('dark');
    expect(setTheme('neon')).toBe('auto');
    expect(getTheme()).toBe('auto');
    localStorage.setItem('nr.theme', 'garbage');
    expect(getTheme()).toBe('auto');
    // the removed Solarized themes fall back to auto for anyone who had one
    localStorage.setItem('nr.theme', 'solarized-dark');
    expect(getTheme()).toBe('auto');
  });
  test('nextTheme cycles auto > light > dark > auto', () => {
    expect(THEMES).toEqual(['auto', 'light', 'dark']);
    expect(THEMES.map((t) => nextTheme(t))).toEqual(['light', 'dark', 'auto']);
    expect(nextTheme('bogus')).toBe('auto');
  });
  test('applyTheme sets/removes data-theme', () => {
    applyTheme('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.dataset.userTheme).toBe('dark');
    applyTheme('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    applyTheme('auto');
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(document.documentElement.dataset.userTheme).toBe('auto');
  });
  test('storage failures degrade to defaults', () => {
    expect(getTheme(broken)).toBe('auto');
    expect(setTheme('dark', broken)).toBe('dark');
    expect(getTheme(null)).toBe('auto');
  });
});

describe('tree placement', () => {
  test('defaults to left and persists', () => {
    expect(getPlacement()).toBe('left');
    expect(setPlacement('right')).toBe('right');
    expect(getPlacement()).toBe('right');
    expect(setPlacement('sideways')).toBe('left');
    expect(PLACEMENTS).toContain('hidden');
  });
  test('toggle hides, then restores the previous side', () => {
    setPlacement('right');
    expect(togglePlacement()).toBe('hidden');
    expect(getPlacement()).toBe('hidden');
    expect(togglePlacement()).toBe('right');
  });
  test('toggle from hidden with no memory goes left', () => {
    setPlacement('hidden');
    expect(togglePlacement()).toBe('left');
  });
  test('applyPlacement writes body[data-tree], defaulting bad values', () => {
    applyPlacement('hidden');
    expect(document.body.dataset.tree).toBe('hidden');
    applyPlacement('???');
    expect(document.body.dataset.tree).toBe('left');
  });
});

describe('folder tree state (collapsed set follows rename/delete)', () => {
  test('moveFolderPrefs carries a folder and its children', () => {
    setCollapsed('nb', 'old', true);
    setCollapsed('nb', 'old/sub', true);
    setCollapsed('nb', 'keep', true);
    moveFolderPrefs('nb', 'old', 'new/place');
    expect([...getCollapsed('nb')].sort()).toEqual(['keep', 'new/place', 'new/place/sub']);
  });
  test('moveFolderPrefs / removeFolderPrefs on a notebook with no data', () => {
    expect(() => moveFolderPrefs('none', 'a', 'b')).not.toThrow();
    expect(() => removeFolderPrefs('none', 'a')).not.toThrow();
  });
  test('removeFolderPrefs drops a folder subtree only', () => {
    setCollapsed('nb', 'gone', true);
    setCollapsed('nb', 'gone/child', true);
    setCollapsed('nb', 'gone2', true);
    removeFolderPrefs('nb', 'gone');
    expect([...getCollapsed('nb')]).toEqual(['gone2']);
  });
});

describe('collapsed folders', () => {
  test('default expanded; set / unset / replace', () => {
    expect(getCollapsed('nb').size).toBe(0);
    expect([...setCollapsed('nb', 'a', true)]).toEqual(['a']);
    setCollapsed('nb', 'b', true);
    expect([...getCollapsed('nb')].sort()).toEqual(['a', 'b']);
    expect([...setCollapsed('nb', 'a', false)]).toEqual(['b']);
    expect([...replaceCollapsed('nb', ['x', 'y'])]).toEqual(['x', 'y']);
    expect(replaceCollapsed('nb', []).size).toBe(0);
  });
  test('ignores non-string and non-array junk', () => {
    localStorage.setItem('nr.treeCollapsed', JSON.stringify({ nb: ['ok', 3, null] }));
    expect([...getCollapsed('nb')]).toEqual(['ok']);
    localStorage.setItem('nr.treeCollapsed', JSON.stringify({ nb: 'text' }));
    expect(getCollapsed('nb').size).toBe(0);
    expect([...setCollapsed('nb', 'z', true)]).toEqual(['z']);
  });
});

describe('homepage', () => {
  test('unset by default; set / get / clear per notebook', () => {
    expect(getHomepage('nb')).toBe('');
    expect(setHomepage('nb', 'Home.md')).toBe('Home.md');
    expect(getHomepage('nb')).toBe('Home.md');
    // Trims; notebooks are independent.
    expect(setHomepage('nb', '  dash/start.md  ')).toBe('dash/start.md');
    expect(getHomepage('other')).toBe('');
    // Empty clears; junk storage reads as unset.
    expect(setHomepage('nb', '')).toBe('');
    expect(getHomepage('nb')).toBe('');
    localStorage.setItem('nr.homepage', JSON.stringify({ nb: 42 }));
    expect(getHomepage('nb')).toBe('');
  });
});

test('inaccessible localStorage falls back to defaults without throwing', () => {
  const saved = globalThis.localStorage;
  try {
    Object.defineProperty(globalThis, 'localStorage', {
      get() { throw new Error('SecurityError'); },
      configurable: true,
    });
    expect(getTheme()).toBe('auto');
    expect(getPlacement()).toBe('left');
    expect(getCollapsed('nb').size).toBe(0);
    expect(() => setTheme('dark')).not.toThrow();
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { value: saved, writable: true, configurable: true });
  }
});

describe('settings registry', () => {
  test('every setting falls back to its default when unset or invalid', () => {
    for (const [name, s] of Object.entries(SETTINGS)) {
      expect(getSetting(name)).toBe(s.fallback);
    }
    setSetting('fontSize', 'large');
    expect(getSetting('fontSize')).toBe('large');
    localStorage.setItem('fontSize', 'huge'); // wrong key; ignored
    expect(getSetting('fontSize')).toBe('large');
    setSetting('fontSize', 'huge');
    expect(getSetting('fontSize')).toBe(SETTINGS.fontSize.fallback);
    setSetting('autosave', '2000');
    expect(getSetting('autosave')).toBe('2000');
    setSetting('autosave', 5000);
    expect(getSetting('autosave')).toBe('5000');
    setSetting('autosave', 'nope');
    expect(getSetting('autosave')).toBe(SETTINGS.autosave.fallback);
  });

  test('getSettings returns one value per registered setting', () => {
    const all = getSettings();
    expect(Object.keys(all).sort()).toEqual(Object.keys(SETTINGS).sort());
    expect(all.fontSize).toBe(getSetting('fontSize'));
  });

  test('timezone is free-text with "" (server default) as its own fallback', () => {
    expect(getSetting('timezone')).toBe('');
    setSetting('timezone', 'America/New_York');
    expect(getSetting('timezone')).toBe('America/New_York');
    setSetting('timezone', ''); // explicitly back to "server default"
    expect(getSetting('timezone')).toBe('');
  });

  test('language only accepts its registered choices (just "en" for now)', () => {
    expect(getSetting('language')).toBe('en');
    setSetting('language', 'fr'); // not translated yet: rejected, falls back
    expect(getSetting('language')).toBe('en');
  });

  test('a throwing storage degrades to defaults', () => {
    expect(getSetting('fontSize', broken)).toBe('medium');
    expect(setSetting('fontSize', 'large', broken)).toBe('large');
    expect(getSettings(broken)).toEqual(getSettings(null));
  });
});

describe('formatDateTime / formatTime', () => {
  const d = new Date('2026-06-15T12:34:56Z');

  test('without a timezone, defers to the environment default (no timeZone option)', () => {
    expect(formatDateTime(d)).toBe(d.toLocaleString());
    expect(formatTime(d)).toBe(d.toLocaleTimeString());
  });

  test('an explicit IANA zone is passed through and changes the output', () => {
    const utc = formatDateTime(d, 'UTC');
    const tokyo = formatDateTime(d, 'Asia/Tokyo'); // UTC+9: a different hour
    expect(utc).toBe(d.toLocaleString(undefined, { timeZone: 'UTC' }));
    expect(utc).not.toBe(tokyo);
    expect(formatTime(d, 'UTC')).toBe(d.toLocaleTimeString(undefined, { timeZone: 'UTC' }));
  });
});

describe('status-bar fields', () => {
  test('all shown by default; toggles persist and ignore unknown fields', () => {
    const all = getStatusFields();
    for (const f of STATUS_FIELDS) expect(all[f]).toBe(true);
    setStatusField('words', false);
    expect(getStatusFields().words).toBe(false);
    expect(getStatusFields().selected).toBe(true);
    setStatusField('nope', false);
    expect(getStatusFields().nope).toBeUndefined();
    setStatusField('words', true);
    expect(getStatusFields().words).toBe(true);
  });
  test('saved false values and corrupt storage are tolerated', () => {
    localStorage.setItem('nr.statusFields', JSON.stringify({ chars: false }));
    expect(getStatusFields().chars).toBe(false);
    localStorage.setItem('nr.statusFields', 'not json');
    expect(getStatusFields().chars).toBe(true);
  });
});

describe('first-run help flag', () => {
  test('unset until marked, then true; unknown values read as unset', () => {
    localStorage.removeItem('nr.helpSeen');
    expect(isHelpSeen()).toBe(false);
    markHelpSeen();
    expect(isHelpSeen()).toBe(true);
    localStorage.setItem('nr.helpSeen', '0');
    expect(isHelpSeen()).toBe(false);
  });
});

describe('resetPreferences', () => {
  test('drops appearance/editor/status prefs but keeps collapsed, drafts and help', () => {
    setTheme('dark');
    setPlacement('right');
    setStatusField('words', false);
    setSetting('fontSize', 'large');
    setCollapsed('nb', 'a', true);
    markHelpSeen();
    localStorage.setItem('nr.pad.s.nb.a.md', JSON.stringify({ savedAt: 1, content: 'x' }));

    resetPreferences();

    expect(getTheme()).toBe('auto');
    expect(getPlacement()).toBe('left');
    expect(getStatusFields().words).toBe(true);
    expect(getSetting('fontSize')).toBe('medium');
    expect(isHelpSeen()).toBe(true);
    expect([...getCollapsed('nb')]).toEqual(['a']);
    expect(listDrafts()).toHaveLength(1);
  });
});

describe('drafts', () => {
  test('lists key, slug, path and savedAt, splitting on the first dot', () => {
    localStorage.setItem('nr.pad.nb.note.md', JSON.stringify({ savedAt: 1700000000, content: 'hi' }));
    localStorage.setItem('nr.pad.nb.with.dot.md', JSON.stringify({ savedAt: 7, content: 'z' }));
    localStorage.setItem('nr.pad.orphan', JSON.stringify({ savedAt: 3, content: 'o' }));
    localStorage.setItem('nr.other', 'nope');
    const drafts = listDrafts();
    expect(drafts).toHaveLength(3);
    const byKey = Object.fromEntries(drafts.map((d) => [d.key, d]));
    expect(byKey['nr.pad.nb.note.md']).toEqual({ key: 'nr.pad.nb.note.md', slug: 'nb', path: 'note.md', savedAt: 1700000000 });
    expect(byKey['nr.pad.nb.with.dot.md'].path).toBe('with.dot.md');
    expect(byKey['nr.pad.orphan']).toEqual({ key: 'nr.pad.orphan', slug: 'orphan', path: '', savedAt: 3 });
    expect(drafts.every((d) => !d.key.startsWith('nr.other'))).toBe(true);
  });

  test('a corrupt or valueless draft still lists with savedAt 0', () => {
    localStorage.setItem('nr.pad.nb.broken.md', '{not json');
    localStorage.setItem('nr.pad.nb.nodate.md', JSON.stringify({ content: 'x' }));
    const byKey = Object.fromEntries(listDrafts().map((d) => [d.key, d]));
    expect(byKey['nr.pad.nb.broken.md'].savedAt).toBe(0);
    expect(byKey['nr.pad.nb.nodate.md'].savedAt).toBe(0);
  });

  test('clearDrafts removes every pad and reports how many there were', () => {
    localStorage.setItem('nr.pad.nb.a.md', JSON.stringify({ savedAt: 1 }));
    localStorage.setItem('nr.pad.nb.b.md', JSON.stringify({ savedAt: 2 }));
    localStorage.setItem('nr.theme', 'dark');
    expect(clearDrafts()).toBe(2);
    expect(listDrafts()).toHaveLength(0);
    expect(localStorage.getItem('nr.theme')).toBe('dark');
    expect(clearDrafts()).toBe(0);
  });

  test('a throwing storage degrades safely', () => {
    const noLength = {
      getItem() { return null; },
      setItem() {},
      removeItem() {},
      get length() { throw new Error('denied'); },
    };
    expect(listDrafts(noLength)).toEqual([]);
    expect(clearDrafts(noLength)).toBe(0);
    expect(listDrafts(broken)).toEqual([]);
    expect(clearDrafts(broken)).toBe(0);
  });
});


describe('exportPreferences', () => {
  test('is a tagged snapshot of whatever this browser has stored', () => {
    const data = exportPreferences();
    expect(data).toEqual({ app: 'noteroot', kind: 'preferences', version: 1, prefs: {} });

    setTheme('dark');
    setPlacement('right');
    setHomepage('work', 'work/home.md');
    const out = exportPreferences();
    expect(out.prefs['nr.theme']).toBe('dark');
    expect(out.prefs['nr.treePlacement']).toBe('right');
    expect(out.prefs['nr.homepage']).toEqual({ work: 'work/home.md' });
    expect(out.version).toBe(1);
  });

  test('never includes drafts or unrelated keys', () => {
    setTheme('light');
    localStorage.setItem('nr.pad.work.secret.md', JSON.stringify({ savedAt: 1, content: 'draft' }));
    localStorage.setItem('nr.somethingelse', 'x');
    const { prefs } = exportPreferences();
    expect(prefs['nr.pad.work.secret.md']).toBeUndefined();
    expect(prefs['nr.somethingelse']).toBeUndefined();
    expect(prefs['nr.theme']).toBe('light');
  });
});

describe('importPreferences', () => {
  const file = (overrides = {}) => ({
    app: 'noteroot',
    kind: 'preferences',
    version: 1,
    prefs: { 'nr.theme': 'dark', 'nr.fontSize': 'large' },
    ...overrides,
  });

  test('round-trips through export', () => {
    setTheme('dark');
    setSetting('fontSize', 'large');
    setHomepage('work', 'index.md');
    localStorage.setItem('nr.pad.keep.md', JSON.stringify({ savedAt: 7 }));

    const data = exportPreferences();
    localStorage.clear();
    localStorage.setItem('nr.pad.keep.md', JSON.stringify({ savedAt: 7 }));

    const res = importPreferences(data);
    expect(res).toEqual({ imported: 3, skipped: 0, error: null });
    expect(getTheme()).toBe('dark');
    expect(getSetting('fontSize')).toBe('large');
    expect(getHomepage('work')).toBe('index.md');
    expect(localStorage.getItem('nr.pad.keep.md')).toBeTruthy(); // drafts untouched
  });

  test('only allowlisted keys are written; junk is counted, not stored', () => {
    const data = file();
    data.prefs['nr.pad.work.evil.md'] = 'draft-poison';
    data.prefs['nr.unknown'] = 'x';
    data.prefs['sessionish'] = { a: 1 };
    localStorage.setItem('nr.pad.work.evil.md', 'original');

    const res = importPreferences(data);
    expect(res).toEqual({ imported: 2, skipped: 3, error: null });
    expect(getTheme()).toBe('dark');
    expect(localStorage.getItem('nr.pad.work.evil.md')).toBe('original');
    expect(localStorage.getItem('nr.unknown')).toBeNull();
    expect(localStorage.getItem('sessionish')).toBeNull();
  });

  test('rejects foreign or future files without touching storage', () => {
    for (const bad of [
      null,
      'string',
      [],
      {},
      file({ app: 'other' }),
      file({ kind: 'backup' }),
      file({ version: 2 }),
      file({ version: '1' }),
      file({ prefs: undefined }),
      file({ prefs: 'nope' }),
    ]) {
      const res = importPreferences(bad);
      expect(res.error).toBeTruthy();
      expect(res.imported).toBe(0);
    }
    expect(localStorage.getItem('nr.theme')).toBeNull();
  });

  test('null values are skipped, storage failures reported', () => {
    const res = importPreferences(file({ prefs: { 'nr.theme': null, 'nr.fontSize': 'small' } }));
    expect(res).toEqual({ imported: 1, skipped: 1, error: null });
    expect(localStorage.getItem('nr.theme')).toBeNull();
    expect(localStorage.getItem('nr.fontSize')).toBe('small');

    const blocked = importPreferences(file(), broken);
    expect(blocked).toEqual({ imported: 0, skipped: 2, error: null });
  });
});

describe('bookmarks', () => {
  function storage() {
    const m = new Map();
    return {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k),
    };
  }

  test('add, move to front, remove and toggle per notebook', () => {
    const s = storage();
    expect(getBookmarks('nb', s)).toEqual([]);
    expect(addBookmark('nb', 'a.md', s)).toEqual(['a.md']);
    expect(addBookmark('nb', 'b.md', s)).toEqual(['b.md', 'a.md']);
    expect(addBookmark('nb', 'a.md', s)).toEqual(['a.md', 'b.md']);
    expect(getBookmarks('other', s)).toEqual([]);
    expect(removeBookmark('nb', 'a.md', s)).toEqual(['b.md']);
    expect(removeBookmark('nb', 'missing.md', s)).toEqual(['b.md']);
    expect(toggleBookmark('nb', 'b.md', s)).toEqual({ bookmarked: false, list: [] });
    expect(toggleBookmark('nb', 'c.md', s)).toEqual({ bookmarked: true, list: ['c.md'] });
  });

  test('caps the list at 20 and tolerates junk storage', () => {
    const s = storage();
    for (let i = 0; i < 25; i++) addBookmark('nb', `n${i}.md`, s);
    const list = getBookmarks('nb', s);
    expect(list).toHaveLength(20);
    expect(list[0]).toBe('n24.md');
    expect(list).not.toContain('n0.md');

    s.setItem('nr.bookmarks', JSON.stringify({ nb: ['ok.md', 3, null] }));
    expect(getBookmarks('nb', s)).toEqual(['ok.md']);
    s.setItem('nr.bookmarks', 'not json');
    expect(getBookmarks('nb', s)).toEqual([]);
    expect(getBookmarks('nb', broken)).toEqual([]);
  });
});

describe('tags section state', () => {
  test('open by default; the fold is remembered', () => {
    expect(getTagsCollapsed()).toBe(false);
    expect(setTagsCollapsed(true)).toBe(true);
    expect(getTagsCollapsed()).toBe(true);
    setTagsCollapsed(false);
    expect(getTagsCollapsed()).toBe(false);
  });
  test('inaccessible storage reads as open', () => {
    const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
    expect(getTagsCollapsed(broken)).toBe(false);
    expect(setTagsCollapsed(true, broken)).toBe(true);
  });
});

describe('collections section state (#260)', () => {
  test('open by default; the fold is remembered', () => {
    expect(getCollectionsCollapsed()).toBe(false);
    expect(setCollectionsCollapsed(true)).toBe(true);
    expect(getCollectionsCollapsed()).toBe(true);
    setCollectionsCollapsed(false);
    expect(getCollectionsCollapsed()).toBe(false);
  });
  test('inaccessible storage reads as open', () => {
    const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
    expect(getCollectionsCollapsed(broken)).toBe(false);
    expect(setCollectionsCollapsed(true, broken)).toBe(true);
  });
});

describe('daily notes section state (#96: same behaviour as Tags, not just the same look)', () => {
  test('open by default; the fold is remembered', () => {
    expect(getDailyNotesCollapsed()).toBe(false);
    expect(setDailyNotesCollapsed(true)).toBe(true);
    expect(getDailyNotesCollapsed()).toBe(true);
    setDailyNotesCollapsed(false);
    expect(getDailyNotesCollapsed()).toBe(false);
  });
  test('inaccessible storage reads as open', () => {
    const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
    expect(getDailyNotesCollapsed(broken)).toBe(false);
    expect(setDailyNotesCollapsed(true, broken)).toBe(true);
  });
});

describe('trash section state (#109: same fold behaviour as Tags/Daily Notes)', () => {
  test('open by default; the fold is remembered', () => {
    expect(getTrashCollapsed()).toBe(false);
    expect(setTrashCollapsed(true)).toBe(true);
    expect(getTrashCollapsed()).toBe(true);
    setTrashCollapsed(false);
    expect(getTrashCollapsed()).toBe(false);
  });
  test('inaccessible storage reads as open', () => {
    const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
    expect(getTrashCollapsed(broken)).toBe(false);
    expect(setTrashCollapsed(true, broken)).toBe(true);
  });
});

describe('sidebar section order (#115)', () => {
  test('defaults to daily-notes, tags, collections, trash', () => {
    expect(getSidebarSectionOrder()).toEqual(['daily-notes', 'tags', 'collections', 'trash']);
  });

  test('persists a full reordering', () => {
    expect(setSidebarSectionOrder(['trash', 'collections', 'daily-notes', 'tags']))
      .toEqual(['trash', 'collections', 'daily-notes', 'tags']);
    expect(getSidebarSectionOrder()).toEqual(['trash', 'collections', 'daily-notes', 'tags']);
    setSidebarSectionOrder(SIDEBAR_SECTIONS);
  });

  test('unknown or duplicate entries are dropped; a missing section is appended', () => {
    expect(setSidebarSectionOrder(['trash', 'bogus', 'trash'])).toEqual(['trash', 'daily-notes', 'tags', 'collections']);
  });

  test('an order saved before collections existed gets it appended', () => {
    window.localStorage.setItem('nr.sidebarSectionOrder', JSON.stringify(['trash', 'daily-notes', 'tags']));
    expect(getSidebarSectionOrder()).toEqual(['trash', 'daily-notes', 'tags', 'collections']);
    window.localStorage.removeItem('nr.sidebarSectionOrder');
  });

  test('a corrupted stored value falls back to the default', () => {
    window.localStorage.setItem('nr.sidebarSectionOrder', 'not json');
    expect(getSidebarSectionOrder()).toEqual(['daily-notes', 'tags', 'collections', 'trash']);
    window.localStorage.setItem('nr.sidebarSectionOrder', JSON.stringify({ not: 'an array' }));
    expect(getSidebarSectionOrder()).toEqual(['daily-notes', 'tags', 'collections', 'trash']);
    window.localStorage.removeItem('nr.sidebarSectionOrder');
  });

  test('inaccessible storage reads and writes as the default', () => {
    expect(getSidebarSectionOrder(broken)).toEqual(['daily-notes', 'tags', 'collections', 'trash']);
    expect(setSidebarSectionOrder(['trash'], broken)).toEqual(['trash', 'daily-notes', 'tags', 'collections']);
  });
});

describe('last-opened notebook (#115)', () => {
  test('empty until a notebook is remembered', () => {
    expect(getLastNotebook()).toBe('');
    setLastNotebook('work');
    expect(getLastNotebook()).toBe('work');
    setLastNotebook('');
    expect(getLastNotebook()).toBe('');
  });

  test('inaccessible storage reads as empty', () => {
    expect(getLastNotebook(broken)).toBe('');
    expect(() => setLastNotebook('work', broken)).not.toThrow();
  });
});

describe('trash section sort (#109)', () => {
  test('defaults to title ascending', () => {
    expect(getTrashSort()).toEqual({ by: 'title', dir: 'asc' });
  });

  test('persists a valid choice', () => {
    expect(setTrashSort('expires', 'desc')).toEqual({ by: 'expires', dir: 'desc' });
    expect(getTrashSort()).toEqual({ by: 'expires', dir: 'desc' });
    setTrashSort('title', 'asc');
  });

  test('rejects junk fields/directions back to the default', () => {
    expect(setTrashSort('bogus', 'sideways')).toEqual({ by: 'title', dir: 'asc' });
    expect(getTrashSort()).toEqual({ by: 'title', dir: 'asc' });
  });

  test('garbage values stored directly fall back to the default', () => {
    window.localStorage.setItem('nr.trashSortBy', 'nonsense');
    window.localStorage.setItem('nr.trashSortDir', 'sideways');
    expect(getTrashSort()).toEqual({ by: 'title', dir: 'asc' });
    window.localStorage.removeItem('nr.trashSortBy');
    window.localStorage.removeItem('nr.trashSortDir');
  });

  test('inaccessible storage reads and writes as the default', () => {
    const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
    expect(getTrashSort(broken)).toEqual({ by: 'title', dir: 'asc' });
    expect(setTrashSort('title', 'asc', broken)).toEqual({ by: 'title', dir: 'asc' });
  });
});

describe('vimrc and tab defaults', () => {
  test('Tab inserts 4 spaces by default', () => {
    expect(getSetting('tabKey')).toBe('4');
    expect(setSetting('tabKey', 'focus')).toBe('focus');
    expect(setSetting('tabKey', 'bogus')).toBe('4');
  });
  test('the vimrc round-trips; blank text removes it', () => {
    expect(getVimrc()).toBe('');
    expect(setVimrc('set number\n')).toBe('set number\n');
    expect(getVimrc()).toBe('set number\n');
    expect(setVimrc('   \n')).toBe('');
    expect(getVimrc()).toBe('');
  });
  test('the vimrc travels with exported preferences', () => {
    setVimrc('set tabstop=4');
    const snap = exportPreferences();
    expect(snap.prefs['nr.vimrc']).toBe('set tabstop=4');
    localStorage.clear();
    expect(importPreferences(snap).imported).toBeGreaterThan(0);
    expect(getVimrc()).toBe('set tabstop=4');
  });
  test('inaccessible storage reads as empty', () => {
    const broken = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); }, removeItem() { throw new Error('x'); } };
    expect(getVimrc(broken)).toBe('');
    expect(setVimrc('x', broken)).toBe('x');
    expect(setVimrc('', broken)).toBe('');
  });
});

describe('keybindings', () => {
  beforeEach(() => resetKeybindings());

  const norm = (b) => (b === null ? null
    : { key: b.key, ctrl: Boolean(b.ctrl), shift: Boolean(b.shift), alt: Boolean(b.alt) });

  test('defaults are returned and cover every labelled action', () => {
    const kb = getKeybindings();
    for (const action of Object.keys(DEFAULT_KEYBINDINGS)) {
      expect(kb[action]).toEqual(norm(DEFAULT_KEYBINDINGS[action]));
      expect(KEYBINDING_LABELS[action]).toBeTruthy();
    }
    expect(kb.save).toEqual({ key: 's', ctrl: true, shift: false, alt: false });
  });

  test('an override replaces only that action', () => {
    expect(setKeybinding('save', { key: 'd', ctrl: true })).toEqual({ key: 'd', ctrl: true, shift: false, alt: false });
    expect(getKeybindings().save).toEqual({ key: 'd', ctrl: true, shift: false, alt: false });
    expect(getKeybindings().edit).toEqual(norm(DEFAULT_KEYBINDINGS.edit));
  });

  test('null unbinds an action; reset restores it (one or all)', () => {
    setKeybinding('help', null);
    expect(getKeybindings().help).toBeNull();
    resetKeybindings('help');
    expect(getKeybindings().help).toEqual(norm(DEFAULT_KEYBINDINGS.help));
    setKeybinding('edit', { key: 'z' });
    resetKeybindings();
    expect(getKeybindings().edit).toEqual(norm(DEFAULT_KEYBINDINGS.edit));
  });

  test('unknown actions and malformed bindings are ignored', () => {
    expect(setKeybinding('nope', { key: 'x' })).toBeNull();
    expect(setKeybinding('save', { ctrl: true })).toBeNull();
    expect(setKeybinding('save', 'nope')).toBeNull();
    expect(setKeybinding('save', 42)).toBeNull();
    expect(getKeybindings().save).toEqual(norm(DEFAULT_KEYBINDINGS.save));
  });

  test('a corrupt stored override falls back to the default', () => {
    localStorage.setItem('nr.keybindings', JSON.stringify({ save: { nokey: true }, edit: ['x'] }));
    expect(getKeybindings().save).toEqual(norm(DEFAULT_KEYBINDINGS.save));
    expect(getKeybindings().edit).toEqual(norm(DEFAULT_KEYBINDINGS.edit));
  });

  test('matchesBinding compares key and modifiers exactly', () => {
    const b = { key: 's', ctrl: true, shift: false, alt: false };
    expect(matchesBinding({ key: 's', ctrlKey: true }, b)).toBe(true);
    expect(matchesBinding({ key: 'S', metaKey: true }, b)).toBe(true);
    expect(matchesBinding({ key: 's' }, b)).toBe(false);
    expect(matchesBinding({ key: 's', ctrlKey: true, shiftKey: true }, b)).toBe(false);
    expect(matchesBinding({ key: 'x', ctrlKey: true }, b)).toBe(false);
    expect(matchesBinding({ key: 's', ctrlKey: true }, null)).toBe(false);
    expect(matchesBinding({ key: 'Escape' }, { key: 'Escape' })).toBe(true);
  });

  test('keybindings travel with exported preferences', () => {
    setKeybinding('save', { key: 'd', ctrl: true });
    const snap = exportPreferences();
    expect(snap.prefs['nr.keybindings']).toEqual({ save: { key: 'd', ctrl: true, shift: false, alt: false } });
    localStorage.clear();
    expect(importPreferences(snap).imported).toBeGreaterThan(0);
    expect(getKeybindings().save.key).toBe('d');
  });

  test('inaccessible storage reads as defaults', () => {
    const brokenStore = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); }, removeItem() { throw new Error('x'); } };
    expect(getKeybindings(brokenStore).save).toEqual(norm(DEFAULT_KEYBINDINGS.save));
    expect(setKeybinding('save', { key: 'q' }, brokenStore)).toEqual({ key: 'q', ctrl: false, shift: false, alt: false });
    expect(resetKeybindings(undefined, brokenStore)).toBeUndefined();
  });
});

describe('top bar layout (#82, #165, #172)', () => {
  // the plugin registry adds these two in the app (#179)
  addTopbarItem({ id: 'calendar', elementId: 'cal-toggle', label: 'Calendar', icon: '📅' });
  addTopbarItem({ id: 'pomodoro', elementId: 'pomo-toggle', label: 'Pomodoro', icon: '🍅' });
  const DEFAULT_IDS = TOPBAR_ITEMS.map((i) => i.id);
  beforeEach(() => window.localStorage.clear());

  test('only the configurable items are registered', () => {
    expect(DEFAULT_IDS).toEqual(['theme', 'help', 'calendar', 'pomodoro']);
    expect(new Set(DEFAULT_IDS).size).toBe(DEFAULT_IDS.length);
    for (const i of TOPBAR_ITEMS) {
      expect(i.id && i.label && i.icon && i.elementId).toBeTruthy();
    }
    expect(TOPBAR_ITEMS.some((i) => 'plugin' in i)).toBe(false);
  });

  test('defaults to registry order with nothing hidden', () => {
    expect(getTopbarLayout()).toEqual({ order: DEFAULT_IDS, hidden: [] });
  });

  test('persists and restores order and visibility', () => {
    const order = [...DEFAULT_IDS].reverse();
    setTopbarLayout({ order, hidden: ['help', 'theme'] });
    expect(getTopbarLayout()).toEqual({ order, hidden: ['help', 'theme'] });
  });

  test('unknown, duplicate and no-longer-configurable ids are dropped', () => {
    const out = setTopbarLayout({ order: DEFAULT_IDS, hidden: ['settings', 'brand', 'bogus', 'help', 'help'] });
    expect(out.hidden).toEqual(['help']);
  });

  test('a layout saved before #172 (all items) keeps only what is still configurable', () => {
    window.localStorage.setItem('nr.topbarLayout', JSON.stringify({
      order: ['sidebar-toggle', 'search', 'help', 'settings', 'theme'], hidden: ['search', 'theme'],
    }));
    expect(getTopbarLayout()).toEqual({
      order: ['help', 'calendar', 'pomodoro', 'theme'], hidden: ['theme'],
    });
  });

  test('unknown/duplicate order entries dropped; new items keep default position', () => {
    window.localStorage.setItem('nr.topbarLayout', JSON.stringify({
      order: ['help', 'bogus', 'help', 'calendar'], hidden: [],
    }));
    const { order } = getTopbarLayout();
    expect(order.indexOf('help')).toBeLessThan(order.indexOf('calendar'));
    expect(order).not.toContain('bogus');
    expect([...order].sort()).toEqual([...DEFAULT_IDS].sort());
  });

  test('a missing item is inserted after its default predecessor', () => {
    const without = DEFAULT_IDS.filter((id) => id !== 'help');
    setTopbarLayout({ order: without, hidden: [] });
    expect(getTopbarLayout().order).toEqual(DEFAULT_IDS);
  });

  test.each(['not json', '[1]', 'null', '{"order":5,"hidden":"x"}'])(
    'corrupt stored value %s falls back to the default', (raw) => {
      window.localStorage.setItem('nr.topbarLayout', raw);
      expect(getTopbarLayout()).toEqual({ order: DEFAULT_IDS, hidden: [] });
    });

  test('invalid input to setTopbarLayout yields the default', () => {
    expect(setTopbarLayout(null)).toEqual({ order: DEFAULT_IDS, hidden: [] });
  });

  test('reset restores the default and clears storage', () => {
    setTopbarLayout({ order: [...DEFAULT_IDS].reverse(), hidden: ['help'] });
    expect(resetTopbarLayout()).toEqual({ order: DEFAULT_IDS, hidden: [] });
    expect(window.localStorage.getItem('nr.topbarLayout')).toBeNull();
  });

  test('inaccessible storage reads as default', () => {
    const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } };
    expect(getTopbarLayout(broken)).toEqual({ order: DEFAULT_IDS, hidden: [] });
    expect(resetTopbarLayout(broken).order).toEqual(DEFAULT_IDS);
  });
});

describe('switch-focus keybinding (#10)', () => {
  test('defaults to Tab, is labelled, and can be rebound', () => {
    expect(DEFAULT_KEYBINDINGS['switch-focus']).toEqual({ key: 'Tab' });
    expect(KEYBINDING_LABELS['switch-focus']).toContain('note');
    setKeybinding('switch-focus', { key: 'b', ctrl: true, shift: true });
    expect(getKeybindings()['switch-focus']).toMatchObject({ key: 'b', ctrl: true, shift: true });
    resetKeybindings('switch-focus');
    expect(getKeybindings()['switch-focus'].key).toBe('Tab');
  });
});

describe('live top bar registry (#179)', () => {
  beforeEach(() => window.localStorage.clear());

  test('an id that is taken is refused and changes nothing', () => {
    const n = TOPBAR_ITEMS.length;
    expect(addTopbarItem({ id: 'theme', elementId: 'x', label: 'X', icon: 'x' })).toBe(false);
    expect(TOPBAR_ITEMS).toHaveLength(n);
  });

  test('removing an item keeps the saved order of the others', () => {
    addTopbarItem({ id: 'tmp', elementId: 'tmp-btn', label: 'Tmp', icon: 't' });
    setTopbarLayout({ order: ['help', 'tmp', 'theme', 'calendar', 'pomodoro'], hidden: ['theme'] });
    removeTopbarItem('tmp');
    removeTopbarItem('tmp'); // a second removal is not an error
    expect(getTopbarLayout()).toEqual({ order: ['help', 'theme', 'calendar', 'pomodoro'], hidden: ['theme'] });
  });
});

describe('saved layout of an unregistered plugin (#179)', () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => removeTopbarItem('tmp'));

  test('a write while it is unregistered keeps its position and hidden state', () => {
    addTopbarItem({ id: 'tmp', elementId: 'tmp-btn', label: 'Tmp', icon: 't' });
    setTopbarLayout({ order: ['theme', 'tmp', 'help', 'calendar', 'pomodoro'], hidden: ['tmp'] });
    removeTopbarItem('tmp');
    expect(getTopbarLayout()).toEqual({ order: ['theme', 'help', 'calendar', 'pomodoro'], hidden: [] });
    setTopbarLayout({ order: ['help', 'theme', 'calendar', 'pomodoro'], hidden: ['help'] });
    addTopbarItem({ id: 'tmp', elementId: 'tmp-btn', label: 'Tmp', icon: 't' });
    expect(getTopbarLayout()).toEqual({ order: ['help', 'theme', 'tmp', 'calendar', 'pomodoro'], hidden: ['help', 'tmp'] });
  });

  test('corrupt stored layouts and a missing storage do not break a write', () => {
    window.localStorage.setItem('nr.topbarLayout', '{');
    expect(() => setTopbarLayout({ order: ['help'], hidden: [] })).not.toThrow();
    window.localStorage.setItem('nr.topbarLayout', '"x"');
    expect(setTopbarLayout({ order: ['help'], hidden: [] }).order).toContain('help');
    expect(setTopbarLayout({ order: ['help'], hidden: [] }, null).order).toContain('help');
  });
});
