# ADR 0011 — Phone sheets show one view at a time, switched from a bottom dock

**Status:** accepted
**Date:** 2026-12
**Scope:** phone layout only (≤ 720 px). Desktop and tablet layouts are unchanged.
Related: #83 and #296 (phone drawer), #277 (sidebar section visibility),
ADR 0010 (front-end plugins are unaffected).

## Context

On a phone the sidebar drawer and the note panel (`#readpane`) are full-height
sheets, but each stacked several sections in one scroll area. In the sidebar:
pins, the notebook tree, Daily Notes, Tags, Collections and Trash. In the note
panel: contents, outgoing links, backlinks, tags, source and frontmatter.

The subsections covered the tree. With Daily Notes, Tags, Collections and Trash
open, the notebook tree, the thing people open the drawer for, was squeezed
to a few rows, and the note panel's table of contents shared its sheet with
four other blocks. The existing fold toggles did not fix this: a folded section
is one more tap target on a small screen, and the fold state is shared with the
desktop layout, where a tidy sidebar can be a cluttered phone.

## Decision

A sheet shows **one view at a time**. A bottom tab bar, the **dock**, switches
between the views. Implementation: `createDock` in `web/lib/sheet-dock.js`,
wired in `web/app.js` (`dockBySheet`), styled in `web/style.css` inside the
phone media query.

- **Sidebar views:** *Notes* (default; pins, multi-select bar, tree tools, the
  tree and its status line, taking the whole sheet), *Daily*, *Tags*,
  *Collections*, *Trash*.
- **Note panel views:** *Contents* (default; the table of contents), *Links*
  (outgoing links and backlinks), *Tags*, *Info* (source and frontmatter). The
  panel is full width on phones.
- **Dock:** 56 px tabs with icon and label, an accent indicator on the top edge
  of the selected tab, bottom padding from `env(safe-area-inset-bottom)`.
  Markup is a `tablist` of `tab` buttons (`aria-selected`, roving `tabindex`);
  Left/Right arrows wrap, Home and End jump to the first and last tab.
- **Availability:** a tab is shown only if its section is not `hidden` (empty)
  and not switched off in Settings → Sidebar. If the active view becomes
  unavailable, the first available one takes over. With fewer than two views
  the bar is hidden. *Notes* is always available. A `MutationObserver` on the
  sections keeps this current without extra calls from `app.js`.
- **Fold state is ignored on phones.** `drawTagsCollapsed`,
  `drawCollectionsCollapsed`, `drawDailyNotesCollapsed` and `drawTrashCollapsed`
  treat a section as open when `isPhone()`; the saved fold state is kept and
  applies again on wider windows. `syncPhoneLayout` redraws them when the width
  crosses the breakpoint.
- **Mechanism:** the dock sets a `dock-off` class on the elements of inactive
  views and `data-dock-view` on the sheet. `dock-off` only has an effect inside
  the phone media query, so the dock exists on every screen size but is inert
  (and its bar hidden) on desktop.

## Alternatives considered

- **Collapsing accordions (one section open at a time).** Cheap, and close to
  the existing fold toggles, but the headers still take height, the open
  section pushes the tree out of view, and the tree still shares the sheet.
- **Segmented control at the top.** Hard to reach on a tall phone; competes with
  the notebook picker and search box already there; thumbs sit at the bottom
  edge.
- **Bottom sheet over the tree.** Keeps the tree visible behind, but a second
  overlay on top of a drawer is awkward to dismiss, scroll and make accessible,
  and while in use it still hides most of the tree.
- **Hamburger submenu (extra entries in the ⋮ More menu or the drawer
  header).** Hides the views; they would not be discoverable and a switch
  would cost two taps instead of one.

## Consequences

- The tree and the table of contents get the whole sheet. Other views are one
  tap away and are never half-visible.
- Phone and desktop differ in structure: a new sidebar section must be added to
  the `views` list in `app.js` or it appears in no view on a phone. Its
  `hidden` / `sidebar-section-off` state must match its availability so its tab
  hides with it.
- A view switch is not remembered across reloads; a sheet opens on its default
  view.
- Phone users cannot see two sections at once (for example Tags and the tree),
  a deliberate trade for space.
- `lib/sheet-dock.js` is a new static asset, listed in `sw.js` `STATIC_ASSETS`
  so the dock works offline.
- Tests: unit `__tests__/unit/sheet-dock.test.js`, browser
  `e2e/mobile-dock.spec.js`.
