/**
 * Pure-logic contract of the Import dialog's file-tree view (`sessionTree.ts`):
 * cwd parsing, the directory tree (+ single-child chain collapsing), the flat
 * row sequence with `aria-posinset`/`aria-setsize`, expansion overrides, search
 * highlighting and the roving-tabindex keyboard model. No DOM / React: runs
 * directly under `node --test`.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_EXPANDED_DEPTH,
  DEFAULT_IMPORT_VIEW,
  MAX_TREE_INDENT,
  RELATIVE_ROOT_ID,
  RELATIVE_ROOT_LABEL,
  UNKNOWN_DIR_ID,
  UNKNOWN_DIR_LABEL,
  allNodeIds,
  buildSessionTree,
  compareSessionTreeNodes,
  defaultExpandedIds,
  flattenSessionTree,
  highlightParts,
  isImportView,
  normalizeCwdSegments,
  parseCwd,
  resolveExpanded,
  toggleExpanded,
  toTreeNavKey,
  treeIndentLevel,
  treeNavTarget,
  type SessionTreeNode,
} from "./sessionTree.ts";
import { guessHomeDir } from "./launch.ts";
import type { ImportableSession } from "./types.ts";

function row(overrides: Partial<ImportableSession> & { id: string }): ImportableSession {
  return {
    sessionFile: `/sessions/${overrides.id}.jsonl`,
    cwd: "/repo",
    title: overrides.id,
    messageCount: 2,
    createdAt: "2024-12-03T14:00:00.000Z",
    updatedAt: "2024-12-03T14:01:00.000Z",
    size: 1024,
    live: false,
    ...overrides,
  };
}

/** Prune a node down to `[id, name, path, ownCount, totalCount, dirCount]` for compact assertions. */
function shape(node: SessionTreeNode): unknown {
  return {
    id: node.id,
    name: node.name,
    path: node.path,
    kind: node.kind,
    ownCount: node.ownCount,
    totalCount: node.totalCount,
    dirCount: node.dirCount,
    sessions: node.sessions.map((entry) => entry.id),
    children: node.children.map(shape),
  };
}

function names(nodes: readonly SessionTreeNode[]): string[] {
  return nodes.map((node) => node.name);
}

// ---------------------------------------------------------------------------
// View mode (D1: no persistence)
// ---------------------------------------------------------------------------

test("Import view: opens on `list`, guards the two known ids, never persisted", () => {
  assert.equal(DEFAULT_IMPORT_VIEW, "list");
  assert.equal(isImportView("list"), true);
  assert.equal(isImportView("tree"), true);
  assert.equal(isImportView("TREE"), false);
  assert.equal(isImportView(""), false);
  assert.equal(isImportView(null), false);
  assert.equal(isImportView(3), false);
});

// ---------------------------------------------------------------------------
// cwd parsing
// ---------------------------------------------------------------------------

test("normalizeCwdSegments: duplicate separators, `.`, `..`, trailing slash and backslashes", () => {
  assert.deepEqual(normalizeCwdSegments("/tmp//x/./y/../z"), ["tmp", "x", "z"]);
  assert.deepEqual(normalizeCwdSegments("/a/b/"), ["a", "b"]);
  assert.deepEqual(normalizeCwdSegments("C:\\Users\\bob\\proj"), ["C:", "Users", "bob", "proj"]);
  assert.deepEqual(normalizeCwdSegments("a/b/../c"), ["a", "c"]);
  // Absolute paths never climb above the root…
  assert.deepEqual(normalizeCwdSegments("/a/../../b", { absolute: true }), ["b"]);
  assert.deepEqual(normalizeCwdSegments("/..", { absolute: true }), []);
  // …while a relative path keeps its leading `..` segments.
  assert.deepEqual(normalizeCwdSegments("../x"), ["..", "x"]);
  assert.deepEqual(normalizeCwdSegments("a/../../b"), ["..", "b"]);
  assert.deepEqual(normalizeCwdSegments(""), []);
});

test("parseCwd: empty / whitespace / non-string → the (no cwd) bucket", () => {
  for (const raw of ["", "   ", null, undefined, 42]) {
    const parsed = parseCwd(raw, "/home/alice");
    assert.equal(parsed.kind, "none");
    assert.equal(parsed.rootLabel, UNKNOWN_DIR_LABEL);
    assert.equal(parsed.rootId, UNKNOWN_DIR_ID);
    assert.equal(parsed.rootPath, "");
    assert.equal(parsed.rootRank, 3);
    assert.deepEqual(parsed.segments, []);
  }
});

