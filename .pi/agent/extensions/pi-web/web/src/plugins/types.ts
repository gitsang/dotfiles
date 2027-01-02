/**
 * pi-web web-facet plugin contracts (PIWEB_PLUGIN_SPEC.md v1, browser side).
 */

import type { ComponentType } from "react";

export type PluginToastKind = "error" | "info" | "success";

export interface PluginRpc {
  call<T = unknown>(method: string, params?: unknown): Promise<T>;
}

export interface PluginEventConnection {
  /** Listen for a named SSE event; returns a disposer. `ping` is ignored. */
  on(event: string, handler: (data: unknown) => void): () => void;
  close(): void;
}

export interface PluginEvents {
  open(stream: string, query?: Record<string, string>): PluginEventConnection;
}

export interface PluginHostActions {
  openSession(agentId: string): void;
  toast(text: string, kind?: PluginToastKind): void;
  /** Open the host's Import-session dialog. */
  openImport(): void;
  /** Open the host's Start-CLI dialog. */
  openStartCli(): void;
}

/** The plugin's own client API exposed to slot components as `props.plugin`. */
export interface PluginClientApi {
  readonly name: string;
  readonly version: string;
  readonly title: string;
  readonly rpc: PluginRpc;
  readonly events: PluginEvents;
  readonly host: PluginHostActions;
}

/** Context passed to a web facet's `activate(ctx)`. */
export interface PluginWebContext extends PluginClientApi {
  readonly slots: {
    /** Register a component into a declared slot; returns a disposer. */
    register(
      slot: string,
      options: { id: string; order?: number; title?: string },
      component: ComponentType<any>,
    ): () => void;
  };
}

export interface HostSelectedSession {
  id: string;
  pid?: number | null;
}

/** Extra context for the `composer.status` slot (line below the composer). */
export interface ComposerHostContext {
  /** Host composer hint; plugins may show it while no statusline data exists. */
  hint: string;
  sessionId: string | null;
  source: "live" | "starting" | null;
  state: "busy" | "idle" | "offline" | null;
}

/** Slot props provided by the host to every registered slot component. */
export interface HostSlotProps {
  selectedSession: HostSelectedSession | null;
  openSession(agentId: string): void;
  toast(text: string, kind?: PluginToastKind): void;
  /** Open the host's Import-session dialog (the sidebar header's Import button). */
  openImport(): void;
  /** Open the host's Start-CLI dialog (the sidebar header's Start CLI button). */
  openStartCli(): void;
  /**
   * Right-hand dock panel controls. A `sidebar.right` contribution is only
   * rendered while its own id is the open panel; plugins in `sidebar.actions`
   * (or anywhere else) use `host.panel.toggle(id)` to open/close it.
   */
  panel: HostPanelControls;
  /**
   * Main view controls. A `main` contribution is rendered **instead of the
   * session window** (header + chat + composer) while its own id is the active
   * main view; plugins use `host.view.toggle(id)` from their launcher button
   * (typically in `sidebar.actions`) to enter/leave it.
   */
  view: HostViewControls;
  /** Present when rendering the `composer.status` slot. */
  composer?: ComposerHostContext;
}

/**
 * Host-owned right-hand dock panel state (`<aside class="right-panel">`). The
 * host renders the panel chrome (title + close button); the plugin renders the
 * content of its `sidebar.right` contribution.
 */
export interface HostPanelControls {
  /** Contribution id of the open panel, or `null` when the dock is closed. */
  readonly id: string | null;
  /** Open the panel for contribution id `id`. */
  open(id: string): void;
  /** Close whichever panel is open. */
  close(): void;
  /** Open `id`, or close it when it is already the open panel. */
  toggle(id: string): void;
}

/**
 * Host-owned main view state (`<div class="main-view">`). While a main view is
 * active the host replaces the whole session window (header, chat, composer)
 * with the plugin's `main` contribution plus a host chrome bar (title + a
 * "Back to session" button). Selecting a session, pressing `Escape` or calling
 * `close()` returns to the session window.
 */
export interface HostViewControls {
  /** Contribution id of the active main view, or `null` while the session window is shown. */
  readonly id: string | null;
  /** Show the main view for contribution id `id` (replaces any other main view). */
  open(id: string): void;
  /** Return to the session window. */
  close(): void;
  /** Open `id`, or return to the session window when it is already the active main view. */
  toggle(id: string): void;
}

/**
 * Props a slot component receives: the host slot props plus the plugin's own
 * client API (as `plugin`).
 */
export interface PluginSlotProps<H = HostSlotProps> {
  plugin: PluginClientApi;
  host: H;
}
