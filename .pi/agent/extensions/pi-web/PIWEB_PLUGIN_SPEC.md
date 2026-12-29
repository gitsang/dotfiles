# pi-web plugin specification (v1)

pi-web is a **plugin host**: the page shell is composed from fixed slots that
built-in core UI and local plugins contribute to. A plugin is a directory with a
plain-JSON manifest and up to two facets:

```text
my-plugin/
  plugin.json    # identity + facet entry paths (never executed while read)
  server.ts|js   # optional trusted Node facet loaded by the pi-web daemon
  web.tsx|js     # optional browser facet (ES module; built to .js)
```

Plugins are local user-installed code and run with the user's privileges. There
is no sandbox. Installed plugins are trusted the same way pi extensions are.

## Discovery

The daemon scans these roots at start:

1. `<agentDir>/extensions/*/pi-web/plugin.json` (a pi extension shipping its own
   web facet, e.g. `~/.pi/agent/extensions/pi-panel/pi-web/`)
2. `<dataDir>/plugins/*/plugin.json` (standalone installed plugins)
3. every directory in `PI_WEB_PLUGINS_DIRS` (colon-separated; each entry is a
   root whose subdirectories contain `plugin.json`)

Each plugin directory is identified by its manifest `name`. Invalid manifests
and incompatible API versions are listed with an error but not loaded.

## `plugin.json`

```json
{
  "name": "pi-panel.sidebar",
  "version": "0.2.0",
  "title": "Agents",
  "description": "Agent cards and subagents",
  "icon": "panel-left",
  "default": "on",
  "requires": [],
  "piWeb": {
    "api": "^1",
    "server": "server.ts",
    "web": "web.js"
  }
}
```

- `name` (required): dot-separated lowercase namespace
  `^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$`, max 128. `pi.` / `piweb.` are
  reserved.
- `version` (required): non-empty string (SemVer recommended).
- `title` (required): display name, max 200 chars.
- `description` / `icon`: optional strings.
- `default` (optional): `"on"` (default) or `"off"`.
- `requires` (optional): array of plugin names (informational in v1).
- `piWeb.api` (required): host API major; `1`, `"1"`, `"^1"` (and `^1.x`) match
  host API v1. Anything else is reported as incompatible.
- `piWeb.server` (optional): relative path to the server facet inside the plugin
  directory. Node supports native TS stripping, so `.ts` or `.js` ESM is fine
  (erasable TS syntax only). No path traversal.
- `piWeb.web` (optional): relative path to the **built browser ES module**;
  `web.tsx` is compiled to `web.js` with the pi-web build helper (see below).
- Unknown fields are ignored. The manifest is limited to 16 KiB.

## Server facet (`server.ts` / `server.js`)

The daemon imports the module and calls:

```ts
export async function activate(ctx: PluginServerContext): Promise<void | (() => void)>
```

`ctx` is narrow and authenticated by the host; plugins never receive raw host
internals:

```ts
interface PluginServerContext {
  readonly name: string;
  readonly version: string;
  log: { debug(message: string, detail?: unknown): void; info(...): void; warn(...): void; error(...): void };
  rpc: {
    /** POST /api/plugins/<name>/rpc/<method> with a JSON body; return value is sent as {ok:true,data} */
    register(method: string, handler: (params: unknown, req: PluginRequest) => unknown | Promise<unknown>): () => void;
  };
  events: {
    /** GET /api/plugins/<name>/events/<stream> (SSE); handler owns per-client work and returns cleanup */
    stream(name: string, handler: PluginStreamHandler): () => void;
  };
}

interface PluginRequest {
  method: string;
  path: string;
  query: Record<string, string>;
}

interface PluginStreamClient {
  readonly closed: boolean;
  readonly query: Record<string, string>;
  /** send a named SSE event with JSON data */
  send(event: string, data: unknown): void;
  onClose(callback: () => void): void;
}

type PluginStreamHandler = (client: PluginStreamClient, req: PluginRequest) => void | (() => void) | Promise<void | (() => void)>;
```

Rules:

- Method and stream names must match `^[A-Za-z0-9_.-]{1,64}$`.
- `activate` and each registration are isolated: throws are logged and reported
  in `GET /api/plugins`; other plugins keep working.
- Everything registered through `ctx` is disposed when the plugin unloads.
- `server.ts` runs in the daemon process (trusted) and may import its own
  extension modules (for example pi-panel reads the pi-status store).
- The host sends `event: ping` heartbeats on SSE streams; clients ignore them.

## Web facet (`web.tsx` → `web.js`)

The browser facet is an ES module served from
`/api/plugins/<name>/web/<piWeb.web>` (cookie-authenticated). The host
dynamically imports it and calls:

```ts
export async function activate(ctx: PluginWebContext): Promise<void | (() => void)>
```

`ctx`:

```ts
interface PluginWebContext {
  readonly name: string;
  readonly version: string;
  readonly title: string;
  slots: {
    /** Register a React component into a host-declared slot; returns a disposer */
    register(slot: string, options: { id: string; order?: number }, component: React.ComponentType<any>): () => void;
  };
  rpc: {
    call<T = unknown>(method: string, params?: unknown): Promise<T>;
  };
  events: {
    /** Open an SSE subscription to the plugin's own server facet stream */
    open(stream: string, query?: Record<string, string>): PluginEventConnection;
  };
  host: {
    openSession(agentId: string): void;
    toast(text: string, kind?: "error" | "info" | "success"): void;
  };
}

interface PluginEventConnection {
  /** Listen for a named SSE event; returns a disposer. `ping` is ignored by the host. */
  on(event: string, handler: (data: unknown) => void): () => void;
  close(): void;
}
```

