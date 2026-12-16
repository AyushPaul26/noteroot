# UI Integration Tests

## Overview

The linking feature has two levels of UI integration tests:

1. **JavaScript unit tests** (`app.test.cjs`) — Test the UI panel building and SPA navigation logic in isolation
2. **Go E2E tests** (`internal/httpapi/notes_test.go`) — Verify the complete backend-to-frontend integration

## Running Tests

### JavaScript Tests

```bash
# Install dependencies (one-time)
cd web && npm install

# Run JS tests
npm test

# Or directly with node
node --test app.test.cjs
```

The JS tests verify:
- `linksPanels()` correctly builds Outgoing/Backlinks panels from JSON data
- Resolved links become `<a class="wikilink" data-path>` anchors
- Unresolved targets become `<span class="wikilink dead">` spans
- SPA click handler respects modifier keys (cmd/ctrl/middle-click)
- Panels are omitted gracefully when index unavailable

### Go E2E Tests

```bash
# Run all httpapi tests (includes UI integration)
go test ./internal/httpapi/

# Run specific UI tests
go test -run TestNote_wikilink ./internal/httpapi/
go test -run TestNote_backlinks ./internal/httpapi/
go test -run TestNote_panel ./internal/httpapi/
```

The Go E2E tests verify:
- **TestNote_linksIntegration** — Complete §7 flow: backlinks/outgoing JSON + HTML rendering
- **TestNote_wikilinkHTMLStructure** — Proper `<a>`/`<span>` structure, CSS classes, data attributes
- **TestNote_backlinksOutgoingJSONShape** — Exact JSON field structure (omitempty, field presence)
- **TestNote_wikilinkSPAAttributes** — data-path extraction, href encoding for paths with special chars
- **TestNote_panelDataConsistency** — HTML and JSON data agree (design §7 requirement)

## Test Coverage

### UI Functions Tested
- ✅ `linksPanels(n)` — Panel fragment building
- ✅ `panel(title, items, makeItem)` — Generic panel structure
- ✅ `noteLink(path, text)` — Anchor creation with proper attributes
- ✅ SPA click handler — Event delegation, modifier key handling

### Integration Points Tested
- ✅ Backend JSON → Frontend panel rendering
- ✅ Wikilink resolution → HTML anchor href
- ✅ Unresolved targets → Dead spans
- ✅ Label/title/target priority in display text
- ✅ Path encoding in hrefs and data-path
- ✅ Graceful degradation when index unavailable
- ✅ Alias resolution in panels
- ✅ Self-links (note linking to itself via alias)

### Design Requirements Verified
- §7: Display and data never disagree ✅
- §8: Middle-click, cmd-click work via real hrefs ✅
- §8: No-JS works (anchors with real hrefs) ✅
- §8: SPA navigation for plain left-click ✅
- Dead links visible, never silent ✅
- Panels omitted when no data ✅

## CI Integration

To add these tests to CI:

```bash
# In Makefile or CI script:
make test-web    # runs web/npm test
make test        # already runs Go tests including UI E2E
```

## Manual Verification

For live browser testing:

```bash
# Start server with test notebook
export NOTEROOT_DATA_DIR=/tmp/nr-test
export NOTEROOT_AUTH_MODE=none
./scripts/new-notebook.sh demo

# Add test notes with wikilinks
curl -X PUT 'http://localhost:8080/n/demo/note?path=alpha.md' \
  -H 'Content-Type: text/markdown' \
  --data-binary $'---\ntitle: Alpha\n---\n[[beta|see beta]]\n'

curl -X PUT 'http://localhost:8080/n/demo/note?path=beta.md' \
  -H 'Content-Type: text/markdown' \
  --data-binary $'---\ntitle: Beta\n---\nBack to [[alpha]].\n'

# Open http://localhost:8080 and verify:
# - Outgoing/Backlinks panels appear below note
# - Clicking wikilink navigates within app (SPA)
# - Middle-click opens in new tab
# - Dead links show as muted dotted text
```

## Test Dependencies

- **jsdom** (^25.0.0) — DOM implementation for Node.js testing
- **node:test** — Built-in Node.js test runner (Node 18+)

## Notes

- JS tests are isolated unit tests (no server required)
- Go E2E tests run full server + index + rendering stack
- Both test suites are independent and can run in parallel
- Manual browser testing still recommended for visual/UX verification


## Workspace UI tests (note/folder CRUD, tree, status bar, themes, layout)

