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
   web facet, e.g. `~/.pi/agent/extensions/pi-panel/pi-web/`), **plus** one
   plugin per immediate subdirectory of that `pi-web` directory that has its
   own `plugin.json`: `<ext>/<name>/pi-web/<sub>/plugin.json`
2. `<dataDir>/plugins/*/plugin.json` (standalone installed plugins)
3. every directory in `PI_WEB_PLUGINS_DIRS` (colon-separated; each entry is a
   root whose subdirectories contain `plugin.json`)

One extension can therefore ship several web plugins — the main `pi-web`
directory (e.g. `pi-panel.sidebar`) and additional sub-plugins next to it
(e.g. `pi-panel/pi-web/kanban/plugin.json` → `pi-panel.kanban`):

```text
pi-panel/
  pi-web/
    plugin.json        # pi-panel.sidebar (optional: sub-plugins work without it)
    server.ts  web.js
    kanban/
      plugin.json      # pi-panel.kanban — its own id, routes and static files
      server.ts  web.js
```

Each plugin directory is identified by its manifest `name`. A `web` (or
`server`) path in a manifest is relative to the directory holding that
`plugin.json`, so a sub-plugin serves
`/api/plugins/pi-panel.kanban/web/web.js` and can never walk up into its
parent. A base `pi-web` plugin is listed before its sub-plugins. Subdirectories
without a `plugin.json` are ignored. Invalid manifests and incompatible API
versions are listed with an error but not loaded.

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
  Paths are relative to the plugin directory, i.e. the directory with the
  `plugin.json` (a sub-plugin's `web.js` lives inside its own subdirectory).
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
    /**
     * Register a React component into a host-declared slot; returns a disposer.
     * `title` is optional chrome text for host-rendered parts of a slot (the
     * right-hand dock panel header and the `main` view header); the host falls
     * back to `id`.
     */
    register(
      slot: string,
      options: { id: string; order?: number; title?: string },
      component: React.ComponentType<any>,
    ): () => void;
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
    /** Open the host's Import-session dialog (same dialog as the header button). */
    openImport(): void;
    /** Open the host's Start-CLI dialog (same dialog as the header button). */
    openStartCli(): void;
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

What else the helper wires up for a plugin (all inline, one bundle):

- **`@/components/*` alias** → `pi-web/web/src`, so a plugin imports the very
  same `ui/*` (shadcn) and `kit/*` components the shell renders instead of
  copying them;
- **module resolution against the host's `node_modules`**, so a bare import
  (`lucide-react`, `cn`, …) resolves even though the plugin directory has no
  `node_modules` of its own;
- **`.css` imports compiled by the host's Tailwind CSS v4** and inlined as a
  module string (`import css from "./web.css"` → `export default "…"`), which
  the plugin renders into its own `<style>` element — no stylesheet is fetched
  from the host and `web/src/styles.css` is never touched.

Rule: `react`, `react/jsx-runtime`, `react-dom` and `react-dom/client` stay
external; everything else (shadcn/radix, `class-variance-authority`, `cn`,
lucide, the compiled CSS) is bundled into the plugin's single `web.js`.

> **Portalled content is outside the plugin's own element subtree.** A dialog /
> popover / menu / select that Radix portals to `document.body` can not read a
> plugin variable declared on the plugin's root element (and its
> `[data-theme]`-keyed overrides). Keep plugin-local custom properties for
> in-tree markup and style portalled content from the host tokens only —
> `pi-panel.kanban` does exactly that (its `--kb-*` shadow/scrim/width variables
> stay on `.pi-kanban`; the portalled `DropdownMenuContent` and `AppDialog` use
> the bridged host palette).
>
> A plugin that renders `IconButton` (or any Radix primitive with a provider)
> must mount **its own** provider: the bundle carries its own copy of `radix-ui`,
> so the shell's `TooltipProvider` is a *different* React context.
> `pi-panel.kanban` wraps each contribution in
> `<TooltipProvider delayDuration={TOOLTIP_DELAY_MS}>` from `ui/tooltip` for
> exactly that reason.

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
  source: "live" | "starting" | null;
  state: "busy" | "idle" | "offline" | null;
}