test("parseCwd: `/` is its own top-level node; other absolute paths root at their first segment", () => {
  const root = parseCwd("/", "/home/alice");
  assert.equal(root.kind, "posix");
  assert.equal(root.rootId, "/");
  assert.equal(root.rootLabel, "/");
  assert.equal(root.rootPath, "/");
  assert.equal(root.rootRank, 1);
  assert.deepEqual(root.segments, []);
  assert.deepEqual(parseCwd("///", null).rootId, "/");

  const tmp = parseCwd("/tmp//x/./y/../z", null);
  assert.equal(tmp.rootLabel, "tmp", "no intermediate `/` node");
  assert.equal(tmp.rootId, "/tmp");
  assert.equal(tmp.rootPath, "/tmp");
  assert.deepEqual(tmp.segments, ["x", "z"]);

  // `..` never escapes the root.
  assert.equal(parseCwd("/a/../../b", null).rootId, "/b");
  assert.deepEqual(parseCwd("/a/../../b", null).segments, []);

  // A literal directory named `~` under `/` is labelled `/~`: it keeps its real
  // id/path and a filesystem-root rank, so it can never be confused with the
  // home root `~` (id = home path, rank 0) sitting next to it.
  const tildeDir = parseCwd("/~/x", "/home/alice");
  assert.equal(tildeDir.rootLabel, "/~");
  assert.equal(tildeDir.rootId, "/~");
  assert.equal(tildeDir.rootPath, "/~");
  assert.equal(tildeDir.rootRank, 1);
  assert.deepEqual(tildeDir.segments, ["x"]);
  assert.equal(parseCwd("/~", "/home/alice").rootLabel, "/~");
});

test("parseCwd: home folds to ~ (canonical id = home path) with the trailing slash normalised", () => {
  const atHome = parseCwd("/home/alice", "/home/alice");
  assert.equal(atHome.rootLabel, "~");
  assert.equal(atHome.rootId, "/home/alice");
  assert.equal(atHome.rootPath, "~");
  assert.equal(atHome.rootRank, 0);
  assert.deepEqual(atHome.segments, [], "the home directory itself mounts sessions on `~`");

  const trailing = parseCwd("/Users/alice/p/", "/Users/alice");
  assert.equal(trailing.rootLabel, "~");
  assert.equal(trailing.rootId, "/Users/alice");
  assert.deepEqual(trailing.segments, ["p"], "`/Users/alice/p/` and `/Users/alice/p` are one node");

  assert.equal(parseCwd("/root/x", "/root").rootLabel, "~");
  // A home with a trailing slash is normalised too.
  assert.equal(parseCwd("/home/alice/x", "/home/alice/").rootId, "/home/alice");
  // `~` is never expanded unless it is the home itself: `/home/alice2` is not inside `/home/alice`.
  const sibling = parseCwd("/home/alice2/x", "/home/alice");
  assert.equal(sibling.rootLabel, "home");
  assert.equal(sibling.rootRank, 1);
  assert.deepEqual(sibling.segments, ["alice2", "x"]);
});

test("parseCwd: literal `~` / `~/…` cwds stay a separate `~` root (never merged with the real home)", () => {
  const bare = parseCwd("~", "/home/alice");
  assert.equal(bare.rootLabel, "~");
  assert.equal(bare.rootId, "~");
  assert.equal(bare.rootRank, 0);
  assert.deepEqual(bare.segments, []);

  const nested = parseCwd("~/src/app", "/home/alice");
  assert.equal(nested.rootId, "~", "id stays the literal `~` (not /home/alice)");
  assert.deepEqual(nested.segments, ["src", "app"]);
  // `..` cannot climb above the literal home.
  assert.deepEqual(parseCwd("~/../etc", "/home/alice").segments, ["etc"]);
});

test("parseCwd: Windows drive roots and bare drives", () => {
  const win = parseCwd("C:\\Users\\bob\\proj", null);
  assert.equal(win.kind, "win");
  assert.equal(win.rootLabel, "C:");
  assert.equal(win.rootId, "C:");
  assert.equal(win.rootPath, "C:");
  assert.equal(win.rootRank, 1);
  assert.deepEqual(win.segments, ["Users", "bob", "proj"]);

  assert.deepEqual(parseCwd("d:/x", null).segments, ["x"]);
  assert.equal(parseCwd("d:/x", null).rootId, "D:", "drive letter is upper-cased");
  assert.deepEqual(parseCwd("C:", null).segments, []);
  assert.equal(parseCwd("C:", null).rootId, "C:");
  // Drive-relative (`C:proj`) and other `a:b` shapes are not drive roots.
  assert.equal(parseCwd("C:proj", null).kind, "relative");
  assert.equal(parseCwd("a:b", null).kind, "relative");
  // Windows paths never fold to `~` (the home heuristic is POSIX only).
  assert.equal(parseCwd("C:\\Users\\bob", "C:\\Users\\bob").rootLabel, "C:");
});