| Layer | Where | Covers |
|---|---|---|
| Unit | `__tests__/unit/{stats,tree,prefs,notes-api,trash,offline-store,offline-policy,plugin-registry,gen-plugins}.test.js` | pure logic in `lib/` (100 % line/function coverage enforced by `jest.config.js`); `plugin-registry` (#179) covers manifest validation (kind, allowed contributions, capabilities), rejection with a logged reason while others still load, duplicate ids, top bar add/remove and that the built-in plugins satisfy the contract; `gen-plugins` (#180) runs `scripts/gen-plugins.mjs` against the plugin directories (index and `sw.js` block content, version changes with plugin content, `--check` fails on stale files, so a forgotten `make plugins` fails the tests); trash includes coercion, wording and expiry helpers; `offline-store` (#150) runs the IndexedDB store against `fake-indexeddb` (schema create/upgrade/unavailable, notes, outbox, quota and other failures, crash-pad import, reopen persistence, and (#158) `countUnsynced` and `clear` per notebook or overall), with a `structuredClone` shim in `__tests__/setup.js`; `offline-policy` (#158) covers deny/423 detection, the in-memory exclusion list (folder prefixes, reasons, `observeResponse`), `storeFetchedNote` (nothing stored for a denied response, clean copy evicted, dirty kept), unsynced counts and wording, `confirmDiscard` and `clearScope`/`clearAll` against the real store; `notes-api` also checks that responses feed the exclusion list. `offline-writes` and `exclusion-sync` (#151) cover queueing, coalescing, fail-closed protection, local reads, superseding by an online save and the cross-tab exclusion sharing (100 % coverage); `notes-api` covers `saveNote` offline and on a network error, the unchanged online headers and 412, and `getSource` preferring a local edit. Integration `__tests__/integration/offline-editing.test.js` edits a note offline in app.js (queued state, one coalesced op, banner on reopen, locked notebook refused, settings write still refused); the Playwright flow is in `e2e/offline.spec.js`. Integration `__tests__/integration/offline-privacy.test.js` runs app.js against `fake-indexeddb`: sign-out and notebook lock and delete warn about unsynced changes (declining stops the action), clear only the right records, and a locked notebook from the list is refused for offline editing |
| Unit (labels) | `__tests__/unit/settings-labels.test.js` | (#182, ADR 0010) parses `index.html`: Plugins and Integrations are separate Settings sections; the Plugins section has the subheadings *Front-end plugins* and *Server-side (Lua) plugins* in that order, with the per-notebook toggle list under the first and the Lua list under the second; its intro points at Integrations; the Integrations intro says they are not plugins and no integration row says "plugin"; no *Reload Lua plugins* label and no UI string in `app.js` calls a Lua plugin just a "Lua plugin" |
| jsdom integration | `__tests__/integration/{dialog,tree-view}.test.js` | dialogs, context menu, tree rendering and callbacks |
| App integration | `__tests__/integration/app-ui.test.js` | the real `index.html` + `app.js` against an in-memory fake of the HTTP API: tree, collapse, decorations, CRUD through dialogs, trash restore, status bar, theme, placement, phone drawer, trash retention |
| Browser E2E | `e2e/ui-notes.spec.js` | the built binary in Chromium: CRUD, status bar (plain and Vim), persistence across reload, theme vs OS preference, left/right/hidden placement, 375 px phone drawer, folder API safety and CSRF |
| Browser E2E (encryption) | `e2e/encryption.spec.js` | encryption at rest against the built binary (port 18710, own temp data dir, serial): password validation, enable, plaintext absent on disk (notes and an attachment; `.git` objects excluded as compressed), password never in URL/console/storage/DOM/server log, lock and `423 encryption_locked` on read/write, wrong/right password, restart means locked, distinct from content lock, decrypt, offline `noteroot decrypt`, wrong-attempt throttle (429). |
| Browser E2E (encryption, conversion) | `e2e/encryption-conversion.spec.js` | E10 and E11 (#184) against the built binary (port 18740, own temp data dir, serial): a notebook seeded with 1500 notes so the conversion runs for seconds. E10: a save during the run is refused (423 with Retry-After, nothing on disk), works after. E11: server killed mid-run, restarted locked with an unfinished run; Resume… refuses a wrong password, the right one finishes with every note and attachment present once and no name or content readable on disk. No fixed sleeps; fails with a message if the conversion finishes before the test can act |
| Browser E2E (keyboard focus) | `e2e/keyboard-focus.spec.js` | `Tab` note ↔ sidebar switch and sidebar arrow-key navigation against the built binary (port 18720); unit coverage in `__tests__/unit/sidebar-nav.test.js`, app wiring in `app-ui.test.js` |
| Browser E2E (scratchpad) | `e2e/scratchpad.spec.js` | scratchpad new-note flow against the built binary (port 18730): nothing written until Save, Save-as dialog, leave prompt, crash-pad restore; unit coverage in `__tests__/unit/scratchpad.test.js`, app wiring in `app-ui.test.js` |
| Unit (sheet dock) | `__tests__/unit/sheet-dock.test.js` | `createDock` (ADR 0011): default view, tablist semantics, selection and `onSelect`, tab availability from hidden / Settings-off sections, fallback when the active view goes away, bar hidden below two views, arrow/Home/End keys, `destroy` |
| Browser E2E (phone dock) | `e2e/mobile-dock.spec.js` | phone sheets against the built binary (port 18670, own temp data dir; 390 px): the tree owns the sidebar sheet with the sections on the dock, Tags as a full view and back to Notes, arrow-key tab navigation, no dock on desktop (1280 px), note panel views Contents/Links/Tags/Info; setting `DOCK_SHOTS` is for saving screenshots |
| Unit (conflicts) | `__tests__/unit/conflicts.test.js` | (#154) copy naming, the resolution API (confirmation, `remoteSha` guard, `nr:conflicts-changed`) |
| Unit (sync engine) | `__tests__/unit/{sync-engine,sync-lock}.test.js`, `__tests__/mocks/fake-tabs.js` | (#153) `sync-engine`: ordered replay with removal only after success, backoff and jitter with an injected clock/random, `Retry-After`, per-note holding back, the sign-in pause and `resume()`, 412 settled as a conflict entry (#154: copy, store entry, op removed), in-flight recovery with the same key, stop/clear mid-run, state and `subscribe`, log contents (no content, paths, slugs), and several tabs with a fake `navigator.locks` and BroadcastChannel hub (one replays, the others observe, takeover after a crashed leader, pause/sign-in shared); `sync-lock`: Web Locks queueing, election with a dead leader, local mode. It also covers key reuse (422 rotates the opId once, a second one fails), `stop()` waiting and `restart()` after a scoped clear, the account guard (`account-mismatch`, resume from needs-sign-in, `claimOwner`, the owner replaced when nothing is unsynced) and an unreadable session (parked: backoff timer, online event, never sends, never drops). `offline-writes` covers the opId rotation when coalescing into an already tried update, a coalesce whose op finished meanwhile, and the account guard (claim, silent replace, typed refusal); `offline-store` the owner record and `claimAccount` (one transaction over five stores, an edit queued by a second store instance around the claim is never wiped), the engine and `offline-writes` call the injected `onAccountReplaced` only on a replace (markers reset), and the integration test asserts `noteroot-offline-v1` is deleted on a replace. `fake-tabs.js` also holds the manual clock and an in-memory store. `notes-api` covers `replayUpdate` (same headers as `saveNote` plus the key, login walls) and `offline-store` covers `completeUpdate`. Integration `__tests__/integration/offline-sync.test.js` runs app.js against `fake-indexeddb`: queued edit replayed on reconnect with `Idempotency-Key`/`If-Match`, HTML answer pauses then resumes, 412 conflict, and a session that changes user (B after A with nothing queued edits offline and is replayed as B; with A's unsynced edit stored nothing is sent as B, the dialog names A, Discard clears the store and `noteroot-offline-v1`, Keep leaves it unsent and B's offline edit is refused, and A signing in again resumes); `e2e/offline.spec.js` covers the same against the real server |
| Unit (service worker) | `__tests__/unit/{sw,sw-update}.test.js` | (#160) `sw`: precache list incl. dynamically imported offline modules, install does not skipWaiting, SKIP_WAITING message, IndexedDB tripwire during install/activate, POST/PUT/PATCH/DELETE never intercepted, redirected/HTML answers not stored and the cached note still served offline; `sw-update`: waiting worker activation vs running replay (sync and async predicate, and a two-tab case with the real engine and a fake `navigator.locks`: the idle tab's waiting worker stays put while the other tab replays), `nr:update-waiting`/`nr:replay-finished`, takeover banner, dismiss, reload-loop guard |
| Browser E2E (PWA) | `e2e/pwa.spec.js` | installable shell against the built binary; (#160) a second worker version (a second script URL in the same scope) takes over, shows the reload notice and does not reload by itself; the precache holds the shell, `/plugins/index.js` and the plugin files, and (#180) an enabled plugin loads and mounts with the network off after one online visit |
| Vim editor integration | `__tests__/integration/vim-editor.test.js` | ResizeObserver‑based canvas resize, syncSize, watchSize, close, and DPR-aware backing store |

```bash
make build
cd web
node --experimental-vm-modules ../node_modules/.bin/jest --config jest.config.js --coverage
npx playwright test --config playwright.config.js e2e/ui-notes.spec.js
npx playwright test --config playwright.config.js e2e/encryption.spec.js
npx playwright test --config playwright.config.js e2e/keyboard-focus.spec.js
npx playwright test --config playwright.config.js e2e/scratchpad.spec.js
npx playwright test --config playwright.config.js e2e/mobile-dock.spec.js
```

Go side: `go test ./internal/vault ./internal/state ./internal/httpapi -run 'Mkdir|RenameDir|IsDir|RenameIdentityPrefix|Folder'`.
