import { useCallback, useEffect, useRef } from "react";
import type { KeyboardEvent } from "react";
import { formatDuration } from "../format.ts";
import type { TurnNavEntry } from "../turns.ts";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export interface TurnNavProps {
  entries: TurnNavEntry[];
  /** Key of the turn currently in view (`null` before the first measurement). */
  activeKey: string | null;
  onJump: (key: string) => void;
}

function findLine(rail: HTMLElement, key: string): HTMLElement | null {
  for (const node of rail.querySelectorAll<HTMLElement>("[data-nav-key]")) {
    if (node.dataset.navKey === key) return node;
  }
  return null;
}

/** Meta line of the hover card: `5 步 · bash ×2 · 12.4s · error` ("" when empty). */
function navEntryMeta(entry: TurnNavEntry): string {
  const parts: string[] = [];
  if (entry.steps > 0) parts.push(`${entry.steps} 步`);
  if (entry.tools) parts.push(entry.tools);
  if (entry.durationMs !== null) parts.push(formatDuration(entry.durationMs));
  if (entry.hasError) parts.push("error");
  return parts.join(" · ");
}

/**
 * Narrow right-hand turn navigation rail: one horizontal line per turn (the
 * ChatGPT turn navigator). The line widens on hover / keyboard focus, and the
 * hover card summarises the turn (`#N`, the opening user message, the answer's
 * first line, step/tool/duration meta); `aria-label` keeps the full sentence.
 * The active turn follows scrolling (ChatView tracks it with a rAF-throttled
 * scroll handler) and the rail keeps the active line in view when the list
 * overflows; clicking a line jumps to that turn and ArrowUp/ArrowDown/Home/End
 * move between turns from the keyboard.
 *
 * The rail is in flow (never covers the transcript) and owns its own scrollbox —
 * `--turn-nav-w` is what the chat column and the composer dock reserve, so it
 * must NOT become a Radix `ScrollArea` viewport. Tailwind draws the rail; the
 * `≤900px` thin-line / `≤560px` hidden overrides and the `--turn-nav-w` steps
 * stay in `styles.css` and key on `.turn-nav` / `.turn-nav-item` /
 * `.turn-nav-bar`.
 */
export function TurnNav({ entries, activeKey, onJump }: TurnNavProps) {
  const railRef = useRef<HTMLElement | null>(null);

  // Keep the active line visible when the rail overflows (many turns).
  useEffect(() => {
    const rail = railRef.current;
    if (!rail || !activeKey) return;
    const node = findLine(rail, activeKey);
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
      const lines = Array.from(rail.querySelectorAll<HTMLButtonElement>("[data-nav-key]"));
      if (lines.length === 0) return;
      const current = lines.findIndex((line) => line.dataset.navKey === activeKey);
      let index: number;
      if (key === "Home") index = 0;
      else if (key === "End") index = lines.length - 1;
      else if (key === "ArrowDown") index = current === -1 ? 0 : Math.min(lines.length - 1, current + 1);
      else index = current === -1 ? lines.length - 1 : Math.max(0, current - 1);
      const next = lines[index];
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
        const meta = navEntryMeta(entry);
        return (
          <Tooltip key={entry.key}>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                className="turn-nav-item group/nav h-[16px] w-full flex-none justify-end gap-0 rounded-none px-0 hover:bg-transparent dark:hover:bg-transparent"
                data-nav-key={entry.key}
                data-active={active ? "true" : undefined}
                aria-label={entry.title}
                aria-current={active ? "true" : undefined}
                onClick={() => onJump(entry.key)}
              >
                <span
                  className={cn(
                    "turn-nav-bar block h-[2px] rounded-full transition-[width] duration-200 ease-out group-focus-visible/nav:w-[18px] motion-reduce:transition-none",
                    active
                      ? "w-[18px] bg-primary"
                      : "w-[10px] bg-input group-hover/nav:w-[18px]",
                    entry.hasError && !active && "bg-destructive",
                  )}
                  aria-hidden="true"
                />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="left" sideOffset={8} className="w-64 max-w-64 flex-col items-start gap-1">
              <span className="font-medium">#{entry.number}</span>
              <span className="line-clamp-2 w-full text-background/80">{entry.text || "（无用户消息）"}</span>
              {entry.answer && <span className="line-clamp-2 w-full text-background/60">{entry.answer}</span>}
              {meta && <span className="w-full text-background/60">{meta}</span>}
            </TooltipContent>
          </Tooltip>
        );
      })}
    </nav>
  );
}
