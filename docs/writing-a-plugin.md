# Writing a front-end plugin

This guide is for developers adding a front-end plugin to noteroot (#183,
[ADR 0010](adr/0010-plugins-vs-integrations.md)). It covers only front-end
plugins: optional extensions that run in the browser, are enabled per notebook
and are not part of the core UI.

Two things that are *not* front-end plugins:

- **Server-side (Lua) plugins** run in the server, live in
  `.notebook/plugins/<dir>/` (`plugin.toml` and `plugin.lua`) and have their own
  sandbox and permissions. They are a different kind of plugin; see
  [architecture](architecture.md#plugins-vs-integrations).
- **Integrations** (webhooks, Karakeep, Slink, S3) are server-configured
  connections with external services. They are never plugins. A plugin can
  *need* one (see `capabilities`), it cannot *be* one.

"Widget" is an informal word only. A Pomodoro timer is a front-end plugin that
contributes a floating widget; there is no widget type.

In v1 only plugins shipped with the app are supported. Third-party or
user-installed plugins are out of scope: plugin code is loaded as a same-origin
module file from the build, never from a URL the user supplies.

## The manifest

A plugin is a plain object, the default export of `web/plugins/<id>/plugin.js`.
The registry (`web/lib/plugin-registry.js`, `validateManifest`) checks it when
the app starts.

| Field | Required | Rule |
|---|---|---|
| `id` | yes | Lowercase letters, digits and dashes, starting with a letter (`/^[a-z][a-z0-9-]*$/`). It must equal the directory name `web/plugins/<id>/`, and it is the key under which state is stored. Unique. |
| `name` | yes | Non-empty text shown in Settings → Plugins. |
| `description` | yes | Non-empty text shown in Settings → Plugins. |
| `kind` | yes | `'ui'`, the only value today. |
| `contributes` | yes | An object, empty (`{}`) if the plugin contributes nothing. See below. |
| `capabilities` | no | `{integration: name}`, the server integration the plugin needs. |
| `init(slug)` | yes | A function, see [Lifecycle](#lifecycle). |
| `destroy()` | no | A function, see [Lifecycle](#lifecycle). |

### `contributes`

Only three contribution types exist, and each is an object:

| Key | Shape | Meaning |
|---|---|---|
| `topbarItem` | `{id, elementId, label, icon}` (all four non-empty text) | A top bar button. `id` is the item id in the top bar layout (unique across plugins and core items); `elementId` is the DOM id of the button the plugin mounts; `label` and `icon` are shown in Settings → Top bar and the phone ⋮ menu. |
| `panel` | `{id}` | The plugin shows a panel. |
| `floatingWidget` | `{id}` | The plugin shows a floating window (Calendar and Pomodoro do). |

The registry uses `topbarItem` to put the item into the top bar layout while
the plugin is registered. `panel` and `floatingWidget` are declarations; the
plugin mounts its own DOM in `init` (including the button for a `topbarItem`).

**Sidebar sections and status bar fields are core UI**, not contributions. A
manifest that names them, or any other key, is rejected: the reason is logged
(plugin id and reason only) and the other plugins still load. A duplicate
plugin id, or a top bar item id that is already in use, is rejected the same
way.

### `capabilities`

```js
capabilities: { integration: "karakeep" }
```

The name of the server integration the plugin needs. It is **documentation plus
host gating, not a sandbox**: a front-end plugin runs in the page, in the same
origin as the app, and the browser gives no per-plugin boundary. That is
acceptable because only plugins shipped with (and reviewed with) the app are
loaded. Today the registry only checks that the value is a name; it does not
yet check the named integration against the configured ones, and what a plugin
does when it is not configured is not decided (ADR 0010, open points). A plugin
must never hold integration secrets: it uses the integration through its
existing `/api/v1/integrations/*` route and the server configuration.

## Lifecycle

- **`init(slug)`** is called when the plugin is enabled for the open notebook
  (on opening or switching a notebook, and when the user turns it on in
  Settings → Plugins). It may be async. It returns a handle, an object with an
  optional `destroy()`; return nothing if there is nothing to clean up.
- **`destroy()`** (on the plugin object, optional) and the handle's `destroy()`
  are called when the plugin is disabled, the notebook is switched or the plugin
  is unregistered. The host calls the handle's `destroy`. Remove your DOM and
  listeners there.
- **Failures are isolated.** An exception in `init` or `destroy` is logged
  (`[ui-plugin] <id> init failed`) and does not stop other plugins.
- **Enablement is per notebook**, in `localStorage` under
  `noteroot_uiplugins_<slug>`, and is off until the user switches the plugin on
  in Settings → Plugins. Do not write this key yourself.
- **Preferences are per user**, not per notebook, under `noteroot_uipluginprefs`
  (one object keyed by plugin id). Use `getUiPluginPrefs(id)` (always returns an
  object; `{}` when missing or corrupt, so spread your defaults over it) and
  `setUiPluginPrefs(id, prefs)` (replaces your plugin's preferences, leaves other
  plugins' alone), both from `web/lib/ui-plugins.js`. Keep other browser state
  under these keys; do not invent new ones.

## Step by step

1. **Create the plugin.** Add `web/plugins/<id>/plugin.js` with a manifest and a
   default export. Use a directory name equal to `id`.
2. **Generate the lists.** Run:

   ```sh
   make plugins    # node scripts/gen-plugins.mjs
   ```

   It scans `web/plugins/*/plugin.js` and writes two files, both committed:

   - `web/plugins/index.js`: `UI_PLUGINS`, the list `app.js` registers;
   - the block between the `generated:plugins` markers in `web/sw.js`:
     `PLUGIN_ASSETS` (the plugin files to precache) and `PLUGIN_VERSION`, an
     8-hex hash of the plugin file contents. `STATIC_CACHE` is
     `noteroot-static-v8-${PLUGIN_VERSION}`, so a changed plugin file gets a new
     cache name and the old caches are deleted when the new service worker
     activates.

   Never edit those two generated parts by hand, and do not edit `app.js`,
   `prefs.js` or `sw.js` to add a plugin. `node scripts/gen-plugins.mjs --check`
   writes nothing and exits 1 when they are stale; a jest test
   (`web/__tests__/unit/gen-plugins.test.js`) runs it, so a forgotten
   `make plugins` fails the tests.
3. **Rebuild.** `web/` is embedded in the Go binary (`web/embed.go`, `go:embed`
   includes `plugins`), so rebuild the server (for example `make build`, or
   restart `go run`) to serve the new files.
4. **It registers.** On load `app.js` registers every plugin in `UI_PLUGINS`
   into the registry. A valid plugin appears as a row in Settings → Plugins →
   *Front-end plugins* with a per-notebook toggle, and its top bar item (if any)
   joins Settings → Top bar once it is enabled. A rejected manifest is not
   listed; look for `[plugin-registry] manifest rejected` in the browser console.
5. **It is precached.** Its file is in the service worker's precache list, so it
   is available offline after the first online visit.

## Offline behaviour

- A plugin's files are in the precache (`PLUGIN_ASSETS`), so the shell and all
  plugins load with no connection after one online visit. `cache.addAll` is
  all-or-nothing: a listed file that does not exist breaks the install of the
  whole static cache, which is why the list is generated from the directories
  and not typed by hand.
- Static files are cache-first. Without a new cache name a changed file would
  never be picked up; that is what the content hash in `PLUGIN_VERSION` is for.
  Only plugin files are versioned automatically: other static files still rely
  on the manual `v4` bump in `sw.js`.
- The app is read-only offline. A plugin must not write notes, or call the API
  in a way that bypasses the application's own offline layer. Reach the server
  only through the app's authenticated API.

## Content-Security-Policy

The server sends `script-src 'self' 'wasm-unsafe-eval' https://cdn.jsdelivr.net`
and `style-src 'self'`, with no `unsafe-inline` (`internal/httpapi/middleware.go`).
So a plugin:

- ships as same-origin module files under `web/plugins/<id>/`;
- uses no inline `<script>`, no inline event handler attributes (`onclick=`),
  no `eval` / `new Function`, and no remote script. Do not rely on the CDN
  allowance;
- uses no inline `style` attributes or `<style>` elements for look and feel:
  put its CSS in `web/style.css` and toggle classes. Setting individual
  properties through the DOM (`el.style.left = ...`) is allowed, as the Calendar
  does when it is dragged.

## A minimal complete example

`web/plugins/hello/plugin.js`: a top bar button that toggles a small floating
note, with a preference that is remembered.

```js
import { getUiPluginPrefs, setUiPluginPrefs } from "/lib/ui-plugins.js";

export const helloPlugin = {
  id: "hello",
  name: "Hello",
  description: "Shows a small floating greeting you can toggle from the top bar.",
  kind: "ui",
  contributes: {
    topbarItem: { id: "hello", elementId: "hello-toggle", label: "Hello", icon: "👋" },
    floatingWidget: { id: "hello" },
  },

  init(slug) {
    const prefs = { open: false, ...getUiPluginPrefs("hello") };

    const box = document.createElement("div");
    box.id = "hello-widget";
    box.className = "cal-widget"; // reuse an existing class; add your own CSS to style.css
    box.hidden = !prefs.open;
    box.textContent = `Hello from ${slug}`;
    document.body.append(box);

    const button = document.createElement("button");
    button.id = "hello-toggle"; // must equal contributes.topbarItem.elementId
    button.type = "button";
    button.className = "btn small ghost";
    button.textContent = "👋";
    button.title = "Hello";
    button.setAttribute("aria-label", "Toggle hello");
    const onClick = () => {
      box.hidden = !box.hidden;
      setUiPluginPrefs("hello", { ...prefs, open: !box.hidden });
    };
    button.addEventListener("click", onClick);
    (document.querySelector("header.topbar") || document.body).append(button);

    return {
      destroy() {
        button.removeEventListener("click", onClick);
        button.remove();
        box.remove();
      },
    };
  },
};

export default helloPlugin;
```

Then:

```sh
make plugins    # adds hello to web/plugins/index.js and to the precache block in web/sw.js
make build      # re-embed web/ (or restart the dev server)
```

Open Settings → Plugins, switch **Hello** on for the notebook: the 👋 button
appears in the top bar (and in the phone ⋮ menu while it is enabled and not
hidden in Settings → Top bar). Switch it off and the button and box are removed.

Add a jest test next to the others under `web/__tests__/unit/` for any logic that
is not pure DOM; the shipped plugins' tests are good templates.
