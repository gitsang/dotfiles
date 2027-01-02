/**
 * Browser-side plugin runtime (PIWEB_PLUGIN_SPEC.md v1).
 *
 * - `loadPlugins()` fetches `GET /api/plugins` once and dynamically imports each
 *   enabled + loaded plugin's web facet, calling its exported `activate(ctx)`.
 * - Failures are isolated per plugin (logged + surfaced through
 *   `usePluginErrors()`); one bad plugin never breaks the page or other plugins.
 * - Slot contributions registered through `ctx.slots.register` are stored in
 *   the host registry together with the plugin's client API, so `<PluginSlot>`
 *   can pass `{ plugin, host }` to each component.
 * - `ctx.events.open` wraps EventSource with named event listeners (ignores
 *   `ping`); `ctx.rpc.call` posts to `/api/plugins/<name>/rpc/<method>`.
 * - `ctx.host.openSession` / `toast` delegate to the latest host actions
 *   registered by App via `setHostActions`.
 */
import { useSyncExternalStore } from "react";
import { callPluginRpc, listPlugins } from "../api.ts";
import type { PluginInfo } from "../api.ts";
import {
  getSnapshot,
  isDeclaredSlot,
  register as registerSlot,
  subscribe as subscribeRegistry,
  type SlotComponent,
} from "./registry.ts";
import type {
  PluginClientApi,
  PluginEventConnection,
  PluginEvents,
  PluginHostActions,
  PluginRpc,
  PluginToastKind,
  PluginWebContext,
} from "./types.ts";

export interface HostActions {
  openSession(agentId: string): void;
  toast(text: string, kind?: PluginToastKind): void;
  openImport(): void;
  openStartCli(): void;
}

export interface PluginLoadError {
  /** Plugin manifest name, or `"*"` for plugin-list failures. */
  plugin: string;
  message: string;
}

export type { PluginClientApi, PluginEventConnection, PluginEvents, PluginHostActions, PluginWebContext };

// ---------------------------------------------------------------------------
// Host actions (registered by App; plugin ctx calls the latest ones)
// ---------------------------------------------------------------------------

let hostActions: HostActions = {
  openSession(agentId: string) {
    console.warn(`pi-web: host openSession is not ready (agent ${agentId})`);
  },
  toast(text: string, kind: PluginToastKind = "info") {
    const log = kind === "error" ? console.warn : console.info;
    log(`pi-web: ${text}`);
  },
  openImport() {
    console.warn("pi-web: host openImport is not ready");
  },
  openStartCli() {
    console.warn("pi-web: host openStartCli is not ready");
  },
};

/** Keep the module-level host actions in sync with App's latest callbacks. */
export function setHostActions(actions: HostActions): void {
  hostActions = actions;
}

// ---------------------------------------------------------------------------
// Error state (useSyncExternalStore)
// ---------------------------------------------------------------------------

let pluginErrors: readonly PluginLoadError[] = Object.freeze([]);
const errorListeners = new Set<() => void>();

function setPluginErrors(next: readonly PluginLoadError[]): void {
  pluginErrors = next.length === 0 ? Object.freeze([]) : Object.freeze([...next]);
  for (const listener of [...errorListeners]) {
    try {
      listener();
    } catch (error) {
      console.error("pi-web: plugin error listener failed", error);
    }
  }
}

function addPluginError(plugin: string, message: string): void {
  if (pluginErrors.some((entry) => entry.plugin === plugin && entry.message === message)) return;
  setPluginErrors([...pluginErrors, { plugin, message }]);
}

function subscribePluginErrors(listener: () => void): () => void {
  errorListeners.add(listener);
  return () => {
    errorListeners.delete(listener);
  };
}

/** Stable snapshot of plugin load/activation errors. */
export function getPluginErrors(): readonly PluginLoadError[] {
  return pluginErrors;
}

/** React hook for plugin load/activation errors. */
export function usePluginErrors(): readonly PluginLoadError[] {
  return useSyncExternalStore(subscribePluginErrors, getPluginErrors, getPluginErrors);
}

// ---------------------------------------------------------------------------
// Per-plugin slot API lookup (used by <PluginSlot>)
// ---------------------------------------------------------------------------

const slotPluginApis = new Map<string, PluginClientApi>();

function slotApiKey(slot: string, id: string): string {
  return `${slot}\u0000${id}`;
}

/** Client API of the plugin that registered `id` in `slot`, if known. */
export function getSlotPluginApi(slot: string, id: string): PluginClientApi | undefined {
  return slotPluginApis.get(slotApiKey(slot, id));
}

// ---------------------------------------------------------------------------
// SSE helper for plugin events streams
// ---------------------------------------------------------------------------

function parseEventData(data: unknown): unknown {
  if (typeof data !== "string" || data.length === 0) return null;
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

function pluginEventsUrl(pluginName: string, stream: string, query?: Record<string, string>): string {
  let url = `/api/plugins/${encodeURIComponent(pluginName)}/events/${encodeURIComponent(stream)}`;
  if (query && typeof query === "object") {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (typeof value === "string") params.append(key, value);
      else if (value !== undefined && value !== null) params.append(key, String(value));
    }
    const qs = params.toString();
    if (qs) url += `?${qs}`;
  }
  return url;
}