test("parseCwd: UNC and relative paths land in the (relative) bucket", () => {
  for (const raw of ["\\\\srv\\share\\x", "src/app", "./src/app", "../up"]) {
    const parsed = parseCwd(raw, "/home/alice");
    assert.equal(parsed.kind, "relative", raw);
    assert.equal(parsed.rootLabel, RELATIVE_ROOT_LABEL, raw);
    assert.equal(parsed.rootId, RELATIVE_ROOT_ID, raw);
    assert.equal(parsed.rootPath, RELATIVE_ROOT_ID, raw);
    assert.equal(parsed.rootRank, 2, raw);
  }
  assert.deepEqual(parseCwd("\\\\srv\\share\\x", null).segments, ["srv", "share", "x"]);
  assert.deepEqual(parseCwd("src/app", null).segments, ["src", "app"]);
  assert.deepEqual(parseCwd("../up", null).segments, ["..", "up"], "leading `..` kept literally");
});

// ---------------------------------------------------------------------------
// Tree building
// ---------------------------------------------------------------------------

test("buildSessionTree: one cwd → a node chain, sessions attached to the leaf, counts rolled up", () => {
  const tree = buildSessionTree([row({ id: "a", cwd: "/tmp/x/y" }), row({ id: "b", cwd: "/tmp/x/y" })], { home: null });
  assert.deepEqual(names(tree), ["tmp/x/y"], "root + single-child chain collapse into one node");
  assert.deepEqual(shape(tree[0]), {
    id: "/tmp/x/y",
    name: "tmp/x/y",
    path: "/tmp/x/y",
    kind: "dir",
    ownCount: 2,
    totalCount: 2,
    dirCount: 0,
    sessions: ["a", "b"],
    children: [],
  });
  // With collapsing off the three nodes stay separate.
  const uncollapsed = buildSessionTree([row({ id: "a", cwd: "/tmp/x/y" })], { home: null, collapse: false });
  assert.deepEqual(names(uncollapsed), ["tmp"]);
  assert.deepEqual(names(uncollapsed[0].children), ["x"]);
  assert.deepEqual(names(uncollapsed[0].children[0].children), ["y"]);
  assert.deepEqual(
    uncollapsed.map((node) => [node.ownCount, node.totalCount, node.dirCount]),
    [[0, 1, 2]],
  );
  // …and the leaf keeps the session.
  assert.deepEqual(uncollapsed[0].children[0].children[0].sessions.map((entry) => entry.id), ["a"]);
});

test("buildSessionTree: nested cwds roll up totalCount / dirCount and keep sessions on their own node", () => {
  const rows = [
    row({ id: "app", cwd: "/srv/app", updatedAt: "2024-12-03T14:05:00.000Z" }),
    row({ id: "web", cwd: "/srv/app/web", updatedAt: "2024-12-03T14:04:00.000Z" }),
    row({ id: "api", cwd: "/srv/app/api", updatedAt: "2024-12-03T14:03:00.000Z" }),
  ];
  const tree = buildSessionTree(rows, { home: null });
  assert.deepEqual(names(tree), ["srv/app"], "`srv` (no sessions, one child) folds into `srv/app`");
  const app = tree[0];
  assert.equal(app.id, "/srv/app");
  assert.equal(app.name, "srv/app");
  assert.equal(app.ownCount, 1);
  assert.equal(app.totalCount, 3);
  assert.equal(app.dirCount, 2);
  assert.deepEqual(app.children.map((child) => child.name), ["api", "web"], "children sorted by name");
  assert.deepEqual(app.sessions.map((entry) => entry.id), ["app"]);
});

test("buildSessionTree: single-child chains collapse, branches / session-bearing nodes do not", () => {
  // `~` has no sessions and one child (`only`), `only` → `deep` → `chain`: all fold into `~/only/deep/chain`.
  const chain = buildSessionTree([row({ id: "s", cwd: "/home/alice/only/deep/chain" })]);
  assert.deepEqual(names(chain), ["~/only/deep/chain"]);
  assert.equal(chain[0].id, "/home/alice/only/deep/chain", "the collapsed id is the canonical chain tail");
  assert.equal(chain[0].path, "~/only/deep/chain");
  assert.equal(chain[0].totalCount, 1);

  // A node with its own session stops the collapse at that node.
  const stop = buildSessionTree([row({ id: "top", cwd: "/srv/app" }), row({ id: "deep", cwd: "/srv/app/web/x" })], {
    home: null,
  });
  assert.deepEqual(names(stop), ["srv/app"]);
  assert.equal(stop[0].id, "/srv/app");
  assert.deepEqual(names(stop[0].children), ["web/x"]);

  // Two children (even empty of sessions) prevent collapsing below them.
  const branch = buildSessionTree([row({ id: "a", cwd: "/srv/app/a/x" }), row({ id: "b", cwd: "/srv/app/b" })], {
    home: null,
  });
  assert.deepEqual(names(branch), ["srv/app"], "the root still folds down to the branch");
  assert.deepEqual(names(branch[0].children), ["a/x", "b"], "after collapsing, siblings re-sort");
  assert.equal(branch[0].dirCount, 2);
  assert.equal(branch[0].totalCount, 2);
});

