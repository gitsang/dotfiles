import { useCallback, useEffect, useRef } from "react";
import type { KeyboardEvent } from "react";
import type { TurnNavEntry } from "../turns.ts";

export interface TurnNavProps {
  entries: TurnNavEntry[];
  /** Key of the turn currently in view (`null` before the first measurement). */
  activeKey: string | null;
  onJump: (key: string) => void;
}

function findChip(rail: HTMLElement, key: string): HTMLElement | null {
  for (const node of rail.querySelectorAll<HTMLElement>("[data-nav-key]")) {
    if (node.dataset.navKey === key) return node;
  }
  return null;
}

/**
 * Narrow right-hand turn navigation rail: one compact chip per turn (number +
 * error dot). `title`/`aria-label` carry the summary (opening user message,
 * step count, tools, duration). The active turn follows scrolling (ChatView
 * tracks it with a rAF-throttled scroll handler) and the rail keeps the active
 * chip in view when the list overflows; clicking a chip jumps to that turn and
 * ArrowUp/ArrowDown/Home/End move between turns from the keyboard.
 */
export function TurnNav({ entries, activeKey, onJump }: TurnNavProps) {
  const railRef = useRef<HTMLElement | null>(null);

  // Keep the active chip visible when the rail overflows (many turns).
  useEffect(() => {
    const rail = railRef.current;
    if (!rail || !activeKey) return;
    const node = findChip(rail, activeKey);
    if (!node) return;
    const railRect = rail.getBoundingClientRect();
    const nodeRect = node.getBoundingClientRect();
    if (nodeRect.top < railRect.top) rail.scrollTop -= railRect.top - nodeRect.top + 6;
    else if (nodeRect.bottom > railRect.bottom) rail.scrollTop += nodeRect.bottom - railRect.bottom + 6;
  }, [activeKey, entries]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      const { key } = event;
      if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "Home" && key !== "End") return;
      const rail = railRef.current;
      if (!rail) return;
      const chips = Array.from(rail.querySelectorAll<HTMLButtonElement>("[data-nav-key]"));
      if (chips.length === 0) return;
      const current = chips.findIndex((chip) => chip.dataset.navKey === activeKey);
      let index: number;
      if (key === "Home") index = 0;
      else if (key === "End") index = chips.length - 1;
      else if (key === "ArrowDown") index = current === -1 ? 0 : Math.min(chips.length - 1, current + 1);
      else index = current === -1 ? chips.length - 1 : Math.max(0, current - 1);
      const next = chips[index];
      const nextKey = next?.dataset.navKey;
      if (!next || !nextKey) return;
      event.preventDefault();
      next.focus();
      onJump(nextKey);
    },
    [activeKey, onJump],
  );

  if (entries.length === 0) return null;

  return (
    <nav className="turn-nav" aria-label="Turn navigation" ref={railRef} onKeyDown={handleKeyDown}>
      {entries.map((entry) => {
        const active = entry.key === activeKey;
        return (
          <button
            key={entry.key}
            type="button"
            className={`turn-nav-item${active ? " active" : ""}${entry.hasError ? " has-error" : ""}`}
            data-nav-key={entry.key}
            title={entry.title}
            aria-label={entry.title}
            aria-current={active ? "true" : undefined}
            onClick={() => onJump(entry.key)}
          >
            <span className="turn-nav-num">{entry.number}</span>
            {entry.hasError && <span className="turn-nav-dot" aria-hidden="true" />}
          </button>
        );
      })}
    </nav>
  );
}
