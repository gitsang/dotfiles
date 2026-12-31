import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ChevronRight, Folder, FolderOpen } from "lucide-react";
import type { ImportableSession } from "../types.ts";
import {
  flattenSessionTree,
  toTreeNavKey,
  treeIndentLevel,
  treeNavTarget,
  type SessionTreeNode,
} from "../sessionTree.ts";
import { cn } from "@/lib/utils";
import { HighlightedText, ImportableRow } from "./ImportableRow.tsx";

/**
 * The Import dialog's **file-tree view** (Phase 2c-2): the rows the dialog
 * loaded projected onto a directory tree by `cwd` (`sessionTree.ts`).
 *
 * Flat `role="treeitem"` rows (no nested groups), so every row carries
 * `aria-level` / `aria-posinset` / `aria-setsize` and folder rows also
 * `aria-expanded`. Folder rows are real `<button>`s (Enter/Space + click toggle
 * them); session rows wrap the shared `ImportableRow` (`aria-selected`).
 *
 * Keyboard: one roving tab stop over the visible rows (`tabIndex=0` on the
 * focused row, `-1` on the rest). Arrow keys resolve through `treeNavTarget`:
 * Up/Down move, Home/End jump, Right expands a folder (then enters its first
 * child), Left collapses it (or jumps to the parent folder). Enter/Space on a
 * session row selects it. Keys pressed inside a row's Open/Import button are
 * left to the button (`event.target` is not a treeitem).
 *
 * Indentation is `6px + level * var(--import-tree-indent)` capped by
 * `treeIndentLevel` (depth > 6 stops indenting) so deep paths cannot squeeze
 * the label on a 390px screen; `--import-tree-indent` is the one custom
 * property in `.import-tree` in `styles.css` (14px desktop / 10px ≤640px).
 */
export interface ImportTreeProps {
  tree: readonly SessionTreeNode[];
  expanded: ReadonlySet<string>;
  /** Current search query — highlights the folder names and row titles. */
  query: string;
  selectedId: string | null;
  /** An import/switch is in flight: row selection + Import are locked. */
  busy: boolean;
  /** Row id of the in-flight import (the row shows `Starting…`), or null. */
  pendingImportId: string | null;
  /** The dialog is reloading the list (`aria-busy`). */
  loading: boolean;
  onToggle: (id: string, expand: boolean) => void;
  onSelect: (id: string) => void;
  onOpenSession: (id: string) => void;
  onImport: (row: ImportableSession) => void;
}

const FOLDER_CLASS = [
  "flex w-full min-w-0 items-center gap-1.5 rounded-sm border border-transparent py-1.5 pr-2",
  "text-left text-[12.5px] text-foreground hover:bg-accent",
  "focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary-strong",
  "max-[820px]:min-h-10",
].join(" ");

export function ImportTree({
  tree,
  expanded,
  query,
  selectedId,
  busy,
  pendingImportId,
  loading,
  onToggle,
  onSelect,
  onOpenSession,
  onImport,
}: ImportTreeProps) {
  const rows = useMemo(() => flattenSessionTree(tree, expanded), [tree, expanded]);
  const [focusIndex, setFocusIndex] = useState(0);
  const rowRefs = useRef<(HTMLElement | null)[]>([]);
  // Keep the ref array in step with the visible row count (the row callbacks
  // rewrite their slot on every render; trimming the tail closes the window
  // where a stale, already-unmounted node still sits at an index >= rows.length).
  useEffect(() => {
    rowRefs.current.length = rows.length;
  }, [rows]);
  const activeIndex = rows.length === 0 ? 0 : Math.min(Math.max(0, focusIndex), rows.length - 1);

  const indexOfTarget = (target: EventTarget | null): number =>
    target instanceof HTMLElement ? rowRefs.current.findIndex((node) => node === target) : -1;

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = indexOfTarget(event.target);
    if (index < 0) return; // a row action button keeps its own keys
    const row = rows[index];
    if (!row) return;
    if (event.key === "Enter" || event.key === " ") {
      // Folder rows are `<button>`s: their own click toggles them natively.
      if (row.kind !== "session" || !row.session) return;
      event.preventDefault();
      setFocusIndex(index);
      if (!busy) onSelect(row.session.id);
      return;
    }
    const key = toTreeNavKey(event.key);
    if (!key) return;
    const move = treeNavTarget(rows, index, key);
    if (!move) {
      // Swallow the arrow keys at the edges so the dialog does not scroll.
      if (key === "ArrowDown" || key === "ArrowUp") event.preventDefault();
      return;
    }
    event.preventDefault();
    if (move.toggle) onToggle(move.toggle.id, move.toggle.expand);
    // Every row is focusable (`tabIndex=-1`); the state update makes the target
    // row the single `tabIndex=0` stop on the next render.
    setFocusIndex(move.focusIndex);
    rowRefs.current[move.focusIndex]?.focus();
  };

  return (
    <div
      role="tree"
      aria-label="Saved sessions by directory"
      aria-busy={loading}
      className="import-tree flex min-h-0 min-w-0 flex-1 flex-col gap-0.5 overflow-y-auto p-0.5"
      onKeyDown={handleKeyDown}
      onFocus={(event) => {
        const index = indexOfTarget(event.target);
        if (index >= 0) setFocusIndex(index);
      }}
    >
      {rows.map((row, index) => {
        const tabIndex = index === activeIndex ? 0 : -1;
        if (row.kind === "folder" && row.node) {
          const node = row.node;
          const open = row.expanded === true;
          const tooltip =
            node.ownCount !== node.totalCount
              ? `${node.path || node.name} · ${node.ownCount} here, ${node.totalCount} in total`
              : node.path || node.name;
          return (
            <button
              key={row.key}
              type="button"
              role="treeitem"
              ref={(element) => {
                rowRefs.current[index] = element;
              }}
              aria-expanded={open}
              aria-level={row.depth + 1}
              aria-posinset={row.posInSet}
              aria-setsize={row.setSize}
              tabIndex={tabIndex}
              title={tooltip}
              style={{ paddingInlineStart: `calc(6px + ${treeIndentLevel(row.depth)} * var(--import-tree-indent))` }}
              className={FOLDER_CLASS}
              onClick={() => onToggle(node.id, !open)}
            >
              <ChevronRight className={cn("chevron size-[13px] shrink-0 text-faint", open && "open")} aria-hidden="true" />
              {open ? (
                <FolderOpen className="size-3.5 shrink-0 text-faint" aria-hidden="true" />
              ) : (
                <Folder className="size-3.5 shrink-0 text-faint" aria-hidden="true" />
              )}
              <span className="min-w-0 flex-1 truncate font-semibold">
                <HighlightedText text={node.name} query={query} />
              </span>
              <span className="flex-none text-[10.5px] text-faint tabular-nums">{node.totalCount}</span>
            </button>
          );
        }
        const session = row.session;
        if (!session) return null;
        return (
          <ImportableRow
            key={row.key}
            row={session}
            selected={selectedId === session.id}
            busy={busy}
            pending={pendingImportId === session.id}
            query={query}
            role="treeitem"
            ariaLevel={row.depth + 1}
            ariaPosInSet={row.posInSet}
            ariaSetSize={row.setSize}
            tabIndex={tabIndex}
            indentLevel={row.depth}
            rowRef={(element) => {
              rowRefs.current[index] = element;
            }}
            onSelect={onSelect}
            onOpenSession={onOpenSession}
            onImport={onImport}
          />
        );
      })}
    </div>
  );
}
