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
    register(slot: string, options: { id: string; order?: number }, component: ComponentType<any>): () => void;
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
  source: "live" | "daemon" | "history" | null;
  state: "busy" | "idle" | "offline" | null;
}

/** Slot props provided by the host to every registered slot component. */
export interface HostSlotProps {
  selectedSession: HostSelectedSession | null;
  openSession(agentId: string): void;
  toast(text: string, kind?: PluginToastKind): void;
  /** Present when rendering the `composer.status` slot. */
  composer?: ComposerHostContext;
}

/**
 * Props a slot component receives: the host slot props plus the plugin's own
 * client API (as `plugin`).
 */
export interface PluginSlotProps<H = HostSlotProps> {
  plugin: PluginClientApi;
  host: H;
}
