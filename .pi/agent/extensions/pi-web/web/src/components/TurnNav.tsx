import { useCallback, useEffect, useRef } from "react";
import type { KeyboardEvent } from "react";
import type { TurnNavEntry } from "../turns.ts";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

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
 *
 * The rail is in flow (never covers the transcript) and owns its own scrollbox —
 * `--turn-nav-w` is what the chat column and the composer dock reserve, so it
 * must NOT become a Radix `ScrollArea` viewport. Tailwind draws the rail; the
 * `≤900px` thin-tick / `≤560px` hidden overrides and the `--turn-nav-w` steps
 * stay in `styles.css` and key on `.turn-nav` / `.turn-nav-item`.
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
    <nav
      className="turn-nav flex w-[var(--turn-nav-w)] min-h-0 flex-none flex-col items-center gap-1 self-stretch overflow-x-hidden overflow-y-auto py-3 pr-[3px] pl-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      aria-label="Turn navigation"
      ref={railRef}
      onKeyDown={handleKeyDown}
    >
      {entries.map((entry) => {
        const active = entry.key === activeKey;
        return (
          <Button
            key={entry.key}
            type="button"
            variant="ghost"
            className={cn(
              "turn-nav-item h-[22px] min-w-[26px] flex-none gap-[3px] rounded-full border px-1.5 font-mono text-[10.5px] leading-none font-normal transition-colors",
              active
                ? "border-primary-border bg-primary-soft text-primary hover:bg-primary-soft hover:text-primary"
                : "border-transparent bg-transparent text-faint hover:bg-accent hover:text-foreground",
              entry.hasError && !active && "text-destructive-foreground hover:text-destructive-foreground",
            )}
            data-nav-key={entry.key}
            data-active={active ? "true" : undefined}
            title={entry.title}
            aria-label={entry.title}
            aria-current={active ? "true" : undefined}
            onClick={() => onJump(entry.key)}
          >
            <span className="turn-nav-num tabular-nums">{entry.number}</span>
            {entry.hasError && <span className="turn-nav-dot size-[5px] rounded-full bg-destructive" aria-hidden="true" />}
          </Button>
        );
      })}
    </nav>
  );
}