test("buildSessionTree: `(relative)` and `(no cwd)` roots never collapse, `(no cwd)` is always last", () => {
  const tree = buildSessionTree(
    [
      row({ id: "nocwd", cwd: "" }),
      row({ id: "rel", cwd: "src/app" }),
      row({ id: "home", cwd: "/home/alice/proj" }),
      row({ id: "tmp", cwd: "/tmp/scratch" }),
    ],
    { home: "/home/alice" },
  );
  assert.deepEqual(names(tree), ["~/proj", "tmp/scratch", "(relative)", "(no cwd)"], "~ first, then absolute roots, relative, no-cwd");
  assert.deepEqual(tree.map((node) => node.rank), [0, 1, 2, 3]);

  const relative = tree[2];
  assert.equal(relative.kind, "relative");
  assert.equal(relative.id, RELATIVE_ROOT_ID, "the relative root keeps its own id (never collapsed away)");
  assert.equal(relative.name, RELATIVE_ROOT_LABEL);
  assert.deepEqual(names(relative.children), ["src/app"], "its single-child chain folds beneath it");
  const unknown = tree[3];
  assert.equal(unknown.kind, "unknown");
  assert.equal(unknown.id, UNKNOWN_DIR_ID);
  assert.equal(unknown.name, UNKNOWN_DIR_LABEL);
  assert.deepEqual(unknown.sessions.map((entry) => entry.id), ["nocwd"]);
  assert.deepEqual(unknown.children, []);
});

test("buildSessionTree: without a home guess every absolute path roots at its first segment", () => {
  const tree = buildSessionTree([row({ id: "a", cwd: "/usr/local/x" }), row({ id: "b", cwd: "/home/zed/y" })]);
  const home = guessHomeDir(["/usr/local/x", "/home/zed/y"]);
  assert.equal(home, "/home/zed", "the heuristic still finds /home/<user>");
  assert.deepEqual(names(tree), ["~/y", "usr/local/x"], "~ first, then the other absolute root");
  // No home-shaped cwd at all → nothing folds.
  const bare = buildSessionTree([row({ id: "a", cwd: "/usr/local/x" }), row({ id: "b", cwd: "/opt/y" })]);
  assert.deepEqual(names(bare), ["opt/y", "usr/local/x"]);
  assert.deepEqual(bare.map((node) => node.id), ["/opt/y", "/usr/local/x"]);
});

test("buildSessionTree: multiple homes — only the first guessed home folds, others stay honest", () => {
  const rows = [row({ id: "a", cwd: "/home/a/x" }), row({ id: "b", cwd: "/home/b/y" })];
  const tree = buildSessionTree(rows);
  assert.deepEqual(names(tree), ["~/x", "home/b/y"], "`~` (home/a) first, then the real `home` root for /home/b");
  assert.deepEqual(tree.map((node) => node.id), ["/home/a/x", "/home/b/y"]);
  assert.deepEqual(tree.map((node) => node.rank), [0, 1]);
  assert.deepEqual(tree.map((node) => node.sessions.map((entry) => entry.id)), [["a"], ["b"]]);
});

test("buildSessionTree: `~` from a literal cwd and `~` folded from the real home are two nodes", () => {
  const tree = buildSessionTree([row({ id: "real", cwd: "/home/alice/x" }), row({ id: "tilde", cwd: "~/x" })], {
    home: "/home/alice",
  });
  assert.deepEqual(names(tree), ["~/x", "~/x"], "both display as ~/x…");
  assert.deepEqual(tree.map((node) => node.id), ["/home/alice/x", "~/x"], "…but keep separate identities");
  assert.deepEqual(tree.map((node) => node.sessions.map((entry) => entry.id)), [["real"], ["tilde"]]);
});

test("buildSessionTree: a `/~` directory is a filesystem root labelled `/~`, never a second `~`", () => {
  const tree = buildSessionTree(
    [row({ id: "home", cwd: "/home/alice/p" }), row({ id: "slash-tilde", cwd: "/~/x" })],
    { home: "/home/alice" },
  );
  assert.deepEqual(names(tree), ["~/p", "/~/x"], "no duplicate `~` label");
  assert.deepEqual(tree.map((node) => node.id), ["/home/alice/p", "/~/x"]);
  assert.deepEqual(tree.map((node) => node.rank), [0, 1]);
  assert.equal(tree[1].path, "/~/x", "the display path is the real one");
});

test("buildSessionTree: `/` mounts sessions directly and `/tmp/a` gets no intermediate `/` node", () => {
  const tree = buildSessionTree([row({ id: "root", cwd: "/" }), row({ id: "tmp", cwd: "/tmp/a" })], { home: null });
  assert.deepEqual(names(tree), ["/", "tmp/a"]);
  assert.equal(tree[0].id, "/");
  assert.deepEqual(tree[0].sessions.map((entry) => entry.id), ["root"]);
  assert.equal(tree[0].kind, "dir");
  assert.equal(tree[1].id, "/tmp/a");
  assert.deepEqual(tree[1].sessions.map((entry) => entry.id), ["tmp"]);
  assert.deepEqual(tree[1].children, []);
});

