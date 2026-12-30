/**
 * Pure slot-contribution registry (no React/JSX imports so node --test can run
 * it directly with type stripping).
 *
 * Plugins register React components into host-declared slots through
 * `ctx.slots.register(...)`; the host renders each declared slot with
 * `<PluginSlot name="..." />`. Contributions are sorted by ascending `order`
 * (default 100), then `id`. Snapshots are cached and referentially stable until
 * that slot changes, as required by `useSyncExternalStore`.
 */

/**
 * Host-declared slots. `main` is the main view: a contribution rendered
 * **instead of the session window** (header + chat + composer) while its id is
 * the active main view (`host.view`). The sidebar.* slots and `composer.status`
 * dock around the session window and never replace it.
 */
export const DECLARED_SLOTS = ["main", "sidebar.actions", "sidebar.left", "sidebar.right", "composer.status"] as const;
export type DeclaredSlot = (typeof DECLARED_SLOTS)[number];

export const DEFAULT_SLOT_ORDER = 100;

/** Opaque component value; the host casts it to a React component type. */
export type SlotComponent = unknown;

export interface SlotRegistrationOptions {
  id: string;
  order?: number;
  /** Optional human title; the host shows it in chrome it owns (e.g. the right-hand panel header). */
  title?: string;
}

export interface SlotContribution {
  readonly id: string;
  readonly order: number;
  readonly component: SlotComponent;
  readonly title?: string;
}

export const EMPTY_SNAPSHOT: readonly SlotContribution[] = Object.freeze([]);

const slots = new Map<string, Map<string, SlotContribution>>();
const snapshotCache = new Map<string, readonly SlotContribution[]>();
const listeners = new Set<() => void>();

export function isDeclaredSlot(slot: string): slot is DeclaredSlot {
  return (DECLARED_SLOTS as readonly string[]).includes(slot);
}

function compareContributions(a: SlotContribution, b: SlotContribution): number {
  if (a.order !== b.order) return a.order - b.order;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

function notify(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch (error) {
      console.error("pi-web: slot registry listener failed", error);
    }
  }
}

/**
 * Register `component` into a declared slot. Returns an idempotent disposer.
 * Registration into an undeclared slot, with an empty id, or with an id
 * already present in that slot is ignored with a console warning.
 */
export function register(
  slot: string,
  options: SlotRegistrationOptions,
  component: SlotComponent,
): () => void {
  const id = options && typeof options.id === "string" ? options.id.trim() : "";
  if (!isDeclaredSlot(slot)) {
    console.warn(`pi-web: ignoring slot registration "${id || "(no id)"}" for undeclared slot "${slot}"`);
    return () => {};
  }
  if (!id) {
    console.warn(`pi-web: ignoring slot registration without an id for slot "${slot}"`);
    return () => {};
  }
  let slotMap = slots.get(slot);
  if (slotMap && slotMap.has(id)) {
    console.warn(`pi-web: ignoring duplicate slot registration "${id}" for slot "${slot}"`);
    return () => {};
  }
  const rawOrder = options ? options.order : undefined;
  const order = typeof rawOrder === "number" && Number.isFinite(rawOrder) ? rawOrder : DEFAULT_SLOT_ORDER;
  const rawTitle = options ? options.title : undefined;
  const title = typeof rawTitle === "string" && rawTitle.trim().length > 0 ? rawTitle.trim() : undefined;
  const entry: SlotContribution = title === undefined ? { id, order, component } : { id, order, component, title };
  if (!slotMap) {
    slotMap = new Map();
    slots.set(slot, slotMap);
  }
  slotMap.set(id, entry);
  snapshotCache.delete(slot);
  notify();

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const current = slots.get(slot);
    if (!current || current.get(id) !== entry) return;
    current.delete(id);
    if (current.size === 0) slots.delete(slot);
    snapshotCache.delete(slot);
    notify();
  };
}

/** Subscribe to any slot change; returns a disposer. */
export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Stable snapshot of a slot's contributions sorted by order then id. */
export function getSnapshot(slot: string): readonly SlotContribution[] {
  if (!isDeclaredSlot(slot)) return EMPTY_SNAPSHOT;
  const cached = snapshotCache.get(slot);
  if (cached) return cached;
  const slotMap = slots.get(slot);
  if (!slotMap || slotMap.size === 0) return EMPTY_SNAPSHOT;
  const snapshot = Object.freeze([...slotMap.values()].sort(compareContributions));
  snapshotCache.set(slot, snapshot);
  return snapshot;
}

/**
 * Contributions `<PluginSlot>` renders for a slot: every one of them, or only
 * the contribution whose id matches `only` (the right-hand panel and the main
 * view each render one contribution at a time). Pure so it can be unit tested
 * without React.
 */
export function selectContributions(
  snapshot: readonly SlotContribution[],
  only?: string,
): readonly SlotContribution[] {
  if (only === undefined) return snapshot;
  return snapshot.filter((entry) => entry.id === only);
}

/** Clear all contributions and caches (tests). Subscribers are notified. */
export function reset(): void {
  slots.clear();
  snapshotCache.clear();
  notify();
}
