import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { ImportableSession, SessionSummary } from "../types.ts";
import type { ActionResult } from "../launch.ts";
import {
  IMPORTABLE_DIALOG_LIMIT,
  INITIAL_IMPORT_FLOW,
  filterImportable,
  groupImportableByCwd,
  importFlowReducer,
  importableRowStatus,
} from "../importable.ts";
import { guessHomeDir } from "../launch.ts";
import {
  DEFAULT_IMPORT_VIEW,
  allNodeIds,
  buildSessionTree,
  isImportView,
  resolveExpanded,
  toggleExpanded,
  type ImportView,
} from "../sessionTree.ts";
import { basename, shortCwd } from "../format.ts";
import { describeError } from "../api.ts";
import { FolderTree, List, RefreshCw } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { AppDialog } from "./kit/Dialog.tsx";
import { Btn } from "./kit/Btn.tsx";
import { Field } from "./kit/Field.tsx";
import { IconButton } from "./kit/IconButton.tsx";
import { ImportableRow } from "./ImportableRow.tsx";
import { ImportTree } from "./ImportTree.tsx";

export interface ImportDialogProps {
  onClose: () => void;
  /** `GET /api/sessions/importable?q=&limit=` (metadata only, never message content). */
  loadImportable: (query: string) => Promise<ImportableSession[]>;
  /** Direct open for a row that is already live in this daemon. */
  onOpenSession: (id: string) => void;
  /** `POST /api/sessions/import { id }` — resume in a new tmux CLI window. */
  onImport: (row: ImportableSession) => Promise<ActionResult>;
  /** `POST /api/sessions/:id/resume-into { target }` — switch an existing live CLI. */
  onResumeInto: (row: ImportableSession, target: SessionSummary) => Promise<ActionResult>;
  /** Live sessions that can be chosen as the `resume-into` target. */
  liveSessions: SessionSummary[];
}

const SEARCH_DEBOUNCE_MS = 250;

/** Inline `<code>` chip in the description (`pi-web`). */
const CODE_CLASS = "rounded border border-border bg-[var(--code-inline-bg)] px-1 py-px font-mono text-xs";

/** shadcn `Select` trigger: 36px desktop (matches the dialog's `Input`), ≥40px touch. */
const SELECT_CLASS =
  "data-[size=default]:h-9 w-full max-w-full min-w-0 px-2 py-1.5 text-[13px] max-[820px]:min-h-10";

/** Dialog card box: 720px wide, fixed height so the row area scrolls; phone bottom sheet. */
const DIALOG_CLASS = [
  "grid-rows-[auto_1fr_auto] gap-0 overflow-hidden p-0",
  "w-[min(720px,100%)] max-w-[calc(100%-2rem)] sm:max-w-[720px]",
  "h-[min(620px,calc(var(--app-h,100dvh)-32px))]",
  "max-sm:top-auto max-sm:bottom-0 max-sm:h-[calc(var(--app-h,100dvh)-12px)]",
  "max-sm:w-full max-sm:max-w-none max-sm:translate-y-0 max-sm:rounded-t-2xl max-sm:rounded-b-none",
].join(" ");

/** The scrollable row area (list + tree share it; `import-tree` carries `--import-tree-indent`). */
const LIST_CLASS = "flex min-h-0 min-w-0 flex-1 flex-col gap-2.5 overflow-y-auto p-0.5";

/** View switcher items: one tab stop (Radix radiogroup), 30px desktop / 40px touch. */
const VIEW_TOGGLE_CLASS = [
  "h-[30px] w-[30px] min-w-0 rounded-sm px-0 text-muted-foreground hover:bg-accent hover:text-foreground",
  "data-[state=on]:bg-primary-soft data-[state=on]:text-primary",
  "dark:data-[state=on]:bg-primary-soft dark:data-[state=on]:text-primary",
  "max-[820px]:h-10 max-[820px]:w-10",
].join(" ");

const EMPTY_CLASS = "px-2.5 py-[22px] text-center text-[12.5px] text-faint";
const GROUP_CLASS = "import-group flex flex-col gap-1";
const GROUP_HEAD_CLASS =
  "import-group-head flex min-w-0 items-baseline gap-[7px] px-1 py-0.5 text-[11.5px] text-muted-foreground";