test("buildSessionTree: rows without cwd form one bucket; ordering is ~ → roots → relative → no-cwd (case-insensitive)", () => {
  const rows = [
    row({ id: "n1", cwd: "" }),
    row({ id: "n2", cwd: "   " }),
    row({ id: "r1", cwd: "rel/one" }),
    row({ id: "t1", cwd: "/Zeta" }),
    row({ id: "t2", cwd: "/alpha" }),
    row({ id: "h1", cwd: "/home/alice/p" }),
    row({ id: "w1", cwd: "C:\\proj" }),
  ];
  const tree = buildSessionTree(rows, { home: "/home/alice" });
  assert.deepEqual(names(tree), ["~/p", "alpha", "C:/proj", "Zeta", "(relative)", "(no cwd)"]);
  // Case-insensitive name order within a rank (`alpha` < `C:/proj` < `Zeta`).
  assert.deepEqual(tree.map((node) => node.rank), [0, 1, 1, 1, 2, 3]);
  assert.equal(tree[5].totalCount, 2, "both blank-cwd rows land in the bucket");
  assert.equal(tree[2].id, "C:/proj", "the Windows drive chain collapses too");
});

test("buildSessionTree: sessions sort newest first with the id tiebreak and never mutate the input", () => {
  const rows = [
    row({ id: "b", cwd: "/repo", updatedAt: "2024-12-03T14:02:00.000Z" }),
    row({ id: "a", cwd: "/repo", updatedAt: "2024-12-03T14:02:00.000Z" }),
    row({ id: "c", cwd: "/repo", updatedAt: "2024-12-03T14:09:00.000Z" }),
    row({ id: "bad", cwd: "/repo", updatedAt: "not-a-date" }),
  ];
  const before = rows.map((entry) => entry.id);
  const tree = buildSessionTree(rows, { home: null });
  assert.deepEqual(tree[0].sessions.map((entry) => entry.id), ["c", "a", "b", "bad"]);
  assert.deepEqual(rows.map((entry) => entry.id), before, "input array untouched");
});

test("buildSessionTree: nested and collapsed-chain nodes sort their own sessions too", () => {
  // A collapsed chain (`~` + `p` folds into `~/p`) whose sessions arrive as z, y, x
  // with the same timestamp: the id tiebreak has to order them x, y, z.
  const collapsed = buildSessionTree(
    [row({ id: "z", cwd: "/home/sang/p" }), row({ id: "y", cwd: "/home/sang/p" }), row({ id: "x", cwd: "/home/sang/p" })],
    { home: "/home/sang" },
  );
  assert.deepEqual(names(collapsed), ["~/p"]);
  assert.deepEqual(collapsed[0].sessions.map((entry) => entry.id), ["x", "y", "z"], "collapsed node sorted by id tiebreak");

  // A parent node AND its child node, both fed out of order with mixed timestamps.
  const nested = buildSessionTree(
    [
      row({ id: "parent-old", cwd: "/srv/app", updatedAt: "2024-12-03T14:00:00.000Z" }),
      row({ id: "parent-new", cwd: "/srv/app", updatedAt: "2024-12-03T14:09:00.000Z" }),
      row({ id: "child-old", cwd: "/srv/app/web", updatedAt: "2024-12-03T14:01:00.000Z" }),
      row({ id: "child-new", cwd: "/srv/app/web", updatedAt: "2024-12-03T14:08:00.000Z" }),
      row({ id: "child-mid", cwd: "/srv/app/web", updatedAt: "2024-12-03T14:08:00.000Z" }),
    ],
    { home: null },
  );
  const parent = nested[0];
  assert.equal(parent.id, "/srv/app");
  assert.deepEqual(parent.sessions.map((entry) => entry.id), ["parent-new", "parent-old"]);
  const child = parent.children[0];
  assert.equal(child.id, "/srv/app/web");
  assert.deepEqual(child.sessions.map((entry) => entry.id), ["child-mid", "child-new", "child-old"], "newest first, then id asc on a tie");
  // The flattened tree shows the same order.
  const flat = flattenSessionTree(nested, new Set(["/srv/app", "/srv/app/web"]));
  assert.deepEqual(
    flat.filter((entry) => entry.kind === "session").map((entry) => entry.session?.id),
    ["child-mid", "child-new", "child-old", "parent-new", "parent-old"],
  );
});

test("buildSessionTree: empty input / only no-cwd rows", () => {
  assert.deepEqual(buildSessionTree([]), []);
  const onlyUnknown = buildSessionTree([row({ id: "x", cwd: "" }), row({ id: "y", cwd: "" })]);
  assert.equal(onlyUnknown.length, 1);
  assert.equal(onlyUnknown[0].id, UNKNOWN_DIR_ID);
  assert.equal(onlyUnknown[0].kind, "unknown");
  assert.equal(onlyUnknown[0].totalCount, 2);
  assert.deepEqual(onlyUnknown[0].children, []);
});

