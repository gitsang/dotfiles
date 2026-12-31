/**
 * Pure model of the Import dialog's **file-tree view** (Phase 2c-2): the
 * directory tree built from the `cwd` of the saved sessions the dialog lists
 * (`GET /api/sessions/importable` — metadata only, never message content).
 *
 * The tree is the Import dialog's second projection of the same rows: the list
 * view keeps `groupImportableByCwd` (`importable.ts`, raw `cwd` keys, flat
 * groups) untouched, while the tree normalises paths (trailing slashes, `..`,
 * duplicate separators), folds the home directory to `~`, collapses
 * single-child chains and orders `~` first / `(no cwd)` last.
 *
 * Everything here is lexical: the frontend cannot `stat` the filesystem, so
 * symlinks and case-insensitive filesystems are not resolved (identity is
 * case-sensitive, ordering is case-insensitive). No DOM / React imports, so
 * `node --test` runs this file directly.
 */

import { compareImportableRows } from "./importable.ts";
import { guessHomeDir } from "./launch.ts";
import type { ImportableSession } from "./types.ts";

// ---------------------------------------------------------------------------
// View mode (D1: never persisted — every dialog open starts on `list`)
// ---------------------------------------------------------------------------

export type ImportView = "list" | "tree";

/** The view the dialog opens on (`list`, the pre-tree behaviour). */
export const DEFAULT_IMPORT_VIEW: ImportView = "list";

/** True for the two known view ids (guards uncontrolled/controlled switches). */
export function isImportView(value: unknown): value is ImportView {
  return value === "list" || value === "tree";
}

// ---------------------------------------------------------------------------
// Tree model
// ---------------------------------------------------------------------------

/** Id of the bucket that collects rows without a `cwd`. */
export const UNKNOWN_DIR_ID = "__no_cwd__";
export const UNKNOWN_DIR_LABEL = "(no cwd)";
/** Id prefix / label of the bucket for relative (non-absolute) `cwd` values. */
export const RELATIVE_ROOT_ID = "rel:";
export const RELATIVE_ROOT_LABEL = "(relative)";
/**
 * Default expansion depth: `0` expands every top-level node, so the first
 * level of `~` (its sub-directories and sessions) and the `(no cwd)` bucket's
 * rows are visible the moment the tree opens.
 */
export const DEFAULT_EXPANDED_DEPTH = 0;
/** Deepest indentation level rendered (depth beyond this stops indenting). */
export const MAX_TREE_INDENT = 6;

/** `dir` = a real directory node, `relative` = the `(relative)` bucket root, `unknown` = `(no cwd)`. */
export type SessionTreeKind = "dir" | "relative" | "unknown";

/** Sibling ordering rank: `~` first, other absolute roots, `(relative)`, `(no cwd)`. */
export const TREE_RANK_HOME = 0;
export const TREE_RANK_ROOT = 1;
export const TREE_RANK_RELATIVE = 2;
export const TREE_RANK_UNKNOWN = 3;

export interface SessionTreeNode {
  /** Canonical key: `/home/sang/.pi` · `/tmp` · `/` · `C:/proj` · `rel:src/app` · `__no_cwd__`. */
  id: string;
  /** Display label: one segment, a collapsed chain `src/gitcode.yealink.com`, `~`, `(relative)`, `(no cwd)`. */
  name: string;
  /** Display path for the tooltip: `~/.pi`, `/tmp/x`, `C:/proj`, `rel:src/app`, `""`. */
  path: string;
  kind: SessionTreeKind;
  /** Top-level ordering rank (ignored for nested nodes, kept so sorting is total). */
  rank: number;
  /** Sessions whose cwd is exactly this directory (newest first). */
  sessions: ImportableSession[];
  /** Sub-directories (sorted, single-child chains already collapsed). */
  children: SessionTreeNode[];
  /** `sessions.length`. */
  ownCount: number;
  /** Sessions on this node + in its whole subtree. */
  totalCount: number;
  /** Directory nodes in the subtree (excluding this node). */
  dirCount: number;
}

export interface SessionTreeOptions {
  /** Home directory folded to `~`; defaults to `guessHomeDir(rows.map(r => r.cwd))`. */
  home?: string | null;
  /** Collapse single-child, session-less chains (default `true`). */
  collapse?: boolean;
}

export interface ParsedCwd {
  kind: "posix" | "win" | "relative" | "none";
  /** Label / id / display path of the top-level node. */
  rootLabel: string;
  rootId: string;
  rootPath: string;
  rootRank: number;
  /** Normalised segments *below* the top-level node (home prefix already stripped). */
  segments: string[];
}

