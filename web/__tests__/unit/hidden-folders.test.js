import { parseHiddenFolders, withoutHiddenFolders } from '../../lib/tree.js';
import { getSetting, setSetting, resetPreferences } from '../../lib/prefs.js';

const t = () => ({ isDir: true, children: [
  { name: 'Resources', path: 'Resources', isDir: true, children: [{ name: 'a.md', path: 'Resources/a.md' }] },
  { name: 'work', path: 'work', isDir: true, children: [
    { name: 'drafts', path: 'work/drafts', isDir: true, children: [] },
    { name: 'drafts', path: 'work/drafts.md' },
  ] },
] });

describe('hidden folders (#302)', () => {
  test('parse trims, lower-cases and drops blanks', () => {
    expect(parseHiddenFolders(' Resources, drafts ,, ')).toEqual(['resources', 'drafts']);
    expect(parseHiddenFolders('')).toEqual([]);
    expect(parseHiddenFolders(null)).toEqual([]);
  });

  test('hides folders at any depth, case-insensitively, never notes', () => {
    const out = withoutHiddenFolders(t(), ['resources', 'drafts']);
    expect(out.children.map((c) => c.path)).toEqual(['work']);
    expect(out.children[0].children.map((c) => c.path)).toEqual(['work/drafts.md']);
  });

  test('a folder holding a kept (open) path stays visible', () => {
    const out = withoutHiddenFolders(t(), ['resources', 'drafts'], ['Resources/a.md', null]);
    expect(out.children.map((c) => c.path)).toEqual(['Resources', 'work']);
  });

  test('resetting preferences restores the default list', () => {
    setSetting('hiddenFolders', 'work');
    resetPreferences();
    expect(getSetting('hiddenFolders')).toBe('resources, drafts');
  });

  test('empty list returns the tree untouched; input is not mutated', () => {
    const tree = t();
    expect(withoutHiddenFolders(tree, [])).toBe(tree);
    withoutHiddenFolders(tree, ['work']);
    expect(tree.children).toHaveLength(2);
  });

  test('setting defaults to resources, drafts; empty is a valid saved value', () => {
    expect(getSetting('hiddenFolders')).toBe('resources, drafts');
    setSetting('hiddenFolders', '  ');
    expect(getSetting('hiddenFolders')).toBe('');
    setSetting('hiddenFolders', ' a, b ');
    expect(getSetting('hiddenFolders')).toBe('a, b');
  });
});