test("compareSessionTreeNodes: rank, then case-insensitive name, then name, then id", () => {
  const node = (overrides: Partial<SessionTreeNode>): SessionTreeNode => ({
    id: "/x",
    name: "x",
    path: "/x",
    kind: "dir",
    rank: 1,
    sessions: [],
    children: [],
    ownCount: 0,
    totalCount: 0,
    dirCount: 0,
    ...overrides,
  });
  const sorted = [
    node({ id: UNKNOWN_DIR_ID, name: UNKNOWN_DIR_LABEL, kind: "unknown", rank: 3 }),
    node({ id: RELATIVE_ROOT_ID, name: RELATIVE_ROOT_LABEL, kind: "relative", rank: 2 }),
    node({ id: "/zz", name: "zz" }),
    node({ id: "/AA", name: "AA" }),
    node({ id: "/ab", name: "ab" }),
    node({ id: "/home/alice", name: "~", rank: 0 }),
  ].sort(compareSessionTreeNodes);
  assert.deepEqual(sorted.map((entry) => entry.name), ["~", "AA", "ab", "zz", "(relative)", "(no cwd)"]);
  assert.equal(compareSessionTreeNodes(sorted[0], sorted[0]), 0);
});

// ---------------------------------------------------------------------------
// Flattening + expansion state
// ---------------------------------------------------------------------------

const nestedRows = [
  row({ id: "app", cwd: "/srv/app", updatedAt: "2024-12-03T14:05:00.000Z" }),
  row({ id: "web", cwd: "/srv/app/web", updatedAt: "2024-12-03T14:04:00.000Z" }),
  row({ id: "deep", cwd: "/srv/app/web/deep", updatedAt: "2024-12-03T14:03:00.000Z" }),
  row({ id: "free", cwd: "" }),
];

test("flattenSessionTree: default depth expands only the roots; depth/posinset/setsize/parentId", () => {
  const tree = buildSessionTree(nestedRows, { home: null });
  const defaultRows = flattenSessionTree(tree, defaultExpandedIds(tree));
  assert.deepEqual(
    defaultRows.map((entry) => [entry.kind, entry.key, entry.depth, entry.posInSet, entry.setSize, entry.parentId]),
    [
      ["folder", "/srv/app", 0, 1, 2, null],
      ["folder", "/srv/app/web", 1, 1, 2, "/srv/app"],
      ["session", "s:app", 1, 2, 2, "/srv/app"],
      ["folder", UNKNOWN_DIR_ID, 0, 2, 2, null],
      ["session", "s:free", 1, 1, 1, UNKNOWN_DIR_ID],
    ],
  );
  assert.equal(defaultRows[0].expanded, true);
  assert.equal(defaultRows[1].expanded, false, "depth 1 is collapsed by default");

  // Expanding `web` reveals `deep` under it (sessions after sub-directories).
  const expanded = new Set(allNodeIds(tree));
  const all = flattenSessionTree(tree, expanded);
  assert.deepEqual(
    all.map((entry) => [entry.key, entry.depth, entry.posInSet, entry.setSize]),
    [
      ["/srv/app", 0, 1, 2],
      ["/srv/app/web", 1, 1, 2],
      ["/srv/app/web/deep", 2, 1, 2],
      ["s:deep", 3, 1, 1],
      ["s:web", 2, 2, 2],
      ["s:app", 1, 2, 2],
      [UNKNOWN_DIR_ID, 0, 2, 2],
      ["s:free", 1, 1, 1],
    ],
  );
});

test("flattenSessionTree: an empty expansion set shows only the top-level folders", () => {
  const tree = buildSessionTree(nestedRows, { home: null });
  const rows = flattenSessionTree(tree, new Set());
  assert.deepEqual(rows.map((entry) => entry.key), ["/srv/app", UNKNOWN_DIR_ID]);
  assert.ok(rows.every((entry) => entry.expanded === false && entry.depth === 0));
  assert.equal(rows[0].posInSet, 1);
  assert.equal(rows[0].setSize, 2);
});

test("flattenSessionTree: a leaf folder reports expanded=false even when its id is in the set", () => {
  const leaf: SessionTreeNode = {
    id: "/leaf",
    name: "leaf",
    path: "/leaf",
    kind: "dir",
    rank: 1,
    sessions: [row({ id: "only", cwd: "/leaf" })],
    children: [],
    ownCount: 1,
    totalCount: 1,
    dirCount: 0,
  };
  const empty: SessionTreeNode = { ...leaf, id: "/empty", name: "empty", sessions: [], ownCount: 0, totalCount: 0 };
  const rows = flattenSessionTree([empty, leaf], new Set(["/empty", "/leaf"]));
  assert.deepEqual(
    rows.map((entry) => [entry.key, entry.kind, entry.expanded]),
    [
      ["/empty", "folder", false],
      ["/leaf", "folder", true],
      ["s:only", "session", undefined],
    ],
  );
  assert.equal(rows[2].depth, 1, "a leaf's sessions are still shown under it");
});