/**
 * Split a path into normalised segments: empty and `.` segments drop out, `..`
 * pops the previous segment, and (for absolute paths) `..` never climbs past
 * the root. A relative path keeps its leading `..` segments.
 */
export function normalizeCwdSegments(input: string, options: { absolute?: boolean } = {}): string[] {
  const absolute = options.absolute === true;
  const text = typeof input === "string" ? input : "";
  const segments: string[] = [];
  for (const part of text.replace(/\\/g, "/").split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      const top = segments[segments.length - 1];
      if (segments.length > 0 && top !== "..") segments.pop();
      else if (!absolute) segments.push("..");
      continue;
    }
    segments.push(part);
  }
  return segments;
}

/** Normalise a home candidate to a canonical absolute path (or `null`). */
function normalizeHome(input: string | null | undefined): string | null {
  if (typeof input !== "string") return null;
  const value = input.trim();
  if (!value.startsWith("/")) return null;
  const segments = normalizeCwdSegments(value, { absolute: true });
  // `/` is never a home directory: folding it would turn every path into `~`.
  if (segments.length === 0) return null;
  return `/${segments.join("/")}`;
}

/**
 * Parse one `cwd` into its top-level node identity + the segments below it.
 *
 * - empty / whitespace → `(no cwd)` (`kind: "none"`, rank 3)
 * - `C:\a\b`, `C:/a`, `C:` → drive root `C:` (rank 1)
 * - `/` → the `/` node itself (rank 1)
 * - `<home>` / `<home>/…` → the `~` node (id = the canonical home path, rank 0)
 * - `~` / `~/…` → the `~` node as literally written (id `"~"`, rank 0); it is
 *   **not** merged with the guessed home (the daemon never expands `~`)
 * - any other absolute path → its first segment is the root (`/tmp/x` → `tmp`)
 * - anything else (relative, `UNC \\srv\share`) → the `(relative)` bucket (rank 2)
 */
export function parseCwd(raw: unknown, home?: string | null): ParsedCwd {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value === "") {
    return {
      kind: "none",
      rootLabel: UNKNOWN_DIR_LABEL,
      rootId: UNKNOWN_DIR_ID,
      rootPath: "",
      rootRank: TREE_RANK_UNKNOWN,
      segments: [],
    };
  }

  // Windows drive paths (`C:\…`, `C:/…`, bare `C:` — a drive-relative path
  // like `C:proj` is not absolute and falls through to `(relative)`).
  const drive = /^([A-Za-z]):(?:[\\/]|$)/.exec(value);
  if (drive) {
    const root = `${drive[1].toUpperCase()}:`;
    const segments = normalizeCwdSegments(value.slice(root.length), { absolute: true });
    return { kind: "win", rootLabel: root, rootId: root, rootPath: root, rootRank: TREE_RANK_ROOT, segments };
  }

  if (value === "~" || value.startsWith("~/")) {
    const segments = value === "~" ? [] : normalizeCwdSegments(value.slice(2), { absolute: true });
    return { kind: "posix", rootLabel: "~", rootId: "~", rootPath: "~", rootRank: TREE_RANK_HOME, segments };
  }

  if (value.startsWith("/")) {
    const segments = normalizeCwdSegments(value, { absolute: true });
    if (segments.length === 0) {
      return { kind: "posix", rootLabel: "/", rootId: "/", rootPath: "/", rootRank: TREE_RANK_ROOT, segments: [] };
    }
    const homePath = normalizeHome(home);
    if (homePath) {
      const homeSegments = normalizeCwdSegments(homePath, { absolute: true });
      const inside =
        homeSegments.length <= segments.length && homeSegments.every((segment, index) => segments[index] === segment);
      if (inside) {
        return {
          kind: "posix",
          rootLabel: "~",
          rootId: homePath,
          rootPath: "~",
          rootRank: TREE_RANK_HOME,
          segments: segments.slice(homeSegments.length),
        };
      }
    }
    const [first, ...rest] = segments;
    // A literal directory named `~` under `/` (`/~`, `/~/x`) keeps its real id
    // and path but is labelled `/~` so it can never be mistaken for the home
    // root `~` (rank 0) it sorts next to.
    const label = first === "~" ? "/~" : first;
    return {
      kind: "posix",
      rootLabel: label,
      rootId: `/${first}`,
      rootPath: `/${first}`,
      rootRank: TREE_RANK_ROOT,
      segments: rest,
    };
  }

  // Relative paths and UNC (`\\srv\share\x` → `(relative)` → `srv` → `share` → `x`).
  return {
    kind: "relative",
    rootLabel: RELATIVE_ROOT_LABEL,
    rootId: RELATIVE_ROOT_ID,
    rootPath: RELATIVE_ROOT_ID,
    rootRank: TREE_RANK_RELATIVE,
    segments: normalizeCwdSegments(value, { absolute: false }),
  };
}

