/**
 * `<PluginSlot name="..." host={...} only?={...} />` renders the contributions
 * registered into a host-declared slot, sorted by `order` then `id`, each
 * wrapped in its own React error boundary so one broken plugin component cannot
 * break the page. `only` narrows the slot to one contribution id (the
 * right-hand dock panel and the main view each render one at a time).
 */
import { Component, useSyncExternalStore } from "react";
import type { ComponentType, ErrorInfo, ReactNode } from "react";
import { getSnapshot, selectContributions, subscribe } from "./registry.ts";
import type { SlotContribution } from "./registry.ts";
import { getSlotPluginApi } from "./runtime.tsx";
import type { HostSlotProps, PluginClientApi, PluginSlotProps } from "./types.ts";

export interface PluginSlotPropsHost {
  name: string;
  host: HostSlotProps;
  /**
   * Render only the contribution whose id matches (used by the right-hand dock
   * panel and the main view, which each show one contribution at a time).
   * Omitted = render every contribution in the slot.
   */
  only?: string;
}

/**
 * Live snapshot of the contributions currently registered in `slot` (re-renders
 * when they change; empty array while none are registered).
 */
export function useSlotSnapshot(name: string): readonly SlotContribution[] {
  return useSyncExternalStore(
    subscribe,
    () => getSnapshot(name),
    () => getSnapshot(name),
  );
}

/** True once any plugin has registered a contribution into `slot`. */
export function useSlotHasContributions(name: string): boolean {
  return useSlotSnapshot(name).length > 0;
}

/**
 * The contribution `only` (or the first contribution when `only` is omitted)
 * currently registered in `slot`, or `undefined`. `only === null` means "no
 * contribution at all" (nothing is open), so `useSlotContribution(slot, id)`
 * can be called with a nullable id without falling back to the slot's first
 * contribution. Uses the same subscriptions as `<PluginSlot>` so the host can
 * render chrome only for a live contribution.
 */
export function useSlotContribution(name: string, only?: string | null): SlotContribution | undefined {
  const read = () => (only === null ? undefined : selectContributions(getSnapshot(name), only)[0]);
  return useSyncExternalStore(subscribe, read, read);
}

function fallbackPlugin(host: HostSlotProps): PluginClientApi {
  return {
    name: "pi-web",
    version: "",
    title: "pi-web",
    rpc: {
      call<T = unknown>(): Promise<T> {
        return Promise.reject(new Error("pi-web: no plugin context for this slot contribution"));
      },
    },
    events: {
      open() {
        return {
          on() {
            return () => {};
          },
          close() {},
        };
      },
    },
    host: {
      openSession: host.openSession,
      toast: host.toast,
      openImport: host.openImport,
      openStartCli: host.openStartCli,
    },
  };
}

interface SlotErrorBoundaryProps {
  pluginName: string;
  slot: string;
  contributionId: string;
  children?: ReactNode;
}

interface SlotErrorBoundaryState {
  error: Error | null;
}

class SlotErrorBoundary extends Component<SlotErrorBoundaryProps, SlotErrorBoundaryState> {
  state: SlotErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): SlotErrorBoundaryState {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(
      `pi-web: plugin "${this.props.pluginName}" slot "${this.props.slot}" contribution "${this.props.contributionId}" failed to render`,
      error,
      info,
    );
  }

  render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="plugin-slot-error" role="status" title={this.state.error.message}>
          Plugin component failed to render
        </div>
      );
    }
    return this.props.children;
  }
}

export function PluginSlot({ name, host, only }: PluginSlotPropsHost) {
  const contributions = useSyncExternalStore(
    subscribe,
    () => getSnapshot(name),
    () => getSnapshot(name),
  );
  const visible = selectContributions(contributions, only);
  if (visible.length === 0) return null;

  return (
    <div className="plugin-slot" data-slot={name}>
      {visible.map((contribution) => {
        const plugin = getSlotPluginApi(name, contribution.id) ?? fallbackPlugin(host);
        const Contribution = contribution.component as ComponentType<PluginSlotProps<HostSlotProps>>;
        const props: PluginSlotProps<HostSlotProps> = { plugin, host };
        return (
          <SlotErrorBoundary
            key={contribution.id}
            pluginName={plugin.name}
            slot={name}
            contributionId={contribution.id}
          >
            <Contribution {...props} />
          </SlotErrorBoundary>
        );
      })}
    </div>
  );
}