test("allNodeIds / defaultExpandedIds / resolveExpanded / toggleExpanded", () => {
  const tree = buildSessionTree(nestedRows, { home: null });
  assert.deepEqual(allNodeIds(tree), ["/srv/app", "/srv/app/web", "/srv/app/web/deep", UNKNOWN_DIR_ID]);
  assert.equal(DEFAULT_EXPANDED_DEPTH, 0);
  assert.deepEqual([...defaultExpandedIds(tree)].sort(), [UNKNOWN_DIR_ID, "/srv/app"].sort());
  assert.deepEqual(
    [...defaultExpandedIds(tree, 1)].sort(),
    [UNKNOWN_DIR_ID, "/srv/app", "/srv/app/web"].sort(),
  );
  assert.deepEqual([...defaultExpandedIds(tree, -1)], []);

  // Defaults, then the overrides win; unknown ids are ignored.
  assert.deepEqual([...resolveExpanded(tree, {})].sort(), [UNKNOWN_DIR_ID, "/srv/app"].sort());
  const resolved = resolveExpanded(tree, {
    "/srv/app": false,
    "/srv/app/web/deep": true,
    "/not-in-tree": false,
  });
  assert.equal(resolved.has("/srv/app"), false, "collapsed override removes a default");
  assert.equal(resolved.has("/srv/app/web/deep"), true, "override can open deeper than the default depth");
  assert.equal(resolved.has("/not-in-tree"), false);
  assert.equal(resolved.has(UNKNOWN_DIR_ID), true);

  // toggleExpanded never mutates its input; the record keeps ids that dropped out.
  const before = { "/srv/app": false };
  const next = toggleExpanded(before, "/srv/app/web", true);
  assert.deepEqual(before, { "/srv/app": false });
  assert.deepEqual(next, { "/srv/app": false, "/srv/app/web": true });
  assert.deepEqual(toggleExpanded(next, "/srv/app", true), { "/srv/app": true, "/srv/app/web": true });
});

// ---------------------------------------------------------------------------
// Search highlighting
// ---------------------------------------------------------------------------

test("highlightParts: literal, case-insensitive, repeatable, regex metacharacters stay literal", () => {
  assert.deepEqual(highlightParts("", "x"), []);
  assert.deepEqual(highlightParts("Alpha", ""), [{ text: "Alpha", match: false }]);
  assert.deepEqual(highlightParts("Alpha", "   "), [{ text: "Alpha", match: false }]);
  assert.deepEqual(highlightParts("Alpha", "zzz"), [{ text: "Alpha", match: false }]);
  assert.deepEqual(highlightParts("Refactor parser", "PARSE"), [
    { text: "Refactor ", match: false },
    { text: "parse", match: true },
    { text: "r", match: false },
  ]);
  // Repeated hits, including a query that covers the whole string.
  assert.deepEqual(highlightParts("a-b-c", "-"), [
    { text: "a", match: false },
    { text: "-", match: true },
    { text: "b", match: false },
    { text: "-", match: true },
    { text: "c", match: false },
  ]);
  assert.deepEqual(highlightParts("aba", "aba"), [{ text: "aba", match: true }]);
  // Regex metacharacters are matched literally (never compiled as a pattern).
  assert.deepEqual(highlightParts("a.*+?()b", ".*+?("), [
    { text: "a", match: false },
    { text: ".*+?(", match: true },
    { text: ")b", match: false },
  ]);
  assert.deepEqual(highlightParts("x(y)z", "("), [
    { text: "x", match: false },
    { text: "(", match: true },
    { text: "y)z", match: false },
  ]);
  // CJK / emoji titles survive intact.
  assert.deepEqual(highlightParts("解决方案-接口", "方案"), [
    { text: "解决", match: false },
    { text: "方案", match: true },
    { text: "-接口", match: false },
  ]);
  assert.deepEqual(highlightParts("🚀 launch", "launch"), [
    { text: "🚀 ", match: false },
    { text: "launch", match: true },
  ]);
});

// ---------------------------------------------------------------------------
// Keyboard navigation + indentation
// ---------------------------------------------------------------------------

function flatForNav(): ReturnType<typeof flattenSessionTree> {
  const tree = buildSessionTree(nestedRows, { home: null });
  return flattenSessionTree(tree, new Set(["/srv/app", UNKNOWN_DIR_ID]));
}

