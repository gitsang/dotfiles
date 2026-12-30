import { memo } from "react";
import type { Turn } from "../turns.ts";
import { TURN_FOLD_HINT, turnFoldAria, turnFoldLabel, turnFoldMeta, turnProcessMeta } from "../turns.ts";
import { turnFoldKey } from "../collapse.ts";
import { hashString } from "../format.ts";
import { ChevronIcon } from "./Icons.tsx";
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
      className={`turn-process${open ? "" : " collapsed"}${running ? " running" : ""}${turn.hasError ? " has-error" : ""}`}
      data-fold-state={open ? "open" : "closed"}
      aria-busy={running || undefined}
    >
      <button
        type="button"
        className="turn-process-head"
        aria-expanded={open}
        aria-controls={bodyId}
        aria-label={turnFoldAria(turn, open, running)}
        title={title}
        onClick={() => setOpen(!open)}
      >
        <ChevronIcon open={open} size={13} />
        {running && <span className="spinner turn-process-spinner" />}
        <span className="turn-process-label">{turnFoldLabel(turn, open)}</span>
        {!open && <span className="turn-process-hint">{TURN_FOLD_HINT}</span>}
        {meta && <span className="turn-process-meta">{meta}</span>}
      </button>
      {/* The body element stays in the DOM (so `aria-controls` always resolves)
          while its children only mount when open. */}
      <div className="turn-process-body" id={bodyId} hidden={!open}>
        {open &&
          turn.process.map((item) => <ConversationItemView key={item.id} item={item} sessionId={sessionId} />)}
      </div>
    </div>
  );
});
