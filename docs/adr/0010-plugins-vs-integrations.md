# ADR 0010 — Plugins vs integrations, and the front-end plugin model

**Status:** accepted (design; implementation in #179-#183; the contract and
registry of #179 and the plugin layout and precache of #180 are implemented). Decisions 1, 3, 4
and 5 rest on the assumptions of #177 and await owner confirmation.
**Date:** 2026-12
**Issue:** #178. Umbrella: #177. Implementation: #179, #180, #181, #182,
#183.
Builds on ADR 0007 (S3 is an integration, not a plugin). Related: #148 and
#160 (offline editing, service worker updates), #130 (Content-Security-Policy),
#67, #68, #69, #73 (the existing plugin and integration work), #168 and #165
(top bar plugin buttons and registry), #176 (Lua plugin list defect, fixed).

The ticket text calls this "ADR 0006"; that number is taken (opaque names on
disk), so this record uses the next free number, 0010 (ADR 0009 took the
number the offline tickets called "ADR 0005").

## Context

The word "integration" and the word "plugin" each cover several different
things today, and the two overlap.

What exists in the code:

- **Front-end plugins** (#67): `calendar`, `pomodoro` and `html-renderer` in
  `web/lib/plugins/<id>.js` (moved to `web/plugins/<id>/plugin.js` by #180). Each is a plain object `{id, name, description,
  init(slug), destroy()}` (`web/lib/ui-plugins.js`). Before #179 they were
  listed in a hard-coded `UI_PLUGIN_REGISTRY` in `web/app.js`; they now carry
  manifests and register into the registry (see below). They are enabled per notebook in
  `localStorage` (`noteroot_uiplugins_<slug>`), with per-user preferences in
  `noteroot_uipluginprefs`. Each mounts its own DOM; Calendar and Pomodoro also
  have a top bar button (`#cal-toggle`, `#pomo-toggle`), the HTML renderer has
  none. #168 added a `plugin` field to
  `TOPBAR_ITEMS` in `web/lib/prefs.js` so the top bar knew which entries
  belonged to a plugin; #179 removed it. Before #180 the service worker listed the three files by hand
  (`web/sw.js`, `STATIC_ASSETS`).
- **Server-side (Lua) plugins** (#68): `internal/plugins`. A directory
  `.notebook/plugins/<dir>/` with `plugin.toml` (`name`, `version`,
  `description`, `entry`, `permissions`, `enabled`) and `plugin.lua`. One
  sandboxed Lua VM per plugin, timeout bounded, circuit breaker, read only by
  default; every capability call (`note.read`, `note.write`, `kv.*`, `on`,
  `register_command`) is checked at call time against the declared
  permissions, which use the same `resource:action[:qualifier]` grammar as API
  tokens.
- **Webhook integrations** (#69): `internal/integrations`. Outbound webhooks
  (a URL that receives signed event JSON) and inbound HMAC webhooks (an
  external service writes a note), configured by `.toml` files under
  `.notebook/`; HMAC secrets live in `platform.db`, set over the API
  (`/n/{slug}/integrations/...`).
- **Service integrations** configured by server settings and exposed under
  `/api/v1/integrations/*` (`internal/httpapi/proxy_integrations.go`):
  Karakeep, Slink and S3 (status, tests, probe, archive and upload proxies).
- **Settings** (`web/index.html`): an "Integrations" section and a "Plugins"
  section. The Plugins section already has a "Front-end plugins" subheading
  and a "Lua plugins" subheading, and the Lua list is loaded by
  `web/lib/lua-plugins.js`.

Why the two are conflated: "integrations" is used for webhooks, for
Karakeep/Slink/S3 proxies and, loosely, for anything that talks to another
system, including Lua plugins, which can run on events and write notes. "Plugin"
is used for browser widgets and for Lua scripts. Nothing in the docs or the UI
says which is which, "widget" is used as if it were a type, and the front-end
plugins have no manifest, so a plugin cannot even say that it needs a server
integration.

## Decision

### Terms

| Term | Definition | Examples |
|---|---|---|
| **Front-end plugin** | An optional extension of the application, mostly front-end, with a manifest and a lifecycle. Enabled per notebook, not part of the core UI. It may declare that it needs a server integration. | Calendar, Pomodoro, HTML renderer |
| **Server-side (Lua) plugin** | A sandboxed Lua extension that runs in the server, per notebook. The server side of the plugin family. Unchanged by this ADR. | A directory with `plugin.toml` and `plugin.lua` under `.notebook/plugins/` |
| **Integration** | A backend, server-configured connection with an external service. Not an extension of the UI. | Outbound and inbound webhooks, Karakeep, Slink, S3 |
| **Widget** | An informal word only. Not a type, not used in manifests, docs or labels as a category. | (a Pomodoro timer is a front-end plugin that contributes a floating widget) |
| **Core UI** | Status bar, sidebar sections (Daily Notes, Tags, Trash), note panel, network indicator, Karakeep bookmarks manager, image lightbox and similar. Not a plugin, permanently out of scope. | |

A plugin is internal and mostly front-end; an integration is a backend
connection configured by the server. A plugin may use an integration (for
example a future plugin that shows Karakeep bookmarks would declare that it
needs the Karakeep integration); an integration is never a plugin.

### Decisions on the open questions of #177

1. **Server-side (Lua) plugins are plugins**, the server-side kind. They are
   called "server-side (Lua) plugins" and are labelled separately from
   front-end plugins in Settings. They are not renamed "server extensions".
   `.notebook/plugins/<dir>/plugin.toml` and the Lua API do not change.
2. **Core UI is permanently out of scope** (owner decision, #177): not
   "later". Sidebar sections and status-bar fields are not contribution types.
3. **Scope of v1: only plugins shipped with the app**, optional and enabled per
   notebook. Third-party or user-installed front-end plugins are out of scope
   for 0.4.0. The contract must not rule out loading by path later (the CSP
   forbids remote or eval code, see below).
4. **`/api/v1/integrations/*` is not renamed.** Only labels and docs change. A
   rename later keeps the old routes as aliases.
5. **Milestone 0.4.0** (#177 assumption; see open questions).

### Front-end plugin contract and registry (#179)

**Implemented in #179** (`web/lib/plugin-registry.js`). Plugins register into
a registry instead of the hard-coded array: `createRegistry({log, topbar:
{add, remove}, onChange})` returns `register`, `unregister`, `get`, `list` and
`pluginForTopbarItem`; `validateManifest` returns the reason a manifest is
invalid, or null. An invalid manifest is rejected, the reason is logged (plugin
id and reason only, no secrets), and other plugins still load. A duplicate
plugin id or top bar item id is rejected the same way. Unregistering a plugin
removes its top bar item and its Settings row (`stopUiPlugin` in
`web/lib/ui-plugins.js` stops it if running); other items keep their saved
order. `UI_PLUGIN_REGISTRY` and the `plugin` field in `TOPBAR_ITEMS` are
gone: `TOPBAR_ITEMS` in `web/lib/prefs.js` is a live array holding the core
items (theme, help) plus the items of the plugins registered at the moment
(`addTopbarItem` / `removeTopbarItem`), and plugin top bar items come from the
contract. The #168 behaviour is kept (registered only while enabled, hidden
stays hidden, phone Plugins menu lists only enabled, non-hidden plugins).
Calendar, Pomodoro and the HTML renderer carry manifests; moving their files
to `web/plugins/<id>/` is #180/#181 (the move is done, see below).

### Plugins live in `web/plugins/<id>/` and are precached (#180)

**Implemented in #180.** Each plugin has its own directory
`web/plugins/<id>/plugin.js` whose default export is the plugin object
(manifest and code). The service worker's precache list is built from these
directories, with no hand-edited plugin entries in `web/sw.js`. A changed
plugin file produces a new cache version and the old entries are removed.
Plugins load offline after a first online visit.

**Decision: two generated files, committed.** `node scripts/gen-plugins.mjs`
(`make plugins`) scans `web/plugins/*/plugin.js` and writes:

- `web/plugins/index.js`, `UI_PLUGINS`, the list `app.js` imports and registers;
- the block between the `generated:plugins` markers in `web/sw.js`:
  `PLUGIN_ASSETS` (the precached plugin files) and `PLUGIN_VERSION`, an 8-hex
  hash of the plugin file contents. `STATIC_CACHE` is
  `noteroot-static-v5-${PLUGIN_VERSION}`, so a changed plugin file gives a new
  cache name and `activate` deletes the old caches.

Reasons: the service worker cannot import the registry or list a directory at
run time, and a static file server has no listing, so the list must exist as
text before the worker is served; committing the output keeps the app
buildable and testable without a build step. `--check` writes nothing and
exits 1 when either file is stale; a jest test
(`web/__tests__/unit/gen-plugins.test.js`) runs it so a forgotten
`make plugins` fails the tests. Limit: files that are not plugins still rely
on the manual `v4` bump in `sw.js`; only plugin files are versioned
automatically. Plugin files are same-origin module files, with no inline or
remote script (CSP).

### Built-ins migrate onto the contract (#181)

Calendar, Pomodoro and the HTML renderer move to `web/plugins/<id>/` with a
manifest, with no behaviour change: the storage keys `noteroot_uiplugins_<slug>`
and `noteroot_uipluginprefs` stay, a Pomodoro whose button is hidden keeps
counting, existing tests pass unchanged except imports.

### Settings and UI labels (#182)

Settings already has a "Front-end plugins" subheading (`web/index.html`);
#182 makes its rows come from the registry (per-notebook toggles for
Calendar, Pomodoro and the HTML renderer), keeps it separate from server-side (Lua)
plugins and from Integrations. Karakeep, Slink, S3 and webhook settings are
labelled as integrations, never as plugins. No behaviour change.

**Implemented in #182** (labels only, `web/index.html`, `web/app.js`). The
Plugins section has an intro pointing at Integrations and the subheadings
"Front-end plugins" and "Server-side (Lua) plugins"; the button reads "Reload
server-side plugins" (was "Reload Lua plugins"); the Integrations intro says
integrations are connections to external services, configured on the server,
and are not plugins; toasts and empty states in `app.js` say "server-side (Lua)
plugins". The integration routes are not renamed (Decision 4), so there are no
aliases. Test: `web/__tests__/unit/settings-labels.test.js`.

### Documentation (#183)

**Implemented in #183.** README, `docs/ui-guide.md`, `docs/architecture.md`,
`docs/api.md` and the in-app help (section "Plugins & integrations",
`web/lib/help.js`) use these terms; [`docs/writing-a-plugin.md`](../writing-a-plugin.md)
explains manifest, lifecycle, contributions, capabilities and precache.

## Contract surface

Fields are those named in #177 and #179. Anything not named there is an open
question below, not a decision.

### Manifest

| Field | Meaning |
|---|---|
| `id` | Stable identifier; also the key under `noteroot_uiplugins_<slug>` and `noteroot_uipluginprefs`, and the directory name `web/plugins/<id>/` (mirrors the Lua rule that the manifest name matches its directory, `internal/plugins/manifest.go`) |
| `name`, `description` | Shown in Settings |
| `kind` | Decided in #179: `'ui'` is the only value. New kinds are added when a need appears |
| `contributes` | Decided in #179: only `topbarItem {id, elementId, label, icon}`, `panel {id}`, `floatingWidget {id}`; required, may be empty. Anything else (sidebar section, status-bar field, ...) is rejected with a logged reason |
| `capabilities` | Optional. Decided in #179: `{integration?: string}`, the name of the server integration the plugin needs, and nothing more. It is a name only: the host does not yet act on it (see open points) |

### Lifecycle

- `init(slug)`: called when the plugin is enabled for the open notebook;
  returns a handle (today a handle with `destroy`, `ui-plugins.js`).
- `destroy()` (optional in the manifest): called when it is disabled or the notebook is switched; the
  plugin removes its DOM and listeners.
- A preferences hook: preferences stay in `noteroot_uipluginprefs` (user
  level, follow the user across notebooks). Exact signature: open question.
- Enablement stays per notebook under the existing key. A failure in `init` or
  `destroy` is logged and does not stop other plugins (as `syncUiPlugins` does
  today).

### Isolation and security

- **CSP (#130).** The server sets `script-src 'self' 'wasm-unsafe-eval'
  https://cdn.jsdelivr.net`, `style-src 'self'`, no `unsafe-inline`
  (`internal/httpapi/middleware.go`). Plugin code therefore ships as
  same-origin module files under `web/plugins/<id>/`; no inline script, no
  `eval`, no remote code is needed or allowed.
- **Honest limit.** A front-end plugin runs in the page, in the same origin as
  the application. The browser gives no per-plugin boundary, so capability
  declarations are not a sandbox against hostile code. In v1 this is
  acceptable because only plugins shipped with the app (reviewed with it) are
  loaded. The server-side (Lua) runtime is different: it is a real sandbox
  with call-time permission checks.
- **Network and storage.** Plugins are expected to reach the server only
  through the application's own authenticated API and to keep browser state
  only under the keys above. How "no network or storage access beyond declared
  capabilities" is enforced in the page (host-provided API only, review,
  lint rule, or not enforced in v1) is an open question; it is not decided
  here.
- **Server integrations.** A plugin that needs one declares it; it uses the
  integration through its existing `/api/v1/integrations/*` route and server
  configuration. It never holds integration secrets (webhook HMAC secrets stay
  in `platform.db`).

### Offline compatibility

- **#148 / #160.** Plugin files must be in the precache so the shell boots and
  plugins load offline. `cache.addAll` in `web/sw.js` is all-or-nothing, so a
  missing plugin file breaks install for every file; the generated list
  removes that hand-edit risk. Before #180 `STATIC_CACHE` was a fixed name
  and static files are cache-first, so a changed plugin file needs a cache
  version change to be picked up. Since #180 the cache name carries a hash of
  the plugin files (`noteroot-static-v5-<hash>`); it must stay compatible with
  #160 (safe module upgrades).
- Plugins must not write notes or call the API in a way that bypasses the
  offline layer that #148 defines for the core.

## Alternatives considered

- **Keep one word ("plugins") for everything, including webhooks and S3.**
  Rejected: integrations are server-configured connections with external
  services and have no UI lifecycle; plugins are extensions with one.
- **Rename Lua plugins to "server extensions".** Rejected: they already are
  plugins (manifest, permissions, lifecycle) and renaming would touch
  `plugin.toml`, docs and users' habits for no functional gain.
- **Rename `/api/v1/integrations/*` (for example to `/api/v1/services/*`).**
  Rejected for 0.4.0: the routes are correctly named, and the confusion lives
  in labels and docs. A later rename keeps aliases.
- **Keep the hard-coded array and fix only the labels.** Rejected: the
  `plugin` field workaround in `TOPBAR_ITEMS` and the hand-edited precache
  list are the symptoms; a new plugin would again touch `app.js`, `prefs.js`
  and `sw.js`.
- **Open the contract to sidebar sections and status-bar fields.** Rejected
  by the owner: core UI.
- **Load third-party plugins now.** Rejected for v1: no isolation boundary in
  the page and the CSP forbids remote code; revisit after the contract has
  proven itself.

## Consequences

- Adding a shipped plugin is a new `web/plugins/<id>/plugin.js` plus
  `make plugins`; `app.js`, `prefs.js` and `sw.js` are not edited by hand.
- The vocabulary is fixed and can be checked in docs and labels (#183 acceptance).
- Settings groups follow the terms; existing storage keys and API routes keep
  working, so there is no data migration.
- `make plugins` feeds the precache list and the cache version from the plugin
  files (#180); the generated files are committed and checked by a test.
- The capability declaration is documentation plus host gating, not a security
  boundary, until user-installed plugins are designed.
- Lua plugins and webhook integrations are untouched.

## Mapping to the sub-tasks

| Ticket | Delivers | Section of this ADR |
|---|---|---|
| #178 | This ADR | whole document |
| #179 | Contract and dynamic registry; removal of `UI_PLUGIN_REGISTRY` and the `TOPBAR_ITEMS.plugin` field | Front-end plugin contract and registry; Contract surface (manifest, lifecycle) |
| #180 | `web/plugins/<id>/` layout; precache from the registered list; cache versioning | Plugins live in `web/plugins/<id>/`; Offline compatibility; CSP |
| #181 | Calendar, Pomodoro, HTML renderer on the contract, no behaviour change | Built-ins migrate onto the contract; Lifecycle |
| #182 | Settings "Front-end plugins" subsection; plugin vs integration labels; Lua placement; route aliases only if renamed | Terms; Decisions 1 and 4; Settings and UI labels |
| #183 | Docs and "write a front-end plugin" | Documentation; whole Contract surface |

## Open points

Not settled by the tickets or visible in the code; to be decided in #179 or
by the owner, not assumed here.

- Decisions 1, 3, 4 and 5 are the "assumed" answers of #177. The owner
  clarifications confirm the core UI exclusion and the wording; confirmation
  of the Lua naming, v1 scope, no route rename and milestone 0.4.0 is not
  recorded in the tickets.
- Whether a manifest carries a `version` (the Lua manifest does; #179 does not
  list it), and any `kind` other than `'ui'`. (`kind='ui'` is decided in #179.)
- Any capability beyond `integration` (names, and whether it reuses the
  `resource:action[:qualifier]` grammar of Lua permissions and API tokens),
  and what the host does with a declared capability. `capabilities.integration`
  is recorded as a name only; the host does not validate it against the
  configured integrations.
- What happens when the named integration is not configured (plugin hidden,
  disabled with a message, or loaded anyway).
- Enforcement of "no network or storage access beyond declared capabilities"
  in the page.
- The signature of the preferences hook.
- How the precache list is generated (build step, server-listed manifest, or a
  generated file) and how the cache version is derived; interplay with #160.
- Whether a plugin's contributions are rendered by the host from the manifest
  or mounted by the plugin in `init`.
- The `script-src` of the CSP currently allows `https://cdn.jsdelivr.net`;
  whether plugin code may ever rely on it (assumed no) is not decided.
- User-installed plugins and the isolation they would need (deferred, no
  target version).
- Whether a front-end plugin may call a server-side (Lua) plugin command.
- Defect #176 (Lua plugin list shows broken plugins as disabled) was fixed
  separately; the ADR does not depend on it.
