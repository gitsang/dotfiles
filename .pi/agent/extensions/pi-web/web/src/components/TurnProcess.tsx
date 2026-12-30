import { memo } from "react";
import type { Turn } from "../turns.ts";
import { turnProcessLabel, turnProcessMeta } from "../turns.ts";
import { turnFoldKey } from "../collapse.ts";
import { ChevronIcon } from "./Icons.tsx";
import { ConversationItemView } from "./MessageItems.tsx";
import { useFoldValue } from "./useFold.ts";

/**
 * The collapsible intermediate process of one turn: every item between the user
 * message and the turn's final answer (thinking blocks, tool cards, custom /
 * telecom messages, compaction dividers, assistant commentary).
 *
 * Default: EXPANDED, with a single click folding the whole group into one
 * `本轮过程 · N 步 · tools · duration` row. A running tool card or an error
 * must never be hidden by default (a collapsed turn would look frozen), so the
 * fold is always an explicit choice; it is remembered per session + turn in the
 * fold store, which lives in the render layer and never touches
 * `ConversationState` / `reconcileSnapshot`.
 */
export const TurnProcess = memo(function TurnProcess({ turn, sessionId }: { turn: Turn; sessionId: string }) {
  const [open, setOpen] = useFoldValue(sessionId, turnFoldKey(turn.key), true);
  if (turn.process.length === 0) return null;
  const meta = turnProcessMeta(turn);
  return (
    <div className={`turn-process${open ? "" : " collapsed"}`}>
      <button
        type="button"
        className="turn-process-head"
        aria-expanded={open}
        title={open ? "Collapse this turn's process" : "Expand this turn's process"}
        onClick={() => setOpen(!open)}
      >
        <ChevronIcon open={open} size={13} />
        <span className="turn-process-label">{turnProcessLabel(turn)}</span>
        {meta && <span className="turn-process-meta">{meta}</span>}
      </button>
      {open && (
        <div className="turn-process-body">
          {turn.process.map((item) => (
            <ConversationItemView key={item.id} item={item} sessionId={sessionId} />
          ))}
        </div>
      )}
    </div>
  );
});
