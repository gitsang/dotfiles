/**
 * Phase 2c-2 contract: the Import dialog is shadcn/ui + Tailwind and gained the
 * file-tree view.
 *
 *  - `ImportDialog` renders the kit `AppDialog` (Radix Dialog: `role="dialog"` +
 *    explicit `aria-modal`, focus trap, Escape, opener restore — all inherited
 *    from `kit/Dialog.tsx`, see `dialogs.test.ts`), shadcn `Input`, a
 *    `ToggleGroup` view switcher and the kit `Btn` / `IconButton` / `Field`.
 *  - The file-tree view (`ImportTree` → `sessionTree.ts`) keeps its ARIA tree
 *    contract: `role="tree"`, flat `role="treeitem"` rows with
 *    `aria-level` / `aria-posinset` / `aria-setsize` / `aria-expanded` /
 *    `aria-selected`, one roving tab stop, and `treeNavTarget` keyboard wiring.
 *  - Search hits render as `<mark>` text nodes (`highlightParts`) — never
 *    `dangerouslySetInnerHTML`.
 *  - Behaviour kept from the hand-written dialog: 250ms debounce, client-side
 *    narrowing, selection looked up in the full `rows`, live → Open, foreign
 *    Import disabled, `Starting…` / `Switching…` spinners, `role="alert"`
 *    error banner, the three empty-state texts and the 200-row hint.
 *  - `importable.ts` (list-view grouping / row status / flow reducer) is
 *    untouched — the tree is a separate pure module.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
/** Source without comments (prose must not trip the class scans). */
const code = (path: string): string =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
const css = read("./styles.css");
const cleanCss = css.replace(/\/\*[\s\S]*?\*\//g, "");

const DIALOG = "./components/ImportDialog.tsx";
const ROW = "./components/ImportableRow.tsx";
const TREE = "./components/ImportTree.tsx";
const PHASE_2C2 = [DIALOG, ROW, TREE] as const;

/** Every quoted string token a source renders or sets as a class. */
function tokens(source: string): string[] {
  const out: string[] = [];
  for (const match of source.matchAll(/"([^"\n]*)"/g)) out.push(...match[1].split(/\s+/));
  for (const match of source.matchAll(/`([^`\n]*)`/g)) {
    out.push(...match[1].replace(/\$\{[^}]*\}/g, " ").split(/\s+/));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Sources: shadcn/kit primitives only
// ---------------------------------------------------------------------------

test("2c-2 components: shadcn/kit primitives, lucide icons, no raw colour or token fallback", () => {
  for (const path of PHASE_2C2) {
    const source = code(path);
    assert.doesNotMatch(source, /<svg/i, `${path} draws its own SVG`);
    assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/, `${path} hard-codes a colour`);
    // `var(--app-h, 100dvh)` is the documented App.tsx-provided fallback; no
    // palette token may carry one.
    assert.doesNotMatch(source, /var\(--(?!app-h\s*,)[a-z0-9-]+\s*,/, `${path} falls back from a token`);
    // No hand-written modal / field / badge primitives and no raw HTML.
    assert.doesNotMatch(source, /dangerouslySetInnerHTML|innerHTML/, `${path} injects no HTML (highlights are <mark>)`);
    assert.doesNotMatch(source, /<style/, `${path} carries no <style> block`);
  }
  // The three files import their icons from lucide-react (no Icons.tsx shim).
  assert.match(code(DIALOG), /import \{ FolderTree, List, RefreshCw \} from "lucide-react"/);
  assert.match(code(TREE), /import \{ ChevronRight, Folder, FolderOpen \} from "lucide-react"/);
  // `importable.ts` (list grouping / row status / flow reducer) stays untouched.
  const importable = code("./importable.ts");
  assert.doesNotMatch(importable, /sessionTree|buildSessionTree|SessionTreeNode/, "the tree is a separate pure module");
  const sessionTree = code("./sessionTree.ts");
  assert.doesNotMatch(sessionTree, /react|document\.|window\./, "sessionTree.ts is pure (no DOM / React)");
  assert.doesNotMatch(sessionTree, /localStorage|StorageLike/, "D1: the view preference is never persisted");
  // No new localStorage key: the settings page still lists exactly five.
  assert.doesNotMatch(code(DIALOG), /localStorage|settingsStorage/);
});

test("ImportDialog: AppDialog shell + Input + ToggleGroup + kit Btn/IconButton/Field", () => {
  const source = code(DIALOG);
  assert.match(source, /import \{ AppDialog \} from "\.\/kit\/Dialog\.tsx"/, "modal shell is the kit AppDialog");
  assert.match(source, /import \{ Input \} from "@\/components\/ui\/input"/, "search field is the shadcn Input");
  assert.match(source, /import \{ ToggleGroup, ToggleGroupItem \} from "@\/components\/ui\/toggle-group"/, "view switcher is the shadcn ToggleGroup");
  assert.match(source, /import \{ Field \} from "\.\/kit\/Field\.tsx"/, "Resume-into field uses the kit Field");
  assert.match(source, /import \{ Btn \} from "\.\/kit\/Btn\.tsx"/);
  assert.match(source, /import \{ IconButton \} from "\.\/kit\/IconButton\.tsx"/);
  assert.match(source, /import \{ ImportTree \} from "\.\/ImportTree\.tsx"/);
  assert.match(source, /import \{ ImportableRow \} from "\.\/ImportableRow\.tsx"/);

  // Dialog shell contract: heading, description, close label, busy lock, Escape → onClose.
  assert.match(source, /<AppDialog\s+open\s+onOpenChange=\{\(next\) => \{\s+if \(!next\) onClose\(\);/, "cancel/Escape funnels through onOpenChange");
  assert.match(source, /titleId="import-dialog-title"/);
  assert.match(source, /descriptionId="import-dialog-description"/);
  assert.match(source, /title="Import session"/);
  assert.match(source, /Metadata only — no message preview\./);
  assert.match(source, /closeLabel="Close"/);
  assert.match(source, /busy=\{busy\}/);
  assert.match(source, /const busy = flow\.phase === "importing" \|\| flow\.phase === "switching";/, "busy = import/switch in flight");
  assert.doesNotMatch(source, /role="dialog"|aria-modal|aria-labelledby="import-dialog-title"|className="modal-/, "no hand-rolled modal shell");
  // Phone bottom sheet in Tailwind, same breakpoint as the migrated dialogs.
  assert.match(source, /max-sm:top-auto max-sm:bottom-0 max-sm:h-\[calc\(var\(--app-h,100dvh\)-12px\)\]/);
  assert.match(source, /max-sm:rounded-t-2xl max-sm:rounded-b-none/);
});

test("ImportDialog: toolbar — debounced search, view ToggleGroup, refresh icon button", () => {
  const source = code(DIALOG);
  // Search: same placeholder / aria-label, 250ms debounce, client narrowing.
  assert.match(source, /const SEARCH_DEBOUNCE_MS = 250;/);
  assert.match(source, /placeholder="Search title, id, cwd, path…"/);
  assert.match(source, /aria-label="Search saved sessions"/);
  assert.match(source, /<Input\s+id="import-dialog-search"\s+type="search"/);
  assert.match(source, /autoFocus/, "the search field is focused on open");
  assert.match(source, /disabled=\{busy\}/, "the field locks while an action is in flight");
  assert.match(source, /window\.setTimeout\(\(\) => \{\s+dispatch\(\{ type: "load_start" \}\);/, "debounced load unchanged");
  assert.match(source, /if \(cancelled \|\| seq !== requestSeq\.current\) return;/, "stale response guard unchanged");
  assert.match(source, /loadedQuery === query \? rows : filterImportable\(rows, query\)/, "client-side narrowing while the search flies");
  assert.match(source, /dispatch\(\{ type: "load_error", error: describeError\(error, "Could not list saved sessions"\) \}\);/);
  assert.match(source, /\{loading && <span className="spinner flex-none text-muted-foreground" aria-label="Loading sessions" \/>\}/, "loading spinner kept");

  // View switcher: single-select radiogroup, default list (D1 — never persisted).
  assert.match(source, /const \[view, setView\] = useState<ImportView>\(DEFAULT_IMPORT_VIEW\)/);
  assert.match(source, /if \(isImportView\(next\)\) setView\(next\);/, "value guard from the pure model");
  assert.match(source, /<ToggleGroup\s+type="single"\s+value=\{view\}\s+onValueChange=\{handleViewChange\}\s+aria-label="Import view"/);
  assert.match(source, /<ToggleGroupItem value="list" aria-label="List view" title="List view"/);
  assert.match(source, /<ToggleGroupItem value="tree" aria-label="Tree view" title="Tree view"/);
  assert.match(source, /<List aria-hidden="true" \/>/);
  assert.match(source, /<FolderTree aria-hidden="true" \/>/);
  assert.match(source, /data-\[state=on\]:bg-primary-soft data-\[state=on\]:text-primary/, "active view on the accent tokens");
  assert.match(source, /max-\[820px\]:h-10 max-\[820px\]:w-10/, "view toggles stay ≥40px on touch");

  // Refresh: the kit IconButton, labelled and locked while busy.
  assert.match(source, /label="Refresh saved sessions"/);
  assert.match(source, /icon=\{<RefreshCw \/>\}/);
  assert.match(source, /const reload = useCallback\(\(\) => setReloadTick\(\(tick\) => tick \+ 1\), \[\]\);/);
});

test("ImportDialog: both views share selection, flow state, error banner and the footer fields", () => {
  const source = code(DIALOG);
  // Selection is looked up in the loaded `rows` (the last server answer), not in
  // the projection's own list — the pre-tree lookup, so switching views keeps the
  // selection and the Resume-into footer.
  assert.match(source, /const selectedRow = selectedId \? \(rows\.find\(\(row\) => row\.id === selectedId\) \?\? null\) : null;/);
  assert.match(source, /liveSessions\.find\(\(session\) => session\.id === targetId\) \?\? liveSessions\[0\] \?\? null/, "target fallback");
  assert.match(source, /const \[flow, dispatch\] = useReducer\(importFlowReducer, INITIAL_IMPORT_FLOW\)/);
  assert.match(source, /const groups = useMemo\(\(\) => groupImportableByCwd\(visibleRows\), \[visibleRows\]\);/, "list grouping unchanged");
  // Actions: unchanged import / switch funnels + reload on failure.
  assert.match(source, /dispatch\(\{ type: "import_start", id: row\.id \}\);/);
  assert.match(source, /dispatch\(\{ type: "action_error", error: result\.error \?\? "Could not import the session" \}\);\s+reload\(\);/);
  assert.match(source, /dispatch\(\{ type: "switch_start", id: selectedRow\.id \}\);/);
  assert.match(source, /dispatch\(\{ type: "action_error", error: result\.error \?\? "Could not switch session" \}\);\s+reload\(\);/);
  // Error banner is still a live alert region above the rows.
  assert.match(source, /role="alert"/);
  // Resume-into footer: only for a selected, non-live, switchable row with a live CLI.
  assert.match(
    source,
    /\{selectedRow && !selectedRow\.live && importableRowStatus\(selectedRow\)\.switchable && liveSessions\.length > 0 && \(/,
  );
  assert.match(source, /<Field label="Resume into a live CLI" htmlFor="import-resume-target"/);
  // The target picker is the shadcn `Select` (portaled, item-aligned listbox);
  // the trigger keeps the Field's `htmlFor` target, the accessible name, the
  // busy lock and the ≥40px touch box.
  assert.match(source, /import \{[^}]*\bSelectTrigger\b[^}]*\} from "@\/components\/ui\/select"/);
  assert.match(source, /<SelectTrigger\s+id="import-resume-target"/, "trigger carries the Field htmlFor id");
  assert.match(source, /<SelectValue \/>/, "the selected session is shown by SelectValue");
  assert.match(source, /max-\[820px\]:min-h-10/, "target picker stays ≥40px on touch");
  assert.doesNotMatch(source, /<select|<option/, "no hand-styled native select left");
  assert.match(source, /aria-label="Target live CLI session"/);
  assert.match(source, /disabled=\{busy \|\| !target\}/);
  assert.match(source, /Switching…/, "switch spinner kept");
  assert.match(source, /No live CLI sessions to switch into — Import starts a new tmux window\./);
  // Footer: the count sentence, the 200-row hint and the Close button.
  assert.match(source, /\{visibleRows\.length\} \{visibleRows\.length === 1 \? "session" : "sessions"\} · click a row to select it/);
  assert.match(source, /const truncated = rows\.length >= IMPORTABLE_DIALOG_LIMIT;/);
  assert.match(source, /Showing the \{IMPORTABLE_DIALOG_LIMIT\} most recent sessions — refine the search\./);
  assert.match(source, /<Btn variant="ghost" size="default" onClick=\{onClose\} disabled=\{busy\}>/, "footer Close button");
  // Empty state: one text for both views.
  assert.match(source, /const emptyText = loading\s+\? "Loading saved sessions…"\s+: searching\s+\? `No sessions match “\$\{query\.trim\(\)\}”\.`\s+: "No saved sessions on disk yet\.";/);
  assert.match(source, /role=\{view === "tree" \? "tree" : "listbox"\}/, "the empty box keeps the view's role");
  // List view still renders the group heads + rows.
  assert.match(source, /<div role="listbox" aria-label="Saved sessions" aria-busy=\{loading\} className=\{LIST_CLASS\}>/);
  assert.match(source, /<span className="import-group-name truncate font-semibold text-foreground">/);
  assert.match(source, /role="option"/);
});

test("ImportDialog: tree wiring — visible rows, stable home guess, forced expansion while searching", () => {
  const source = code(DIALOG);
  assert.match(source, /buildSessionTree\(visibleRows, \{ home \}\)/, "the tree is built from the visible rows");
  assert.match(source, /const home = useMemo\(\(\) => guessHomeDir\(rows\.map\(\(row\) => row\.cwd\)\), \[rows\]\);/, "home guess stays stable while searching");
  assert.match(source, /const searching = query\.trim\(\)\.length > 0;/);
  assert.match(
    source,
    /searching \? new Set\(allNodeIds\(tree\)\) : resolveExpanded\(tree, overrides\)/,
    "a non-empty search expands everything; clearing restores the overrides",
  );
  assert.match(source, /setOverrides\(\(previous\) => toggleExpanded\(previous, id, open\)\)/);
  assert.match(source, /if \(searching\) return;/, "folder toggles are inert while the search forces expansion");
  assert.match(source, /const \[overrides, setOverrides\] = useState<Record<string, boolean>>\(\{\}\)/, "expansion overrides live in component state");
  assert.match(source, /const pendingImportId = flow\.phase === "importing" \? flow\.pendingId : null;/);
  assert.match(source, /<ImportTree\s+tree=\{tree\}\s+expanded=\{expanded\}\s+query=\{query\}\s+selectedId=\{selectedId\}\s+busy=\{busy\}\s+pendingImportId=\{pendingImportId\}\s+loading=\{loading\}/);
  // Switching views never resets selection / search / overrides (same component state).
  assert.match(source, /setView\(next\)/, "view switch only swaps the projection");
});

// ---------------------------------------------------------------------------
// Tree component
// ---------------------------------------------------------------------------

test("ImportTree: ARIA tree contract — role, level/posinset/setsize, expanded, selected", () => {
  const source = code(TREE);
  assert.match(source, /role="tree"/);
  assert.match(source, /aria-label="Saved sessions by directory"/);
  assert.match(source, /aria-busy=\{loading\}/);
  assert.match(source, /flattenSessionTree\(tree, expanded\)/, "rows come from the pure flattener");
  // Folder rows are real buttons that carry the treeitem semantics.
  assert.match(source, /<button\s+key=\{row\.key\}\s+type="button"\s+role="treeitem"/);
  for (const attr of ["aria-expanded={open}", "aria-level={row.depth + 1}", "aria-posinset={row.posInSet}", "aria-setsize={row.setSize}"]) {
    assert.ok(source.includes(attr), `folder rows carry ${attr}`);
  }
  assert.match(source, /<ChevronRight className=\{cn\("chevron size-\[13px\] shrink-0 text-faint", open && "open"\)\} aria-hidden="true" \/>/, "chevron rotation uses the shared .chevron hook");
  assert.match(source, /\{open \? \(\s+<FolderOpen/, "open folders get FolderOpen, closed Folder");
  assert.match(source, /<HighlightedText text=\{node\.name\} query=\{query\} \/>/, "folder names highlight the query");
  assert.match(source, /\{node\.totalCount\}/, "the count badge shows the subtree total");
  assert.match(source, /node\.ownCount !== node\.totalCount\s+\? `\$\{node\.path \|\| node\.name\} · \$\{node\.ownCount\} here, \$\{node\.totalCount\} in total`/, "count tooltip explains own vs total");
  // Session rows reuse ImportableRow as treeitems with the same aria set.
  assert.match(source, /role="treeitem"\s+ariaLevel=\{row\.depth \+ 1\}\s+ariaPosInSet=\{row\.posInSet\}\s+ariaSetSize=\{row\.setSize\}/);
  assert.match(source, /indentLevel=\{row\.depth\}/);
  assert.match(source, /paddingInlineStart: `calc\(6px \+ \$\{treeIndentLevel\(row\.depth\)\} \* var\(--import-tree-indent\)\)`/, "indent = 6px + level * var(--import-tree-indent)");
});

test("ImportTree: roving tabindex + treeNavTarget keyboard wiring", () => {
  const source = code(TREE);
  // One tab stop: `activeIndex` clamps the focused row, `tabIndex=0` only there.
  assert.match(source, /const \[focusIndex, setFocusIndex\] = useState\(0\);/);
  assert.match(source, /const activeIndex = rows\.length === 0 \? 0 : Math\.min\(Math\.max\(0, focusIndex\), rows\.length - 1\);/);
  assert.match(source, /const tabIndex = index === activeIndex \? 0 : -1;/);
  // The ref array is trimmed in an effect, never written during render.
  assert.match(source, /useEffect\(\(\) => \{\s+rowRefs\.current\.length = rows\.length;\s+\}, \[rows\]\);/, "ref-array trim runs in an effect");
  assert.match(source, /tabIndex=\{tabIndex\}/);
  // Keyboard: only the treeitem itself is handled (row action buttons keep their keys).
  assert.match(source, /const indexOfTarget = \(target: EventTarget \| null\): number =>/, "target lookup");
  assert.match(source, /if \(index < 0\) return; \/\/ a row action button keeps its own keys/);
  assert.match(source, /const key = toTreeNavKey\(event\.key\);\s+if \(!key\) return;\s+const move = treeNavTarget\(rows, index, key\);/);
  assert.match(source, /if \(move\.toggle\) onToggle\(move\.toggle\.id, move\.toggle\.expand\);/);
  assert.match(source, /setFocusIndex\(move\.focusIndex\);\s+rowRefs\.current\[move\.focusIndex\]\?\.focus\(\);/);
  // Enter / Space on a session row selects it; folder buttons keep their native click.
  assert.match(source, /if \(event\.key === "Enter" \|\| event\.key === " "\) \{/);
  assert.match(source, /if \(row\.kind !== "session" \|\| !row\.session\) return;/);
  assert.match(source, /onSelect\(row\.session\.id\)/);
  // Focus follows the roving stop.
  assert.match(source, /onFocus=\{\(event\) => \{\s+const index = indexOfTarget\(event\.target\);\s+if \(index >= 0\) setFocusIndex\(index\);\s+\}\}/);
  // No hand-written keydown listener / tab trap (AppDialog owns the dialog keys).
  assert.doesNotMatch(source, /addEventListener\("keydown"|FOCUSABLE_SELECTOR/);
});

// ---------------------------------------------------------------------------
// Row component
// ---------------------------------------------------------------------------

test("ImportableRow: live → Open, foreign Import disabled, idle Import, spinner, highlight", () => {
  const source = code(ROW);
  assert.match(source, /import \{ Badge \} from "@\/components\/ui\/badge"/, "status chips are shadcn Badges");
  assert.match(source, /import \{ Btn \} from "\.\/kit\/Btn\.tsx"/);
  assert.match(source, /importableRowStatus\(row\)/);
  // live → badge + Open (opens directly); no Import button for a live row.
  assert.match(source, /status\.kind === "live" && \(/);
  assert.match(source, /border-primary-border bg-primary-soft text-\[11px\] lowercase text-primary/, "live badge tone (accent pair — AA on the row surface)");
  assert.match(source, /title="Open this live session"/);
  assert.match(source, /onOpenSession\(row\.id\)/);
  // foreign → badge + disabled Import with the pid explanation.
  assert.match(source, /status\.kind === "foreign" && \(/);
  assert.match(source, /border-destructive-border bg-destructive-soft text-\[11px\] lowercase text-destructive-foreground/, "foreign badge tone");
  assert.match(source, /Already running in terminal pi process \$\{status\.pid \?\? "\?"\} — close it there first/);
  assert.match(source, /disabled=\{busy \|\| !status\.importable\}/, "foreign rows cannot import");
  // idle → Import with the Starting… spinner while its import is in flight.
  assert.match(source, /"Resume this session in a new pi CLI window"/);
  assert.match(source, /pending \? \(\s+<>\s+<span className="spinner spinner-xs" aria-hidden="true" \/> Starting…/, "busy spinner kept");
  assert.match(source, /\) : \(\s+"Import"\s+\)\}/);
  // Selection is locked while busy; row actions never bubble into the row click.
  assert.match(source, /onClick=\{\(\) => \{\s+if \(!busy\) onSelect\(row\.id\);\s+\}\}/);
  assert.equal(source.match(/event\.stopPropagation\(\);/g)?.length, 2, "both row actions stop propagation");
  // Highlight: literal parts → <mark> nodes, no HTML injection.
  assert.match(source, /export function HighlightedText\(\{ text, query \}: \{ text: string; query\?: string \}\)/);
  assert.match(source, /highlightParts\(text, query\)/);
  assert.match(source, /<mark key=\{index\} className="rounded-\[3px\] bg-primary-soft px-px text-primary">/, "match rendered on the accent-soft token");
  // Meta fields kept verbatim.
  assert.match(source, /row\.title \|\| "\(untitled session\)"/);
  assert.match(source, /<HighlightedText text=\{truncate\(row\.id, 18\)\} query=\{query\} \/>/, "the id meta highlights too");
  assert.match(source, /row\.messageCount === 1 \? "msg" : "msgs"/);
  assert.match(source, /formatBytes\(row\.size\)/);
  assert.match(source, /title=\{row\.updatedAt\}>\{formatRelativeTime\(row\.updatedAt\)\}/);
  // Both roles are rendered from the same component (list option / tree item).
  assert.match(source, /role: "option" \| "treeitem";/);
  assert.match(source, /aria-selected=\{selected\}/);
  assert.match(source, /role=\{role\}/);
});

test("stylesheet: the import row hooks are sampling-only; only `.import-tree` carries a rule", () => {
  // Ids the dialog wires up (not class hooks): heading, description, search box,
  // resume-into select.
  const IDS = new Set(["import-dialog-title", "import-dialog-description", "import-dialog-search", "import-resume-target"]);
  const rendered = new Set<string>();
  const seenIds = new Set<string>();
  for (const path of PHASE_2C2) {
    for (const token of tokens(code(path))) {
      if (!/^import-[a-z][a-z-]*$/.test(token)) continue;
      if (IDS.has(token)) seenIds.add(token);
      else rendered.add(token);
    }
  }
  assert.deepEqual([...seenIds].sort(), [...IDS].sort(), "the import ids are exactly the wired ones");
  const dialogSource = code(DIALOG);
  for (const attr of [
    'titleId="import-dialog-title"',
    'descriptionId="import-dialog-description"',
    'id="import-dialog-search"',
    'id="import-resume-target"',
  ]) {
    assert.ok(dialogSource.includes(attr), `ImportDialog wires ${attr}`);
  }
  // Documented sampling hooks (no stylesheet rule keys on them) + the one live
  // hook `.import-tree` (custom property for the tree indentation).
  assert.deepEqual(
    [...rendered].sort(),
    [
      "import-group",
      "import-group-count",
      "import-group-cwd",
      "import-group-head",
      "import-group-name",
      "import-row",
      "import-row-actions",
      "import-row-id",
      "import-row-main",
      "import-row-meta",
      "import-row-title",
      "import-tree",
    ],
    "import-* class hooks must stay the documented set",
  );
  for (const hook of rendered) {
    const hasRule = new RegExp(`\\.${hook}(?=[\\s,{:.\\[])`).test(cleanCss);
    if (hook === "import-tree") {
      assert.ok(hasRule, "`.import-tree` declares --import-tree-indent");
    } else {
      assert.ok(!hasRule, `sampling hook .${hook} must not have a stylesheet rule any more`);
    }
  }
  assert.match(cleanCss, /\.import-tree \{\s*--import-tree-indent: 14px;\s*\}/);
  // Every other legacy rule of the dialog is gone (also pinned in chat/dialogs tests).
  for (const gone of [".import-dialog", ".import-toolbar", ".import-search", ".import-list", ".import-empty", ".import-switch", ".import-count"]) {
    assert.ok(!cleanCss.includes(gone), `retired rule ${gone} must be gone`);
  }
  // No raw colour leaked into the sheet by the new rules.
  assert.doesNotMatch(cleanCss, /\.import-tree \{[^}]*#[0-9a-fA-F]{3,8}/);
});
