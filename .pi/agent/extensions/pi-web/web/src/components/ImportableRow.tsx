import type * as React from "react";
import type { ImportableSession } from "../types.ts";
import { importableRowStatus } from "../importable.ts";
import { formatBytes, formatRelativeTime, truncate } from "../format.ts";
import { highlightParts, treeIndentLevel } from "../sessionTree.ts";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { Btn } from "./kit/Btn.tsx";

/**
 * One saved session row, shared by both Import dialog views: the flat list
 * (`role="option"`) and the file tree (`role="treeitem"` + roving tabindex).
 *
 * Behaviour kept from the hand-written dialog: clicking the row selects it
 * (unless an import/switch is in flight), a `live` row gets an **Open** button
 * that opens it directly, a `foreign` row keeps **Import** disabled (another pi
 * process holds the session), and an idle row imports into a new tmux window
 * (`Starting…` + spinner while the action is in flight).
 *
 * Styling is Tailwind + the token bridge (`bg-secondary` = `--bg-elev-2`,
 * `bg-accent` = `--bg-hover`, `border-primary-strong` = `--accent-strong`) and
 * shadcn `Badge` / kit `Btn`: the old `.import-*` / `.badge*` CSS is gone. The
 * `import-row*` class names stay as **sampling hooks** only (no stylesheet rule
 * keys on them) — `importDialog.test.ts` pins the set.
 */
export interface ImportableRowProps {
  row: ImportableSession;
  selected: boolean;
  /** An import/switch is in flight: row selection and actions are locked. */
  busy: boolean;
  /** This row is the in-flight import: the Import button shows `Starting…`. */
  pending: boolean;
  /** Search query for the title / id highlight (`<mark>`). */
  query?: string;
  /** `option` in the list view, `treeitem` in the tree view. */
  role: "option" | "treeitem";
  ariaLevel?: number;
  ariaPosInSet?: number;
  ariaSetSize?: number;
  /** Tree rows take part in the roving tabindex (`0` on the single tab stop). */
  tabIndex?: number;
  /** Tree rows indent by `6px + level * var(--import-tree-indent)`. */
  indentLevel?: number;
  rowRef?: React.Ref<HTMLDivElement>;
  onSelect: (id: string) => void;
  onOpenSession: (id: string) => void;
  onImport: (row: ImportableSession) => void;
}

const ROW_CLASS =
  "import-row flex cursor-pointer items-center gap-2.5 rounded-sm border px-2.5 py-[7px] max-[820px]:px-2.5 max-[820px]:py-[9px]";

/** Render `text` with the literal (case-insensitive) query hit wrapped in `<mark>` — never HTML. */
export function HighlightedText({ text, query }: { text: string; query?: string }) {
  const parts = query ? highlightParts(text, query) : [{ text, match: false }];
  return (
    <>
      {parts.map((part, index) =>
        part.match ? (
          <mark key={index} className="rounded-[3px] bg-primary-soft px-px text-primary">
            {part.text}
          </mark>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  );
}

export function ImportableRow({
  row,
  selected,
  busy,
  pending,
  query,
  role,
  ariaLevel,
  ariaPosInSet,
  ariaSetSize,
  tabIndex,
  indentLevel,
  rowRef,
  onSelect,
  onOpenSession,
  onImport,
}: ImportableRowProps) {
  const status = importableRowStatus(row);
  const title = row.title || "(untitled session)";
  const style =
    indentLevel === undefined
      ? undefined
      : { paddingInlineStart: `calc(6px + ${treeIndentLevel(indentLevel)} * var(--import-tree-indent))` };

  return (
    <div
      ref={rowRef}
      role={role}
      aria-selected={selected}
      aria-level={ariaLevel}
      aria-posinset={ariaPosInSet}
      aria-setsize={ariaSetSize}
      tabIndex={tabIndex}
      style={style}
      className={cn(ROW_CLASS, selected ? "border-primary-strong bg-accent" : "border-border bg-secondary hover:border-input")}
      onClick={() => {
        if (!busy) onSelect(row.id);
      }}
    >
      <div className="import-row-main flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="import-row-title truncate text-[13px] font-medium text-foreground" title={row.title || row.id}>
          <HighlightedText text={title} query={query} />
        </span>
        <span
          className={cn(
            "import-row-meta flex flex-wrap gap-2 text-[11px]",
            // `--text-faint` on the selected `--bg-hover` row is 4.11:1 in the
            // dark palette; step the meta up to `--text-dim` like the fold meta.
            selected ? "text-muted-foreground" : "text-faint",
          )}
        >
          <span className="import-row-id font-mono" title={row.id}>
            <HighlightedText text={truncate(row.id, 18)} query={query} />
          </span>
          <span>
            {row.messageCount} {row.messageCount === 1 ? "msg" : "msgs"}
          </span>
          <span>{formatBytes(row.size)}</span>
          <span title={row.updatedAt}>{formatRelativeTime(row.updatedAt)}</span>
        </span>
      </div>
      <div className="import-row-actions flex flex-none items-center gap-1.5">
        {status.kind === "live" && (
          // `--success` on `--success-soft` over the row's `--bg-elev-2` is
          // 4.41:1 in the light palette (just under AA), so the live chip uses
          // the accent pair, which the palette's AA matrix pins on every row
          // surface (`--accent` is the same green as `--success` in dark).
          <Badge
            variant="secondary"
            className="border-primary-border bg-primary-soft text-[11px] lowercase text-primary"
            title="Live in this pi-web daemon"
          >
            {status.label}
          </Badge>
        )}
        {status.kind === "foreign" && (
          <Badge
            variant="secondary"
            className="border-destructive-border bg-destructive-soft text-[11px] lowercase text-destructive-foreground"
            title="Another pi process holds this session — close it there first"
          >
            {status.label}
          </Badge>
        )}
        {row.live ? (
          <Btn
            variant="ghost"
            size="sm"
            title="Open this live session"
            onClick={(event) => {
              event.stopPropagation();
              onOpenSession(row.id);
            }}
          >
            Open
          </Btn>
        ) : (
          <Btn
            variant="ghost"
            size="sm"
            disabled={busy || !status.importable}
            title={
              status.kind === "foreign"
                ? `Already running in terminal pi process ${status.pid ?? "?"} — close it there first`
                : "Resume this session in a new pi CLI window"
            }
            onClick={(event) => {
              event.stopPropagation();
              onImport(row);
            }}
          >
            {pending ? (
              <>
                <span className="spinner spinner-xs" aria-hidden="true" /> Starting…
              </>
            ) : (
              "Import"
            )}
          </Btn>
        )}
      </div>
    </div>
  );
}