function createEventConnection(url: string, pluginName: string): PluginEventConnection {
  const source = new EventSource(url);
  const handlers = new Map<string, Set<(data: unknown) => void>>();
  const sourceListeners = new Map<string, EventListener>();
  let closed = false;

  const ensureListener = (event: string) => {
    if (event === "ping" || sourceListeners.has(event)) return;
    const listener: EventListener = (raw) => {
      const data = parseEventData((raw as MessageEvent).data);
      const current = handlers.get(event);
      if (!current) return;
      for (const handler of [...current]) {
        try {
          handler(data);
        } catch (error) {
          console.error(`pi-web: plugin "${pluginName}" event "${event}" handler failed`, error);
        }
      }
    };
    sourceListeners.set(event, listener);
    source.addEventListener(event, listener);
  };

  return {
    on(event, handler) {
      if (closed || event === "ping" || typeof handler !== "function") return () => {};
      let set = handlers.get(event);
      if (!set) {
        set = new Set();
        handlers.set(event, set);
        ensureListener(event);
      }
      set.add(handler);
      return () => {
        const current = handlers.get(event);
        if (!current) return;
        current.delete(handler);
        if (current.size === 0) handlers.delete(event);
      };
    },
    close() {
      if (closed) return;
      closed = true;
      for (const [event, listener] of sourceListeners) source.removeEventListener(event, listener);
      sourceListeners.clear();
      handlers.clear();
      source.close();
    },
  };
}

// ---------------------------------------------------------------------------
// Plugin loading / disposal
// ---------------------------------------------------------------------------

interface PluginRuntime {
  info: PluginInfo;
  api: PluginClientApi;
  alive: boolean;
  connections: Set<PluginEventConnection>;
  slotDisposers: Set<() => void>;
  activationDisposers: Array<() => void>;
}

const activePlugins = new Map<string, PluginRuntime>();
let loadPromise: Promise<void> | null = null;
let loadState: "idle" | "loading" | "ready" | "error" = "idle";
let loadGeneration = 0;

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === "string") return error;
  try {
    return String(error);
  } catch {
    return "unknown error";
  }
}

function safeCall(fn: () => void, context: string): void {
  try {
    fn();
  } catch (error) {
    console.error(`pi-web: ${context} failed`, error);
  }
}

function disposeRuntime(runtime: PluginRuntime): void {
  if (!runtime.alive) return;
  runtime.alive = false;
  for (const cleanup of [...runtime.slotDisposers].reverse()) safeCall(cleanup, `plugin "${runtime.info.name}" slot disposal`);
  runtime.slotDisposers.clear();
  for (const connection of [...runtime.connections]) {
    safeCall(() => connection.close(), `plugin "${runtime.info.name}" event stream close`);
  }
  runtime.connections.clear();
  for (const disposer of [...runtime.activationDisposers].reverse()) {
    safeCall(disposer, `plugin "${runtime.info.name}" dispose`);
  }
  runtime.activationDisposers.length = 0;
}

function createPluginRuntime(info: PluginInfo): PluginRuntime {
  const connections = new Set<PluginEventConnection>();
  const slotDisposers = new Set<() => void>();
  const activationDisposers: Array<() => void> = [];

  const rpc: PluginRpc = {
    call<T = unknown>(method: string, params?: unknown): Promise<T> {
      return callPluginRpc<T>(info.name, method, params);
    },
  };

  let runtime: PluginRuntime | null = null;

  const events: PluginEvents = {
    open(stream, query) {
      const raw = createEventConnection(pluginEventsUrl(info.name, stream, query), info.name);
      let closed = false;
      const connection: PluginEventConnection = {
        on: (event, handler) => raw.on(event, handler),
        close: () => {
          if (closed) return;
          closed = true;
          if (runtime) runtime.connections.delete(connection);
          raw.close();
        },
      };
      if (runtime && runtime.alive) runtime.connections.add(connection);
      return connection;
    },
  };

  const host: PluginHostActions = {
    openSession(agentId) {
      hostActions.openSession(agentId);
    },
    toast(text, kind) {
      hostActions.toast(text, kind);
    },
    openImport() {
      hostActions.openImport();
    },
    openStartCli() {
      hostActions.openStartCli();
    },
  };

  const api: PluginClientApi = {
    name: info.name,
    version: info.version,
    title: info.title,
    rpc,
    events,
    host,
  };

  runtime = {
    info,
    api,
    alive: true,
    connections,
    slotDisposers,
    activationDisposers,
  };

  const current = runtime;
  const ctx: PluginWebContext = {
    ...api,
    slots: {
      register(
        slot: string,
        options: { id: string; order?: number; title?: string },
        component: SlotComponent,
      ): () => void {
        if (!current.alive) return () => {};
        const id = options && typeof options.id === "string" ? options.id.trim() : "";
        if (!id || !isDeclaredSlot(slot) || getSnapshot(slot).some((entry) => entry.id === id)) {
          // Let the registry emit its warning and return its no-op disposer.
          return registerSlot(slot, options, component);
        }
        const disposeRegistry = registerSlot(slot, options, component);
        const key = slotApiKey(slot, id);
        slotPluginApis.set(key, api);
        let disposed = false;
        const cleanup = () => {
          if (disposed) return;
          disposed = true;
          current.slotDisposers.delete(cleanup);
          if (slotPluginApis.get(key) === api) slotPluginApis.delete(key);
          safeCall(disposeRegistry, `plugin "${info.name}" slot unregister`);
        };
        current.slotDisposers.add(cleanup);
        return cleanup;
      },
    },
  };

  // Attach the ctx used by activatePlugin; kept out of the public api shape.
  runtimeContexts.set(current, ctx);
  return current;
}