/**
 * Import a saved session from disk (CLI Live only). Lists metadata only
 * (`title`, id, time, messageCount, size, cwd) — no message preview.
 *
 * Migrated onto the kit `AppDialog` (Phase 2c-2): `role="dialog"` +
 * `aria-modal="true"` (the shell's Escape handlers key on `[aria-modal="true"]`
 * and stand down while it is open), `aria-labelledby` → the heading, focus
 * trapped inside and returned to the opener (the header **Import** button) on
 * close, `Escape` / outside click / the close button close it — all swallowed
 * while an import or switch is in flight (`busy`) and `Escape` never closing
 * from a text field (the search box owns the key, the shared `AppDialog` rule).
 *
 * Two projections of the same loaded rows, switchable in the toolbar (D1: the
 * choice is **not** persisted — every open starts on the list view):
 *  - **List** — `groupImportableByCwd` groups, the pre-tree behaviour.
 *  - **Tree** — `buildSessionTree` (`sessionTree.ts`): directories by `cwd`,
 *    common prefixes collapsed, `~` first / `(no cwd)` last, expandable,
 *    roving-tabindex keyboard navigation; a non-empty search expands every
 *    node and highlights the literal hits.
 * Both views share the selection (looked up in the loaded `rows` — the last
 * server answer — not in the view's row list, so switching views keeps it and
 * the Resume-into footer stays visible), the in-flight import/switch state and
 * the error banner.
 */