### Shared React (browser)

Plugins write `web.tsx` with normal React JSX and import React from `"react"`.
The host page installs a document import map so plugin bundles resolve these
bare specifiers to the host's single shared module instances:

- `react`
- `react/jsx-runtime`
- `react-dom`
- `react-dom/client`

The host sets `globalThis.__PI_WEB_PLATFORM__` before any plugin is imported and
serves the shared shims from `/sdk/*.js`. Plugin bundles must therefore
externalize `react`, `react/jsx-runtime`, `react-dom` and `react-dom/client`
(never bundle a second copy of React). The pi-web build helper does this:

```bash
node <pi-web>/scripts/build-plugin-web.mjs <plugin-dir>
```

It compiles `<plugin-dir>/web.tsx` to `<plugin-dir>/web.js` with Rolldown
(`web/node_modules/rolldown`), externalizing the shared platform modules.

### Slots (v1)

The host declares fixed slots; plugins only add to them. Slot components receive
the slot props plus the plugin's own client API:

```ts
interface PluginSlotProps<H = HostSlotProps> {
  plugin: { name: string; version: string; title: string; rpc: ...; events: ...; host: ... };
  host: H;
}

interface ComposerHostContext {
  /** Host composer hint; plugins may fall back to it while they have no data. */
  hint: string;
  sessionId: string | null;
  source: "live" | "daemon" | "history" | null;
  state: "busy" | "idle" | "offline" | null;
}

interface HostSlotProps {
  selectedSession: { id: string; pid?: number | null } | null;
  openSession(agentId: string): void;
  toast(text: string, kind?: "error" | "info" | "success"): void;
  /** Present when rendering the `composer.status` slot. */
  composer?: ComposerHostContext;
}
```

Host-declared slots in v1:

- `sidebar.left` — a list slot below the session list in the left sidebar; the
  plugin renders its own section and passes `host.selectedSession` for selection
  highlighting and `host.openSession(agentId)` to navigate.
- `composer.status` — the line below the composer input. When at least one
  contribution is registered, the host replaces its default composer hint with
  the slot and passes `host.composer` (`hint`, `sessionId`, `source`, `state`);
  a plugin that has no live data should render `host.composer.hint` itself (or
  `null` when it is empty), so the host hint is never lost. With no
  contributions the host renders the hint directly.

Future slots (reserved names, not yet rendered): `sidebar.right`, `statusbar`,
`composer.actions`, `main` (keyed pages), `message.renderer`, `tool.renderer`,
`settings.section`. Registration into an undeclared slot is ignored with a
console warning.

Component order: ascending `order` (default 100), then registration order/`id`.

## Host HTTP API

All `/api/*` routes require the existing pi-web cookie auth (same-origin fetch
and EventSource send it automatically).

- `GET /api/plugins` →
  `{ plugins: [{ name, version, title, description?, icon?, enabled, loaded, error?, web?, hasServer, hasWeb } ] }`
  where `web` is the entry URL (for dynamic import) when the plugin has a web
  facet and loaded successfully.
- `GET /api/plugins/:name/web/*` → static file from the plugin directory
  (path traversal rejected; manifests and server files are not exposed).
- `POST /api/plugins/:name/rpc/:method` (JSON body) → `{ ok: true, data }` or an
  error status with `{ ok: false, error, message? }`.
- `GET /api/plugins/:name/events/:stream?…` → SSE: named events sent by the
  plugin server facet, plus `ping` heartbeats; 404 if the stream is not
  registered.

The old `panels/` descriptor + `pi-panel/sidebar@1` NDJSON frame protocol is
removed in v1.

## Lifecycle and errors

- Plugins are loaded at daemon start. A failing server facet is marked with
  `loaded: false` and an `error`; the daemon and other plugins keep running.
- A failing web facet activation is isolated in the browser (the contribution
  is skipped and an error is logged); one bad slot component is caught by a
  per-contribution React error boundary.
- Disposal: returned disposers, registered RPC/stream/route handles and slot
  registrations are called in reverse order on unload/shutdown.
- Reloading plugin code currently requires a daemon restart (and browser refresh
  for the web facet); live enable/disable and a plugin manager page are planned
  for a later iteration.

## Security / trust

- `server.ts` runs in the daemon process with full local user privileges and can
  read any local data (pi-status stores, sessions, files). Installing a plugin is
  a trust decision.
- `web.tsx` runs same-origin in the pi-web page and therefore inherits the
  signed-in user's cookie; it can call pi-web's APIs as that user. Only install
  plugins you trust.
- Plugin routes are namespaced under `/api/plugins/<name>` and require auth;
  web asset serving is restricted to the plugin's own directory.
- `pi-web` keeps its existing Host/Origin checks; plugins must not open extra
  network listeners.

## Versioning

`piWeb.api` is the plugin/host compatibility gate. v1 means: manifest fields,
facets, `ctx` APIs, slot names and HTTP routes in this document. Additive
changes are allowed within v1; breaking changes bump the host API major.
