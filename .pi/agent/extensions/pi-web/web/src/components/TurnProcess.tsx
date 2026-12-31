import { memo } from "react";
import type { Turn } from "../turns.ts";
import { TURN_FOLD_HINT, turnFoldAria, turnFoldLabel, turnFoldMeta, turnProcessMeta } from "../turns.ts";
import { turnFoldKey } from "../collapse.ts";
import { hashString } from "../format.ts";
import { ChevronRight, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ConversationItemView } from "./MessageItems.tsx";
import { useFoldValue } from "./useFold.ts";

/**
 * The collapsible intermediate process of one turn: every item between the user
 * message and the turn's final answer (thinking blocks, tool cards, custom /
 * telecom messages, compaction dividers, assistant commentary).
 *
 * Default: COLLAPSED into one `已折叠 N 步，点击展开 · 3 工具 · 1 命令 · 12.4s`
 * row, remembered per session + turn in the fold store (which lives in the
 * render layer and never touches `ConversationState` / `reconcileSnapshot`).
 * While the turn is still running the fallback is expanded instead — a running
 * turn may never hide its live tool card — and it folds itself as soon as the
 * turn finishes; an explicit click always wins over that default.
 *
 * Tailwind + shadcn `Button` head; `.turn-process-head` / `.turn-process-hint`
 * stay as the ≤820px touch-padding and ≤480px hint hooks in `styles.css`, and
 * `.turn-process-body[hidden]` keeps the folded body out of layout while the
 * element stays in the DOM so `aria-controls` always resolves.
 */
export const TurnProcess = memo(function TurnProcess({
  turn,
  sessionId,
  running,
}: {
  turn: Turn;
  sessionId: string;
  /** The turn still has work in flight (see `isTurnRunning`). */
  running: boolean;
}) {
  const [open, setOpen] = useFoldValue(sessionId, turnFoldKey(turn.key), running);
  if (turn.process.length === 0) return null;
  const meta = turnFoldMeta(turn, running);
  // Mouse tooltip: the action plus the tool overview (`aria-label` already
  // carries the full sentence, so the title stays short and does not repeat it).
  const title = [open ? "点击折叠" : "点击展开", turnProcessMeta(turn)].filter(Boolean).join(" · ");
  const bodyId = `turn-process-body-${hashString(turn.key)}`;
  return (
    <div
      className="flex min-w-0 flex-col gap-3"
      data-fold-state={open ? "open" : "closed"}
      data-turn-error={turn.hasError ? "true" : undefined}
      data-turn-running={running ? "true" : undefined}
      aria-busy={running || undefined}
    >
      <Button
        type="button"
        variant="ghost"
        className={cn(
          "turn-process-head h-auto max-w-full min-w-0 justify-start gap-[7px] self-start rounded-full border bg-card px-2.5 py-[3px] pl-[7px] text-left text-[11.5px] leading-[1.5] font-normal whitespace-nowrap text-muted-foreground transition-colors hover:border-input hover:bg-accent hover:text-foreground aria-expanded:bg-card aria-expanded:text-muted-foreground",
          open ? "border-border" : "border-input",
          turn.hasError && "border-destructive-border",
        )}
        aria-expanded={open}
        aria-controls={bodyId}
        aria-label={turnFoldAria(turn, open, running)}
        title={title}
        onClick={() => setOpen(!open)}
      >
        <ChevronRight className={cn("chevron size-[13px]", open && "open")} aria-hidden="true" />
        {running && <LoaderCircle className="size-3 animate-spin text-primary" aria-hidden="true" />}
        <span
          className={cn(
            "turn-process-label flex-none font-medium whitespace-nowrap",
            open ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {turnFoldLabel(turn, open)}
        </span>
        {!open && (
          <span className="turn-process-hint flex-none text-[11px] whitespace-nowrap text-faint group-hover/button:text-muted-foreground">
            {TURN_FOLD_HINT}
          </span>
        )}
        {meta && (
          <span
            className={cn(
              "turn-process-meta min-w-0 flex-auto truncate font-mono text-[10.5px] whitespace-nowrap",
              turn.hasError
                ? "text-destructive-foreground"
                : "text-faint group-hover/button:text-muted-foreground",
            )}
          >
            {meta}
          </span>
        )}
      </Button>
      {/* The body element stays in the DOM (so `aria-controls` always resolves)
          while its children only mount when open. */}
      <div
        className="turn-process-body ml-0.5 flex min-w-0 flex-col gap-4 border-l-2 border-border pl-3"
        id={bodyId}
        hidden={!open}
      >
        {open &&
          turn.process.map((item) => <ConversationItemView key={item.id} item={item} sessionId={sessionId} />)}
      </div>
    </div>
  );
});