test("treeNavTarget: ArrowDown/ArrowUp move between visible rows and stop at the edges", () => {
  const rows = flatForNav();
  // 0 /srv/app (folder) · 1 /srv/app/web (folder, collapsed) · 2 s:app · 3 (no cwd) · 4 s:free
  assert.equal(rows.length, 5);
  assert.deepEqual(treeNavTarget(rows, 0, "ArrowDown"), { focusIndex: 1 });
  assert.deepEqual(treeNavTarget(rows, 3, "ArrowDown"), { focusIndex: 4 });
  assert.equal(treeNavTarget(rows, 4, "ArrowDown"), null, "last row does not wrap");
  assert.deepEqual(treeNavTarget(rows, 2, "ArrowUp"), { focusIndex: 1 });
  assert.equal(treeNavTarget(rows, 0, "ArrowUp"), null, "first row does not wrap");
  assert.deepEqual(treeNavTarget(rows, 2, "Home"), { focusIndex: 0 });
  assert.deepEqual(treeNavTarget(rows, 2, "End"), { focusIndex: 4 });
  assert.equal(treeNavTarget([], 0, "ArrowDown"), null);
  // An out-of-range index is clamped instead of throwing.
  assert.deepEqual(treeNavTarget(rows, 99, "ArrowUp"), { focusIndex: 3 });
});

test("treeNavTarget: ArrowRight expands a collapsed folder then enters its first child", () => {
  const rows = flatForNav();
  // Collapsed folder → expand in place (`/srv/app/web`).
  assert.deepEqual(treeNavTarget(rows, 1, "ArrowRight"), { focusIndex: 1, toggle: { id: "/srv/app/web", expand: true } });
  // An expanded folder moves to its first child (the next visible row at depth+1).
  assert.deepEqual(treeNavTarget(rows, 0, "ArrowRight"), { focusIndex: 1 });
  // A session row and the `(no cwd)`-bucket session are leaves: nothing to do.
  assert.equal(treeNavTarget(rows, 2, "ArrowRight"), null);
  // A folder whose child set is only its own session still has a child row.
  const leafRows = flatForNav().filter((entry) => entry.key === UNKNOWN_DIR_ID || entry.key === "s:free");
  assert.equal(treeNavTarget(leafRows, 1, "ArrowRight"), null, "session row");
  assert.deepEqual(treeNavTarget(leafRows, 0, "ArrowRight"), { focusIndex: 1 }, "expanded leaf folder → its session");
});

test("treeNavTarget: ArrowLeft collapses an expanded folder, otherwise jumps to the parent", () => {
  const rows = flatForNav();
  assert.deepEqual(treeNavTarget(rows, 0, "ArrowLeft"), { focusIndex: 0, toggle: { id: "/srv/app", expand: false } });
  // A session row or a collapsed folder jumps to its parent folder row.
  assert.deepEqual(treeNavTarget(rows, 2, "ArrowLeft"), { focusIndex: 0 });
  assert.deepEqual(treeNavTarget(rows, 1, "ArrowLeft"), { focusIndex: 0 });
  assert.deepEqual(treeNavTarget(rows, 4, "ArrowLeft"), { focusIndex: 3 });
  // A collapsed top-level folder has no parent row to jump to.
  const collapsedTop = flattenSessionTree(buildSessionTree(nestedRows, { home: null }), new Set(["/srv/app"]));
  assert.equal(collapsedTop[3].key, UNKNOWN_DIR_ID);
  assert.equal(collapsedTop[3].expanded, false);
  assert.equal(treeNavTarget(collapsedTop, 3, "ArrowLeft"), null);
});

test("treeNavTarget: ArrowRight on a folder with no children and no sessions is a no-op", () => {
  const rows = flattenSessionTree(
    [
      {
        id: "/empty",
        name: "empty",
        path: "/empty",
        kind: "dir",
        rank: 1,
        sessions: [],
        children: [],
        ownCount: 0,
        totalCount: 0,
        dirCount: 0,
      },
    ],
    new Set(["/empty"]),
  );
  assert.equal(treeNavTarget(rows, 0, "ArrowRight"), null);
  assert.equal(treeNavTarget(rows, 0, "ArrowLeft"), null, "nothing to collapse and no parent");
});

test("toTreeNavKey + treeIndentLevel: only the six nav keys, indentation capped at 6", () => {
  for (const key of ["ArrowDown", "ArrowUp", "Home", "End", "ArrowLeft", "ArrowRight"] as const) {
    assert.equal(toTreeNavKey(key), key);
  }
  for (const key of ["Enter", " ", "a", "Tab", "Escape", "ArrowLeftRight"]) {
    assert.equal(toTreeNavKey(key), null, key);
  }
  assert.equal(treeIndentLevel(0), 0);
  assert.equal(treeIndentLevel(3), 3);
  assert.equal(treeIndentLevel(6), 6);
  assert.equal(treeIndentLevel(12), MAX_TREE_INDENT, "deep paths stop indenting");
  assert.equal(treeIndentLevel(-4), 0);
  assert.equal(treeIndentLevel(Number.NaN), 0);
  assert.equal(treeIndentLevel(9, 2), 2);
});