export function ImportDialog({
  onClose,
  loadImportable,
  onOpenSession,
  onImport,
  onResumeInto,
  liveSessions,
}: ImportDialogProps) {
  const [query, setQuery] = useState("");
  const [loadedQuery, setLoadedQuery] = useState<string | null>(null);
  const [rows, setRows] = useState<ImportableSession[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [targetId, setTargetId] = useState("");
  const [reloadTick, setReloadTick] = useState(0);
  const [view, setView] = useState<ImportView>(DEFAULT_IMPORT_VIEW);
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const [flow, dispatch] = useReducer(importFlowReducer, INITIAL_IMPORT_FLOW);
  const requestSeq = useRef(0);

  const busy = flow.phase === "importing" || flow.phase === "switching";
  const loading = flow.phase === "loading";
  const pendingImportId = flow.phase === "importing" ? flow.pendingId : null;

  useEffect(() => {
    let cancelled = false;
    const seq = ++requestSeq.current;
    const timer = window.setTimeout(() => {
      dispatch({ type: "load_start" });
      void loadImportable(query)
        .then((list) => {
          if (cancelled || seq !== requestSeq.current) return;
          setRows(list);
          setLoadedQuery(query);
          dispatch({ type: "load_success" });
        })
        .catch((error) => {
          if (cancelled || seq !== requestSeq.current) return;
          dispatch({ type: "load_error", error: describeError(error, "Could not list saved sessions") });
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, reloadTick, loadImportable]);

  // While a new search is in flight, narrow the previous result client-side for
  // instant feedback; once the server answered for this query its rows are used
  // as-is (the server also matches name/preview fields the rows do not carry).
  const visibleRows = useMemo(
    () => (loadedQuery === query ? rows : filterImportable(rows, query)),
    [rows, loadedQuery, query],
  );
  const groups = useMemo(() => groupImportableByCwd(visibleRows), [visibleRows]);
  const selectedRow = selectedId ? (rows.find((row) => row.id === selectedId) ?? null) : null;
  const target = useMemo(
    () => liveSessions.find((session) => session.id === targetId) ?? liveSessions[0] ?? null,
    [liveSessions, targetId],
  );

  // The tree is built from the visible rows; the home guess uses the whole
  // result so `~` does not flip to an absolute path while a search is running.
  const home = useMemo(() => guessHomeDir(rows.map((row) => row.cwd)), [rows]);
  const tree = useMemo(
    () => (view === "tree" ? buildSessionTree(visibleRows, { home }) : []),
    [view, visibleRows, home],
  );
  const searching = query.trim().length > 0;
  // A non-empty search expands the whole tree; clearing it restores the
  // defaults + the user's expand/collapse overrides.
  const expanded = useMemo(
    () => (searching ? new Set(allNodeIds(tree)) : resolveExpanded(tree, overrides)),
    [searching, tree, overrides],
  );

  const reload = useCallback(() => setReloadTick((tick) => tick + 1), []);
  const selectRow = useCallback((id: string) => setSelectedId(id), []);
  const toggleNode = useCallback(
    (id: string, open: boolean) => {
      if (searching) return;
      setOverrides((previous) => toggleExpanded(previous, id, open));
    },
    [searching],
  );
  const handleViewChange = useCallback((next: string) => {
    if (isImportView(next)) setView(next);
  }, []);

  const runImport = useCallback(
    async (row: ImportableSession) => {
      if (busy) return;
      setSelectedId(row.id);
      dispatch({ type: "import_start", id: row.id });
      const result = await onImport(row);
      if (result.ok) {
        dispatch({ type: "action_success" });
        return;
      }
      dispatch({ type: "action_error", error: result.error ?? "Could not import the session" });
      reload();
    },
    [busy, onImport, reload],
  );
  const importRow = useCallback(
    (row: ImportableSession) => {
      void runImport(row);
    },
    [runImport],
  );

  const runSwitch = useCallback(async () => {
    if (busy || !selectedRow || !target) return;
    dispatch({ type: "switch_start", id: selectedRow.id });
    const result = await onResumeInto(selectedRow, target);
    if (result.ok) {
      dispatch({ type: "action_success" });
      return;
    }
    dispatch({ type: "action_error", error: result.error ?? "Could not switch session" });
    reload();
  }, [busy, selectedRow, target, onResumeInto, reload]);

  const emptyText = loading
    ? "Loading saved sessions…"
    : searching
      ? `No sessions match “${query.trim()}”.`
      : "No saved sessions on disk yet.";
  const truncated = rows.length >= IMPORTABLE_DIALOG_LIMIT;
  const listLabel = view === "tree" ? "Saved sessions by directory" : "Saved sessions";

  return (
    <AppDialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      titleId="import-dialog-title"
      descriptionId="import-dialog-description"
      title="Import session"
      description={
        <>
          Sessions saved on disk. Import resumes one in a new pi CLI window (tmux session{" "}
          <code className={CODE_CLASS}>pi-web</code>), or switch a live CLI to it. Metadata only — no message preview.
        </>
      }
      closeLabel="Close"
      busy={busy}
      className={DIALOG_CLASS}
      headerClassName="flex-none border-b border-border pt-3 pr-2.5 pb-2.5 pl-4"
      bodyClassName="flex min-h-0 min-w-0 flex-col gap-2 overflow-hidden px-4 pt-3 pb-3"
      footer={
        <div className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 border-t border-border px-4 py-2.5">
          <span className="text-[11.5px] text-faint">
            {visibleRows.length} {visibleRows.length === 1 ? "session" : "sessions"} · click a row to select it
          </span>
          {truncated && (
            <span className="text-[11.5px] text-faint">
              Showing the {IMPORTABLE_DIALOG_LIMIT} most recent sessions — refine the search.
            </span>
          )}
          <div className="ml-auto flex items-center gap-2">
            <Btn variant="ghost" size="default" onClick={onClose} disabled={busy}>
              Close
            </Btn>
          </div>
        </div>
      }
    >
      <div className="flex flex-none items-center gap-2" role="group" aria-label="Import toolbar">
        <Input
          id="import-dialog-search"
          type="search"
          placeholder="Search title, id, cwd, path…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          disabled={busy}
          autoFocus
          spellCheck={false}
          aria-label="Search saved sessions"
          className="h-9 min-w-0 flex-1 text-[13px] md:text-[13px]"
        />
        {loading && <span className="spinner flex-none text-muted-foreground" aria-label="Loading sessions" />}
        <ToggleGroup
          type="single"
          value={view}
          onValueChange={handleViewChange}
          aria-label="Import view"
          className="flex-none"
        >
          <ToggleGroupItem value="list" aria-label="List view" title="List view" className={VIEW_TOGGLE_CLASS}>
            <List aria-hidden="true" />
          </ToggleGroupItem>
          <ToggleGroupItem value="tree" aria-label="Tree view" title="Tree view" className={VIEW_TOGGLE_CLASS}>
            <FolderTree aria-hidden="true" />
          </ToggleGroupItem>
        </ToggleGroup>
        <IconButton
          label="Refresh saved sessions"
          icon={<RefreshCw />}
          onClick={reload}
          disabled={busy}
          className="flex-none"
        />
      </div>
      {flow.error && (
        <div
          className="flex-none rounded-sm border border-destructive-border bg-[var(--bg-error)] px-2.5 py-[7px] text-[12.5px] leading-[1.45] break-words text-destructive-foreground"
          role="alert"
        >
          {flow.error}
        </div>
      )}
      {visibleRows.length === 0 ? (
        <div
          role={view === "tree" ? "tree" : "listbox"}
          aria-label={listLabel}
          aria-busy={loading}
          className={cn(LIST_CLASS, view === "tree" && "import-tree")}
        >
          <div className={EMPTY_CLASS}>{emptyText}</div>
        </div>
      ) : view === "tree" ? (
        <ImportTree
          tree={tree}
          expanded={expanded}
          query={query}
          selectedId={selectedId}
          busy={busy}
          pendingImportId={pendingImportId}
          loading={loading}
          onToggle={toggleNode}
          onSelect={selectRow}
          onOpenSession={onOpenSession}
          onImport={importRow}
        />
      ) : (
        <div role="listbox" aria-label="Saved sessions" aria-busy={loading} className={LIST_CLASS}>
          {groups.map((group) => (
            <div className={GROUP_CLASS} key={group.cwd}>
              <div className={GROUP_HEAD_CLASS} title={group.cwd}>
                <span className="import-group-name truncate font-semibold text-foreground">
                  {group.project || basename(group.cwd) || group.cwd}
                </span>
                <span className="import-group-cwd min-w-0 flex-1 truncate font-mono text-[10.5px] text-faint">
                  {shortCwd(group.cwd)}
                </span>
                <span className="import-group-count flex-none text-[10.5px] text-faint">{group.rows.length}</span>
              </div>
              {group.rows.map((row) => (
                <ImportableRow
                  key={row.id}
                  row={row}
                  selected={selectedId === row.id}
                  busy={busy}
                  pending={pendingImportId === row.id}
                  query={query}
                  role="option"
                  onSelect={selectRow}
                  onOpenSession={onOpenSession}
                  onImport={importRow}
                />
              ))}
            </div>
          ))}
        </div>
      )}
      {selectedRow && !selectedRow.live && importableRowStatus(selectedRow).switchable && liveSessions.length > 0 && (
        <div className="flex flex-none flex-col gap-2 border-t border-border pt-2 sm:flex-row sm:items-end">
          <Field label="Resume into a live CLI" htmlFor="import-resume-target" className="min-w-0 flex-1">
            <Select value={target?.id ?? ""} onValueChange={setTargetId} disabled={busy}>
              <SelectTrigger
                id="import-resume-target"
                className={SELECT_CLASS}
                aria-label="Target live CLI session"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {liveSessions.map((session) => (
                  <SelectItem key={session.id} value={session.id}>
                    {session.title || session.id} · {shortCwd(session.cwd)}
                    {session.pid ? ` · pid ${session.pid}` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Btn
            variant="ghost"
            size="sm"
            disabled={busy || !target}
            title="Switch the selected live pi CLI to this session (switch_session)"
            onClick={() => void runSwitch()}
          >
            {busy && flow.phase === "switching" && flow.pendingId === selectedRow.id ? (
              <>
                <span className="spinner spinner-xs" aria-hidden="true" /> Switching…
              </>
            ) : (
              "Switch session"
            )}
          </Btn>
        </div>
      )}
      {selectedRow && !selectedRow.live && importableRowStatus(selectedRow).switchable && liveSessions.length === 0 && (
        <p className="flex-none text-[11.5px] leading-[1.45] text-faint">
          No live CLI sessions to switch into — Import starts a new tmux window.
        </p>
      )}
    </AppDialog>
  );
}