const runtimeContexts = new WeakMap<PluginRuntime, PluginWebContext>();

async function activatePlugin(info: PluginInfo, entryUrl: string, generation: number): Promise<void> {
  let mod: unknown;
  try {
    mod = await import(/* @vite-ignore */ entryUrl);
  } catch (error) {
    if (generation !== loadGeneration) return;
    const message = `Failed to import web facet: ${errorMessage(error)}`;
    console.error(`pi-web: plugin "${info.name}" ${message}`, error);
    addPluginError(info.name, message);
    return;
  }
  if (generation !== loadGeneration) return;
  const activate =
    mod !== null && (typeof mod === "object" || typeof mod === "function")
      ? (mod as { activate?: unknown }).activate
      : undefined;
  if (typeof activate !== "function") {
    const message = "Web facet does not export activate(ctx)";
    console.error(`pi-web: plugin "${info.name}" ${message}`);
    addPluginError(info.name, message);
    return;
  }

  const runtime = createPluginRuntime(info);
  const ctx = runtimeContexts.get(runtime);
  if (!ctx) return;
  try {
    const result = (await (activate as (context: PluginWebContext) => unknown)(ctx)) as unknown;
    if (typeof result === "function") {
      runtime.activationDisposers.push(result as () => void);
    }
  } catch (error) {
    if (generation === loadGeneration) {
      const message = `Web facet activate failed: ${errorMessage(error)}`;
      console.error(`pi-web: plugin "${info.name}" ${message}`, error);
      addPluginError(info.name, message);
    }
    disposeRuntime(runtime);
    return;
  }
  if (generation !== loadGeneration) {
    disposeRuntime(runtime);
    return;
  }
  activePlugins.set(info.name, runtime);
}

/**
 * Fetch `GET /api/plugins` once and activate every enabled + loaded web facet.
 * Failures are isolated per plugin; safe to call repeatedly (single-flight).
 */
export function loadPlugins(): Promise<void> {
  if (loadPromise) return loadPromise;
  if (loadState === "ready") return Promise.resolve();
  loadState = "loading";
  setPluginErrors([]);
  const generation = ++loadGeneration;

  loadPromise = (async () => {
    try {
      let infos: PluginInfo[];
      try {
        infos = await listPlugins();
      } catch (error) {
        if (generation !== loadGeneration) return;
        const message = `Failed to list plugins: ${errorMessage(error)}`;
        console.error("pi-web: failed to fetch plugin list", error);
        addPluginError("*", message);
        loadState = "error";
        loadPromise = null;
        return;
      }
      if (generation !== loadGeneration) return;

      for (const info of infos) {
        if (generation !== loadGeneration) return;
        if (info.enabled === false) continue;
        if (typeof info.error === "string" && info.error.length > 0 && !info.loaded) {
          addPluginError(info.name, info.error);
        }
        if (!info.loaded || typeof info.web !== "string" || info.web.length === 0) continue;
        await activatePlugin(info, info.web, generation);
      }
      if (generation !== loadGeneration) return;
      loadState = "ready";
    } catch (error) {
      if (generation !== loadGeneration) return;
      const message = `Plugin loading failed: ${errorMessage(error)}`;
      console.error("pi-web: plugin loading failed", error);
      addPluginError("*", message);
      loadState = "error";
      loadPromise = null;
    }
  })();

  return loadPromise;
}

/**
 * Dispose all active plugins (slot contributions, event streams, activation
 * disposers), reset load state and clear errors. Used on logout / for tests.
 */
export function unloadPlugins(): void {
  loadGeneration += 1;
  for (const runtime of [...activePlugins.values()]) disposeRuntime(runtime);
  activePlugins.clear();
  for (const key of [...slotPluginApis.keys()]) slotPluginApis.delete(key);
  loadPromise = null;
  loadState = "idle";
  setPluginErrors([]);
}

/** Registry subscription helpers re-exported for convenience/tests. */
export { subscribeRegistry as subscribeSlots };

/** Names of currently activated plugins. */
export function getLoadedPluginNames(): string[] {
  return [...activePlugins.keys()];
}