/** Join one child segment onto a node id / display path. */
function joinSegment(base: string, segment: string): string {
  if (base === RELATIVE_ROOT_ID || base === "") return `${base}${segment}`;
  return base.endsWith("/") ? `${base}${segment}` : `${base}/${segment}`;
}

/** Sibling order: rank → case-insensitive name → name → id (deterministic). */
export function compareSessionTreeNodes(a: SessionTreeNode, b: SessionTreeNode): number {
  if (a.rank !== b.rank) return a.rank - b.rank;
  const aLower = a.name.toLowerCase();
  const bLower = b.name.toLowerCase();
  if (aLower !== bLower) return aLower < bLower ? -1 : 1;
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function emptyNode(parsed: ParsedCwd): SessionTreeNode {
  const kind: SessionTreeKind = parsed.kind === "none" ? "unknown" : parsed.kind === "relative" ? "relative" : "dir";
  return {
    id: parsed.rootId,
    name: parsed.rootLabel,
    path: parsed.rootPath,
    kind,
    rank: parsed.rootRank,
    sessions: [],
    children: [],
    ownCount: 0,
    totalCount: 0,
    dirCount: 0,
  };
}

/**
 * Collapse single-child chains: a directory node with no sessions of its own
 * and exactly one child merges that child into itself (`a` → `a/b` → `a/b/c`),
 * keeping the chain tail's canonical id and display path as the node identity.
 * `(relative)` / `(no cwd)` buckets never collapse. Siblings are re-sorted
 * afterwards (a renamed node can change order).
 */
function collapseChildren(node: SessionTreeNode): void {
  for (const child of node.children) collapseChildren(child);
  if (node.kind === "dir") {
    while (node.sessions.length === 0 && node.children.length === 1) {
      const child = node.children[0];
      node.name = `${node.name}/${child.name}`;
      node.id = child.id;
      node.path = child.path;
      node.sessions = child.sessions;
      node.children = child.children;
    }
  }
  node.children.sort(compareSessionTreeNodes);
}

function countNode(node: SessionTreeNode): void {
  // Newest first (`compareImportableRows`, id tiebreak) on **every** node: the
  // nested nodes and the sessions pulled up by a collapsed chain too, not just
  // the roots.
  node.sessions.sort(compareImportableRows);
  let total = node.sessions.length;
  let dirs = 0;
  for (const child of node.children) {
    countNode(child);
    total += child.totalCount;
    dirs += 1 + child.dirCount;
  }
  node.ownCount = node.sessions.length;
  node.totalCount = total;
  node.dirCount = dirs;
}

/**
 * Build the directory tree of `rows`. Rows are never mutated or reordered; every
 * node's `sessions` are sorted in place (`compareImportableRows`, newest first —
 * roots, nested nodes and the nodes a collapsed chain merged into alike) and its
 * `children` by `compareSessionTreeNodes`.
 */
export function buildSessionTree(rows: readonly ImportableSession[], options: SessionTreeOptions = {}): SessionTreeNode[] {
  const home = options.home !== undefined ? options.home : guessHomeDir(rows.map((row) => row.cwd));
  const collapse = options.collapse !== false;
  const roots: SessionTreeNode[] = [];
  const byRootId = new Map<string, SessionTreeNode>();

  for (const row of rows) {
    const parsed = parseCwd(row.cwd, home);
    let node: SessionTreeNode | undefined = byRootId.get(parsed.rootId);
    if (!node) {
      node = emptyNode(parsed);
      byRootId.set(parsed.rootId, node);
      roots.push(node);
    }
    let current: SessionTreeNode = node;
    for (const segment of parsed.segments) {
      let child: SessionTreeNode | undefined = current.children.find((candidate) => candidate.name === segment);
      if (!child) {
        child = {
          id: joinSegment(current.id, segment),
          name: segment,
          path: joinSegment(current.path, segment),
          kind: "dir",
          rank: current.rank,
          sessions: [],
          children: [],
          ownCount: 0,
          totalCount: 0,
          dirCount: 0,
        };
        current.children.push(child);
      }
      current = child;
    }
    current.sessions.push(row);
  }

  for (const root of roots) {
    if (collapse) collapseChildren(root);
    countNode(root);
  }
  roots.sort(compareSessionTreeNodes);
  return roots;
}

// ---------------------------------------------------------------------------
// Flattening (the visible row sequence) + expansion state
// ---------------------------------------------------------------------------

export interface SessionTreeFlatRow {
  kind: "folder" | "session";
  /** Stable React key: the node id for folders, `s:<row id>` for sessions. */
  key: string;
  /** 0 for a top-level folder, its children are 1, … */
  depth: number;
  /** 1-based position inside the visible sibling set (`aria-posinset`). */
  posInSet: number;
  /** Size of the visible sibling set (`aria-setsize`). */
  setSize: number;
  /** Id of the parent folder row, or `null` for a top-level folder. */
  parentId: string | null;
  /** Folder rows. */
  node?: SessionTreeNode;
  /** Session rows. */
  session?: ImportableSession;
  /** Folder rows: whether the node is expanded (always `false` for a leaf). */
  expanded?: boolean;
}

/**
 * Flatten the visible rows of `nodes` for the given expansion set, depth-first:
 * a folder row is followed by its child set (sub-directories first, then its
 * own sessions), and `posInSet` / `setSize` count within the sibling set.
 */
export function flattenSessionTree(
  nodes: readonly SessionTreeNode[],
  expanded: ReadonlySet<string>,
): SessionTreeFlatRow[] {
  const rows: SessionTreeFlatRow[] = [];
  const walk = (
    folders: readonly SessionTreeNode[],
    sessions: readonly ImportableSession[],
    depth: number,
    parentId: string | null,
  ): void => {
    const setSize = folders.length + sessions.length;
    let position = 0;
    for (const folder of folders) {
      position += 1;
      const foldable = folder.children.length > 0 || folder.sessions.length > 0;
      const open = foldable && expanded.has(folder.id);
      rows.push({
        kind: "folder",
        key: folder.id,
        depth,
        posInSet: position,
        setSize,
        parentId,
        node: folder,
        expanded: open,
      });
      if (open) walk(folder.children, folder.sessions, depth + 1, folder.id);
    }
    for (const session of sessions) {
      position += 1;
      rows.push({
        kind: "session",
        key: `s:${session.id}`,
        depth,
        posInSet: position,
        setSize,
        parentId,
        session,
      });
    }
  };
  walk(nodes, [], 0, null);
  return rows;
}

/** Every folder id in the tree (pre-order). */
export function allNodeIds(nodes: readonly SessionTreeNode[]): string[] {
  const ids: string[] = [];
  const walk = (list: readonly SessionTreeNode[]): void => {
    for (const node of list) {
      ids.push(node.id);
      walk(node.children);
    }
  };
  walk(nodes);
  return ids;
}

/** Ids expanded by default: every node at depth <= `maxDepth` (`0` = the roots). */
export function defaultExpandedIds(nodes: readonly SessionTreeNode[], maxDepth = DEFAULT_EXPANDED_DEPTH): Set<string> {
  const ids = new Set<string>();
  const walk = (list: readonly SessionTreeNode[], depth: number): void => {
    for (const node of list) {
      if (depth <= maxDepth) ids.add(node.id);
      walk(node.children, depth + 1);
    }
  };
  walk(nodes, 0);
  return ids;
}

/**
 * Effective expansion: the defaults, then the user's `overrides` (true = forced
 * open, false = forced closed). Overrides for ids that are not in the tree any
 * more (search narrowed the rows, a chain collapsed differently after a
 * reload) are ignored; they are kept in the record so they apply again when
 * the node comes back.
 */
export function resolveExpanded(
  nodes: readonly SessionTreeNode[],
  overrides: Readonly<Record<string, boolean>>,
  maxDepth = DEFAULT_EXPANDED_DEPTH,
): Set<string> {
  const expanded = defaultExpandedIds(nodes, maxDepth);
  const known = new Set(allNodeIds(nodes));
  for (const [id, open] of Object.entries(overrides)) {
    if (!known.has(id)) continue;
    if (open) expanded.add(id);
    else expanded.delete(id);
  }
  return expanded;
}

/** Record `id` → `open` in a copy of `overrides` (never mutates its input). */
export function toggleExpanded(
  overrides: Readonly<Record<string, boolean>>,
  id: string,
  open: boolean,
): Record<string, boolean> {
  return { ...overrides, [id]: open };
}

// ---------------------------------------------------------------------------
// Search highlighting
// ---------------------------------------------------------------------------

export interface HighlightPart {
  text: string;
  /** True when this slice matches the (trimmed, case-insensitive) query. */
  match: boolean;
}

/**
 * Split `text` into alternating non-match / match slices for a literal,
 * case-insensitive substring search. Uses `indexOf` (never a `RegExp`), so
 * regex metacharacters in the query are matched literally; the caller renders
 * the parts as text nodes / `<mark>` (never as HTML).
 */
export function highlightParts(text: string, query: string): HighlightPart[] {
  const source = typeof text === "string" ? text : "";
  const needle = typeof query === "string" ? query.trim() : "";
  if (source === "") return [];
  if (needle === "") return [{ text: source, match: false }];
  const haystack = source.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  if (lowerNeedle === "") return [{ text: source, match: false }];
  const parts: HighlightPart[] = [];
  let index = 0;
  while (index < source.length) {
    const hit = haystack.indexOf(lowerNeedle, index);
    if (hit === -1) break;
    if (hit > index) parts.push({ text: source.slice(index, hit), match: false });
    parts.push({ text: source.slice(hit, hit + needle.length), match: true });
    index = hit + needle.length;
  }
  if (index < source.length) parts.push({ text: source.slice(index), match: false });
  return parts;
}

// ---------------------------------------------------------------------------
// Keyboard navigation (roving tabindex over the flat rows)
// ---------------------------------------------------------------------------

export type TreeNavKey = "ArrowDown" | "ArrowUp" | "Home" | "End" | "ArrowLeft" | "ArrowRight";

export interface TreeNavMove {
  /** Index of the row that takes focus (and becomes the single tab stop). */
  focusIndex: number;
  /** Folder that has to expand / collapse before / with the focus move. */
  toggle?: { id: string; expand: boolean };
}

/** Narrow a DOM `event.key` to a handled tree key (or `null`). */
export function toTreeNavKey(key: string): TreeNavKey | null {
  switch (key) {
    case "ArrowDown":
    case "ArrowUp":
    case "Home":
    case "End":
    case "ArrowLeft":
    case "ArrowRight":
      return key;
    default:
      return null;
  }
}

/**
 * Resolve one arrow key press on row `index` of the visible rows:
 *
 * - `ArrowDown` / `ArrowUp` — adjacent visible row (`null` at the edges)
 * - `Home` / `End` — first / last visible row
 * - `ArrowRight` — collapsed folder → expand; expanded folder → first child
 * - `ArrowLeft` — expanded folder → collapse; otherwise → its parent folder
 *
 * `null` means "nothing to do, keep focus where it is".
 */
export function treeNavTarget(rows: readonly SessionTreeFlatRow[], index: number, key: TreeNavKey): TreeNavMove | null {
  if (rows.length === 0) return null;
  const at = Math.max(0, Math.min(index, rows.length - 1));
  const current = rows[at];
  switch (key) {
    case "ArrowDown":
      return at >= rows.length - 1 ? null : { focusIndex: at + 1 };
    case "ArrowUp":
      return at <= 0 ? null : { focusIndex: at - 1 };
    case "Home":
      return { focusIndex: 0 };
    case "End":
      return { focusIndex: rows.length - 1 };
    case "ArrowRight": {
      const node = current.kind === "folder" ? current.node : undefined;
      if (!node) return null;
      const foldable = node.children.length > 0 || node.sessions.length > 0;
      if (!foldable) return null;
      if (!current.expanded) return { focusIndex: at, toggle: { id: node.id, expand: true } };
      const next = rows[at + 1];
      if (!next || next.depth !== current.depth + 1) return null;
      return { focusIndex: at + 1 };
    }
    case "ArrowLeft": {
      if (current.kind === "folder" && current.expanded && current.node) {
        return { focusIndex: at, toggle: { id: current.node.id, expand: false } };
      }
      if (current.parentId === null) return null;
      const parentIndex = rows.findIndex((row) => row.kind === "folder" && row.node?.id === current.parentId);
      if (parentIndex < 0) return null;
      return { focusIndex: parentIndex };
    }
    default:
      return null;
  }
}

/** Indentation level for a row: `depth` capped to `max` (0 … 6). */
export function treeIndentLevel(depth: number, max = MAX_TREE_INDENT): number {
  const value = Number.isFinite(depth) ? Math.trunc(depth) : 0;
  return Math.max(0, Math.min(max, value));
}