interface HostSlotProps {
  selectedSession: { id: string; pid?: number | null } | null;
  openSession(agentId: string): void;
  toast(text: string, kind?: "error" | "info" | "success"): void;
  /** Open the host's Import-session dialog (same dialog as the header button). */
  openImport(): void;
  /** Open the host's Start-CLI dialog (same dialog as the header button). */
  openStartCli(): void;
  /** Right-hand dock panel controls (see `sidebar.right` below). */
  panel: HostPanelControls;
  /** Main view controls (see `main` below). */
  view: HostViewControls;
  /** Present when rendering the `composer.status` slot. */
  composer?: ComposerHostContext;
}

interface HostPanelControls {
  /** Contribution id of the currently open right-hand panel, or `null`. */
  readonly id: string | null;
  open(id: string): void;
  close(): void;
  /** Open `id`, or close it when it is already open. */
  toggle(id: string): void;
}

interface HostViewControls {
  /** Contribution id of the active main view, or `null` while the session window is shown. */
  readonly id: string | null;
  /** Show the main view for contribution id `id` (replaces any other main view). */
  open(id: string): void;
  /** Return to the session window. */
  close(): void;
  /** Open `id`, or return to the session window when it is already the active main view. */
  toggle(id: string): void;
}
```

Nothing about slots is declared in `plugin.json`: a contribution exists only
when the web facet calls `ctx.slots.register(...)` after activation, so a
plugin that only has a server facet contributes nothing to the page and no
manifest change is needed to contribute to a new slot.

Host-declared slots in v1:

- `main` — a **main view**: while active, the contribution **replaces the whole
  session window** (the shell header, the chat view and the composer are not
  rendered at all), instead of docking beside it. Each contribution is a view
  identified by its registration `id`; the host renders its own chrome —
  `<div class="main-view" data-main-view="<id>">` with a header (title from
  the registration `title`, or the `id`, a `Back to session` button and, on
  narrow layouts, the sidebar menu button) and the contribution as the body at
  the full width of the main area (narrow layouts get the same full width; the
  dock width and the chat-column resizer do not apply). The host keeps the
  state (`host.view = { id, open(id), close(), toggle(id) }`, available in
  every slot): a plugin contributes a launcher (typically a button in
  `sidebar.actions`) that calls `host.view.toggle("your.plugin")` and renders
  its board/panel as the `main` contribution with **the same id**, so
  `host.view.id === "your.plugin"` tells the launcher it is open
  (`aria-pressed`). Returning to the session window: the `Back to session`
  button, `toggle(id)` again, `Escape` (same guards as the dock: never inside a
  text field, never while a dropdown or modal dialog is open) or **selecting a
  session** (`host.openSession` / a sidebar click closes the main view). A
  request for an id that no plugin currently contributes renders the session
  window instead of an empty takeover, and `host.view.id` reports the resolved
  id (`null`). Opening a main view also closes the narrow-layout sidebar
  drawer. On open the host moves focus to the `Back to session` button (a
  contribution that already focused something inside its own view — an
  autofocused input — keeps it) and gives it back to the launcher when the
  session window returns, so focus never stays on `<body>`; on narrow layouts
  the takeover carries the same safe-area insets as the shell it replaces. The
  active main view is **not persisted**: like the dock it is a
  per-tab state. `main` ids should be plugin-namespaced (e.g.
  `your.plugin`) because ids share one namespace per slot, and a second
  registration with the same id is ignored.
- `sidebar.actions` — a compact, non-scrolling button row at the top of the
  sidebar, above the workspace. Intended for small launchers/toggles (for
  example a button that calls `host.panel.toggle("your.plugin")` to open your
  right-hand panel). The slot renders nothing at all when it has no
  contributions, so it never reserves height.
- `sidebar.left` — the sidebar workspace (fills the column, scrolls
  internally); the plugin renders its own section and passes
  `host.selectedSession` for selection highlighting and
  `host.openSession(agentId)` to navigate. The host pins a small footer below
  the workspace (`.sidebar-footer`, the Settings gear): `.sidebar` is a flex
  column, so the slot keeps filling and scrolling the height above that footer
  — plugins need no change for it.
- `sidebar.right` — a right-hand dock panel. Each contribution is a panel
  identified by its registration `id`; the host renders the panel chrome
  (header with `title` — or the `id` when no title was registered — and a close
  button, `aria-label="Close panel"`) and your component as the body. Exactly
  one panel is shown at a time and only while it is open: the dock is driven by
  `host.panel` (`id` / `open(id)` / `close()` / `toggle(id)`), which is
  available in every slot. `Escape` also closes the dock, but never while a
  text field is focused or a dropdown/modal owns that key. The dock (and its
  column) is not rendered at all while closed. Width is
  `clamp(320px, --right-panel-w, 60vw)` (default `420px`); at viewport widths
  ≤900px it becomes a full-screen sheet instead of squeezing the chat column.
- `composer.status` — the line below the composer input. When at least one
  contribution is registered, the host replaces its default composer hint with
  the slot and passes `host.composer` (`hint`, `sessionId`, `source`, `state`);
  a plugin that has no live data should render `host.composer.hint` itself (or
  `null` when it is empty), so the host hint is never lost. With no
  contributions the host renders the hint directly.

Future slots (reserved names, not yet rendered): `statusbar`,
`composer.actions`, `message.renderer`, `tool.renderer`,
`settings.section` (the settings page is a host-only modal dialog with
Appearance / Shortcuts / Other sections — plugins cannot add sections yet, and
the reserved `settings.section` name stays free for a later extension).
Registration into an undeclared slot is ignored with a console warning.

Component order: ascending `order` (default 100), then registration order/`id`.
Slots render every contribution unless the host narrows them by contribution id
(`<PluginSlot only={id} />`, used by the dock panel and the main view);
`selectContributions` in the slot registry implements that filter.

## Theming & CSS variables

pi-web ships two themes and plugins follow them without extra API: every
colour is a host CSS custom property on `<html>` and those properties inherit
into every slot, including plugin-injected `<style>` and inline `style={{}}`.

### Root contract

- `document.documentElement.dataset.theme` is always either `"light"` or
  `"dark"` (also mirrored as the `[data-theme="light"|"dark"]` attribute
  selector in the host stylesheet). The host sets it from the inline bootstrap
  in `web/index.html` **before the first paint** and keeps it in sync from
  `web/src/theme.ts` (`Auto` follows `prefers-color-scheme: light` live;
  `Dark` / `Light` override the OS).
- `color-scheme` is `light` or `dark` on `:root`, so native controls,
  `<select>`, scrollbars and form widgets follow the active theme.
- The palette blocks are `:root, :root[data-theme="dark"] { … }` (default)
  and `:root[data-theme="light"] { … }`; **both define the same token names**,
  so a `var(--…)` reference resolves to the active palette's value with no
  plugin work.
- `<meta name="theme-color">` follows `--bg`; the storage key for the user's
  preference is `pi-web.theme` (`"auto" | "dark" | "light"`, default `auto`).
  Plugins must not write that key and do not need to read it: use the CSS
  variables (or `dataset.theme` if they must branch in JS). The user picks the
  theme in the shell's settings page (`Settings → Appearance`, opened from the
  sidebar footer gear or `Ctrl+,`); there is no plugin-facing theme control and
  no `/api/settings` route — every pi-web setting is browser-local.

### Host implementation (informational)

The host shell is **Tailwind CSS v4 + shadcn/ui** (style `radix-mira`, generated
from preset `b5de5C07U`, `web/components.json`), and it maps those Tailwind
semantic names (`--color-primary`, `--color-border`, …) onto the very same
`--*` tokens in a `@theme inline` bridge at the bottom of `web/src/styles.css`.
The palettes themselves carry the **preset's** values — its neutral base
(`background` `oklch(0.145 0 0)` in dark / `oklch(1 0 0)` in light, hairline
`border`s) plus its **teal** `theme` / `chartColor` (`--accent` is teal in both
palettes, the info/link hue is the same teal, `--red` is the preset's
`destructive`), the preset's `Inter Variable` font (`--sans`) and its
`0.625rem` radius — so the host looks like stock mira + teal: a teal primary
on a neutral grey scale instead of a brand colour. That is a *host*
implementation detail and changes nothing in this contract:

- the token names, values and semantics below are unchanged, and `data-theme`
  stays the single source of truth (the host's `dark:` variant is keyed on
  `[data-theme="dark"]`, never on a `.dark` class);
- the slots, `host.*` controls, `PluginWebContext`, `public/sdk` and the
  `/api/plugins/*` routes are unchanged;
- **plugins may adopt shadcn/ui + Tailwind CSS + lucide** — they are compiled
  *into the plugin's own* `web.js` (external is still only `react*`, see
  **Web facet** above): a plugin imports `@/components/ui/*` / `@/components/kit/*`
  and `lucide-react`, compiles its own Tailwind sheet (`web.css`, bridged to the
  host tokens with the same `@theme inline` block as `web/src/styles.css`) and
  injects the result into its own `<style>` element. What stays unchanged is the
  contract above: the token names/semantics, `data-theme`, the slots, the
  `host.*` controls, `PluginWebContext`, `public/sdk` and the `/api/plugins/*`
  routes. A plugin still ships no palette of its own — it reads the host `--*`
  variables (bridged or directly).

### Rules for plugin styles

1. **Never hard-code colours** (hex, `rgb()`, `rgba()`, `hsl()`) in plugin
   `web.tsx` CSS or inline styles. The host palette is the single source of
   truth for both themes. (A plugin's *compiled* Tailwind output may carry
   Tailwind's own default theme entries such as `--color-black` for the vendored
   `bg-black/80` overlays; that is the framework's palette, not the plugin's —
   the source sheet and the plugin's own CSS stay literal-free.)
2. Write plain `var(--token)`, **without a fallback** — e.g.
   `background: var(--bg-elev); border: 1px solid var(--border);`. The host
   always defines these variables (both palettes declare the same names), and a
   `var(--x, <dark value>)` fallback would *win over the light theme* the moment
   a token ever went missing. Both shipped facets (`pi-panel.sidebar`,
   `pi-panel.kanban`) follow this — their style contracts
   (`pi-panel/pi-web/web-style.test.ts`, `pi-panel/pi-web/kanban/ui.test.ts`)
   fail on a colour literal, on an unknown `--token`, and on any `var(--x, …)`.
3. If you need derived tints, use `color-mix(in srgb, var(--accent) 13%, transparent)`
   instead of baking a translucent colour.
4. If JS must react to the theme (e.g. a canvas chart), read
   `document.documentElement.dataset.theme` and observe it:
   `new MutationObserver(…)` on `document.documentElement` with
   `{ attributes: true, attributeFilter: ["data-theme"] }`. The attribute flips
   synchronously on a theme change; no reload or event API is needed.
5. Keep plugin-surfaced text readable in **both** themes: the host tokens meet
   WCAG AA (text ≥ 4.5:1 on the pairing surfaces). If you mix your own colours,
   verify contrast in both palettes instead of assuming dark.
6. Match the host's interaction shapes so the plugin reads as part of the shell:
   `outline: 2px solid var(--accent); outline-offset: 1px` for `:focus-visible`
   (the host `--ring` is `--accent`, the preset's teal primary), `--radius-sm`
   (`calc(var(--radius) * 0.6)` = 6px) for cards / buttons / inputs,
   `--radius` (`0.625rem` = 10px) for large panels, `var(--sans)` (the preset's
   `Inter Variable` stack) / `var(--mono)` for text, and ≥40px (≥44px for
   primary actions) touch targets below 820px — the same breakpoint as the
   host's sidebar drawer.

### Colour tokens (defined in both themes)

| Token | Meaning |
| --- | --- |
| `--bg` | page / canvas background |
| `--bg-elev` | panels, cards, sidebar, header, tool cards, modals |
| `--bg-elev-2` | raised/subtle fills: chips, badges, buttons, user bubble, table head |
| `--bg-popover` | floating surfaces: menus, toasts, notices, command menu |
| `--bg-hover` | hover fill for rows / controls |
| `--bg-active` | pressed / selected fill (active sidebar card, segment) |
| `--bg-hover-overlay` | translucent hover on overlays (notice/toast close) |
| `--bg-error` | error surface behind error toasts / banners / notices |
| `--scrim` | modal / drawer backdrop dim |
| `--scrim-strong` | dark overlay over images (remove button) |
| `--border` | subtle borders (cards, dividers, tables) |
| `--border-strong` | emphasized borders (inputs, popovers, buttons) |
| `--border-hover` | border on hover of interactive controls |
| `--text` | primary text |
| `--text-dim` | secondary text (descriptions, labels) |
| `--text-faint` | tertiary text (meta, timestamps, hints) — still AA ≥ 4.5:1 |
| `--text-on-scrim` | text over `--scrim-strong` (image remove button) |
| `--accent` | primary accent: primary buttons, active state, focus — the preset's teal `theme` primary (`#00bba7` in dark, `#00786f` in light) |
| `--accent-strong` | accent hover / focused borders |
| `--accent-soft` | translucent accent fill (active pills, selections) |
| `--accent-border` | accent-tinted border (live/info badges, active rows) |
| `--accent-contrast` | text/icon colour on top of `--accent` |
| `--amber` / `--amber-soft` / `--amber-border` / `--amber-text` | warning: running/busy badges, starting, notices |
| `--red` / `--red-soft` / `--red-border` / `--red-border-strong` / `--red-text` / `--red-text-strong` | error / danger: failed tools, errors, remove actions |
| `--blue` / `--blue-soft` | info + links (the preset's teal hue — no separate blue) |
| `--purple` / `--purple-soft` | custom / shell message accent |
| `--success` / `--success-soft` / `--warn` / `--warn-soft` / `--error` / `--error-soft` / `--info` / `--info-soft` | semantic aliases (`success` = live/idle/ok, its own muted green — no longer the primary accent; `warn` → `--amber`, `error` → `--red`, `info` → `--blue`) |
| `--code-bg` / `--code-inline-bg` | code block / inline code backgrounds |
| `--dot-muted` | neutral status dot (offline) |
| `--selection-bg` | `::selection` background |
| `--scrollbar-thumb` | scrollbar thumb (webkit + `scrollbar-color`) |
| `--glow-accent` / `--glow-info` | login screen ambient gradients |
| `--shadow-pop` | popovers, menus, toasts, notices |
| `--shadow-card` | large cards (login) |
| `--shadow-drawer` / `--shadow-sheet` | mobile sidebar drawer / full-screen dock sheet |

### Shared tokens (theme independent, defined on `:root`)

`--mono` (monospace stack), `--sans` (the preset's UI font: `'Inter Variable'`
first, then the system UI stack as the offline fallback — the host imports
`@fontsource-variable/inter`), `--radius` (`0.625rem` = 10px), `--radius-sm`
(`calc(var(--radius) * 0.6)` = 6px), `--sidebar-w`, `--right-panel-w`,
`--chat-w`, `--turn-nav-w`.

One more host variable is written from JS instead of CSS: `--app-h` — the visible
viewport height while the mobile soft keyboard is open (paired with the
`html.keyboard-open` class, below the 820px breakpoint). The host shell and the
kanban facet read it with no fallback, so they shrink with the keyboard.

### Notes

- `web/public/sdk` is unaffected by theming (shared React platform only).
- The host palette is validated by `web/src/themeCss.test.ts`: both theme blocks
define the same token names, no raw colour may appear outside the token blocks
in `web/src/styles.css`, and every checked text token meets WCAG AA in both
themes. Plugin styles are not part of that check — keep them on the tokens; the
plugin-side contracts live in `pi-panel/pi-web/web-style.test.ts` (sidebar) and
`pi-panel/pi-web/kanban/ui.test.ts` (kanban) and check the same rules (host
tokens only, no colour literals, no `var(--x, …)` fallbacks).
- Every `--*` token a shipped plugin references is declared by both host
palettes and documented above; the two facets add only their own
`--kb-*` layout tokens (kanban) on top.

## Host HTTP API

All `/api/*` routes require the existing pi-web cookie auth (same-origin fetch
and EventSource send it automatically).

- `GET /api/plugins` →
  `{ plugins: [{ name, version, title, description?, icon?, enabled, loaded, error?, web?, hasServer, hasWeb } ] }`
  where `web` is the entry URL (for dynamic import) when the plugin has a web
  facet and loaded successfully.
- `GET /api/plugins/:name/web/*` → static file from the plugin directory
  (path traversal rejected; manifests, server files, TypeScript/TSX sources,
  `*.test.*`/`*.spec.*` files and nested plugin directories are not exposed —
  a sub-plugin's files are only reachable through its own plugin name).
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
