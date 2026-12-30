/**
 * pi-bot/bots.test.ts — unit tests for frontmatter parsing, claim logic, bot
 * listing/finding, which bot a session belongs to, the statusline segment and
 * the tmux helpers.
 *
 * Run with: node --experimental-vm-modules --test bots.test.ts
 * (node ≥ 23.6 strips TS types natively; --experimental-vm-modules keeps the
 * ESM test loader happy)
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import test from "node:test";
import {
	BOTS_ROOT,
	NAME_RE,
	PROJECT_BOTS_DIR,
	botForCwd,
	botLocationForCwd,
	botMatches,
	botNameFromClaim,
	botNameFromCwd,
	botNameFromEnv,
	botNameFromSessionName,
	botRootsForCwd,
	callsignForBotDir,
	defaultBotsRoot,
	findBot,
	findBotsByKeyword,
	findVisibleBot,
	listBots,
	listVisibleBots,
	loadBot,
	parseFrontmatter,
	planCallsignNudge,
	projectBotsForCwd,
	projectBotsRoot,
	repoRootFor,
	repoSlug,
	resolveBotIdentity,
	resolveBotName,
	telecomCallsign,
	tmuxLabel,
	type BotEntry,
} from "./bots.ts";
import {
	BOT_STATUS_COLOR,
	BOT_STATUS_GLYPH,
	BOT_STATUS_KEY,
	BOT_STATUS_PRIORITY,
	publishBotStatus,
	registerBotStatus,
	type BotStatusSink,
} from "./status.ts";
import { fileURLToPath } from "node:url";
import { botArgumentCompletions } from "./completions.ts";
import { botTemplate, createBot, defaultCreateScope } from "./create.ts";
import { botLines } from "./listing.ts";
import { acquireClaim, inspectClaim, pidAlive, readState, releaseClaim, statePath, writeState } from "./claim.ts";
import { TMUX_SESSION, hasWindow, launchArgs, launchBot, listPanesArgs, parsePanes, pollWindowLiveness, runningInPanes, stopBot, tmuxTarget } from "./tmux.ts";

/** A fresh temp bots root: <tmp>/bots/<name>/BOT.md */
function makeRoot(t: test.TestContext, bots: Record<string, string>): string {
	const root = mkdtempSync(join(tmpdir(), "pi-bot-test-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	for (const [name, botMd] of Object.entries(bots)) {
		mkdirSync(join(root, name), { recursive: true });
		writeFileSync(join(root, name, "BOT.md"), botMd, "utf8");
	}
	return root;
}

/* ─── frontmatter parsing ───────────────────────────────────────────────────── */

test("parseFrontmatter: comma list, bracket list and scalars", () => {
	const r = parseFrontmatter(
		["---", "name: admin", "description: 总控/派活", "scope: 全局管理, 报表", "repos: [ /home/sang/workspaces, /tmp/x ]", "---", "", "body line 1", "body line 2"].join("\n"),
	);
	assert.equal(r.hasFrontmatter, true);
	assert.deepEqual(r.data, {
		name: "admin",
		description: "总控/派活",
		scope: ["全局管理", "报表"],
		repos: ["/home/sang/workspaces", "/tmp/x"],
	});
	assert.equal(r.body, "body line 1\nbody line 2");
});

test("parseFrontmatter: tolerates blank lines, comments, no-space keys, quoted values, CRLF", () => {
	const r = parseFrontmatter(
		"---\r\n# a comment\r\n\r\nkey1:value with, comma\r\nkey2: \"quoted, stays one\"\r\n---\r\n\r\nBODY",
	);
	assert.equal(r.hasFrontmatter, true);
	assert.deepEqual(r.data.key1, ["value with", "comma"]);
	assert.equal(r.data.key2, "quoted, stays one"); // fully-quoted scalar keeps its comma
	assert.equal(r.body, "BODY");
});

test("parseFrontmatter: no frontmatter / unterminated block → whole text is body", () => {
	const plain = parseFrontmatter("just instructions, no frontmatter");
	assert.equal(plain.hasFrontmatter, false);
	assert.deepEqual(plain.data, {});
	assert.equal(plain.body, "just instructions, no frontmatter");

	const unterminated = parseFrontmatter("---\nname: x\nnever closed");
	assert.equal(unterminated.hasFrontmatter, false);
	assert.equal(unterminated.body, "---\nname: x\nnever closed");
});

test("parseFrontmatter: skips unknown lines inside the block", () => {
	const r = parseFrontmatter("---\nname: ok\nthis line has no colon\nalso: fine\n---\nbody");
	assert.equal(r.data.name, "ok");
	assert.equal(r.data.also, "fine");
	assert.equal(r.body, "body");
});

/* ─── listing / finding ─────────────────────────────────────────────────────── */

test("loadBot: canonical name is the directory name; frontmatter feeds description/scope/repos", (t) => {
	const root = makeRoot(t, {
		admin: "---\nname: admin\ndescription: 总控/派活\nscope: 全局管理\nrepos: /home/sang/workspaces\n---\n\nYou are the dispatcher.\n",
	});
	const entry = loadBot("admin", root);
	assert.ok(entry?.bot);
	assert.equal(entry.bot.name, "admin");
	assert.equal(entry.bot.description, "总控/派活");
	assert.deepEqual(entry.bot.scope, ["全局管理"]);
	assert.deepEqual(entry.bot.repos, ["/home/sang/workspaces"]);
	assert.equal(entry.bot.dir, join(root, "admin"));
	assert.equal(entry.bot.body, "You are the dispatcher.");
	assert.equal(entry.error, undefined);
});

test("listBots: sorted, skips invalid dir names and non-directories; missing bot → undefined", (t) => {
	const root = makeRoot(t, {
		alpha: "---\ndescription: A\n---\nbody",
		beta: "---\ndescription: B\n---\nbody",
		"bad name": "---\ndescription: never listed\n---\nbody",
	});
	writeFileSync(join(root, "afile.txt"), "not a bot", "utf8");
	const names = listBots(root).map((e) => e.name);
	assert.deepEqual(names, ["alpha", "beta"]);
	assert.equal(loadBot("missing", root), undefined);
	// invalid name never resolves, even if a dir existed
	mkdirSync(join(root, "bad name"), { recursive: true });
	assert.equal(loadBot("bad name", root), undefined);
});

test("loadBot: BOT.md with no frontmatter still loads (body = whole file)", (t) => {
	const root = makeRoot(t, { gamma: "plain instructions only" });
	const entry = loadBot("gamma", root);
	assert.ok(entry?.bot);
	assert.equal(entry.bot.body, "plain instructions only");
	assert.deepEqual(entry.bot.scope, []);
});

test("loadBot: unreadable BOT.md → error entry", (t) => {
	const root = makeRoot(t, { locked: "---\ndescription: x\n---\nbody" });
	chmodSync(join(root, "locked", "BOT.md"), 0o000);
	try {
		const entry = loadBot("locked", root);
		if (process.getuid?.() === 0) {
			assert.ok(entry?.bot); // root ignores permissions; nothing to assert
		} else {
			assert.ok(entry && !entry.bot && /unreadable/.test(entry.error ?? ""));
		}
	} finally {
		chmodSync(join(root, "locked", "BOT.md"), 0o644);
	}
});

test("findBot: alias of loadBot by name; missing → undefined", (t) => {
	const root = makeRoot(t, { admin: "---\ndescription: d\n---\nbody" });
	const found = findBot("admin", root);
	assert.ok(found?.bot);
	assert.equal(found.bot.name, "admin");
	assert.equal(findBot("missing", root), undefined);
});

test("botMatches / findBotsByKeyword: scope + description + name, case-insensitive", (t) => {
	const root = makeRoot(t, {
		yauth: "---\ndescription: 登录/鉴权\nscope: auth, yauth 平台\n---\nbody",
		admin: "---\ndescription: 总控/派活\nscope: 全局管理\n---\nbody",
	});
	const hits = findBotsByKeyword("auth", root);
	assert.deepEqual(hits.map((b) => b.name), ["yauth"]);
	assert.deepEqual(findBotsByKeyword("派活", root).map((b) => b.name), ["admin"]);
	assert.deepEqual(findBotsByKeyword("YAUTH", root).map((b) => b.name), ["yauth"]);
	assert.deepEqual(findBotsByKeyword("nope", root), []);
	const bot = loadBot("yauth", root)!.bot!;
	assert.equal(botMatches(bot, ""), false);
});

test("botForCwd: inside a bot dir → that bot; root itself / unrelated → undefined", (t) => {
	const root = makeRoot(t, { admin: "---\ndescription: d\n---\nbody" });
	assert.equal(botForCwd(join(root, "admin"), root), "admin");
	assert.equal(botForCwd(join(root, "admin", "deeper"), root), "admin");
	assert.equal(botForCwd(root, root), undefined);
	assert.equal(botForCwd("/somewhere/else", root), undefined);
	// against the real root, unrelated dirs never match
	assert.equal(botForCwd("/home/sang/workspaces"), undefined);
});

// pi-telecom callsigns: /^[a-z0-9][a-z0-9_-]{0,31}$/; telecom lowercases names it
// reads (PI_TELECOM_CALLSIGN, /telecom name), so the lowercased bot name is the callsign.
test("telecomCallsign: bare and upper-case bot names become lowercase callsigns; too-long names do not", () => {
	assert.equal(telecomCallsign("admin"), "admin");
	assert.equal(telecomCallsign("Admin"), "admin");
	assert.equal(telecomCallsign("9lives"), "9lives");
	assert.equal(telecomCallsign("code-review"), "code-review");
	assert.equal(telecomCallsign("a".repeat(32)), "a".repeat(32)); // 32 chars is the cap
	assert.equal(telecomCallsign("a".repeat(33)), undefined); // bot names have no length cap
	assert.equal(telecomCallsign(""), undefined);
});

/* ─── the callsign a bot's own directory hands a session ─────────────────────── */

// `pi` started by hand in ~/.pi/bots/<name> is that bot: its OWN dir names it, a
// dir nested in it, the bots root itself and unrelated paths do not.
test("callsignForBotDir: a bot's own dir → the bot; nested / root / elsewhere → undefined", (t) => {
	const root = makeRoot(t, { admin: "---\ndescription: d\n---\nbody" });
	assert.equal(callsignForBotDir(join(root, "admin"), root), "admin");
	assert.equal(callsignForBotDir(`${join(root, "admin")}/`, root), "admin"); // trailing slash
	assert.equal(callsignForBotDir(join(root, "admin", "sub"), root), undefined); // nested: not the bot's own dir
	assert.equal(callsignForBotDir(root, root), undefined);
	assert.equal(callsignForBotDir("/tmp", root), undefined);
	assert.equal(callsignForBotDir("", root), undefined);
	// against the real bots root
	assert.equal(callsignForBotDir(join(BOTS_ROOT, "admin")), "admin");
	assert.equal(callsignForBotDir(join(BOTS_ROOT, "admin", "deep")), undefined);
	assert.equal(callsignForBotDir(BOTS_ROOT), undefined);
	assert.equal(callsignForBotDir("/tmp"), undefined);
});

// The directory name must BE a callsign as pi-telecom spells it (CALLSIGN_PATTERN,
// lowercase): `Admin` is not `admin`, and a space is no name at all.
test("callsignForBotDir: only names pi-telecom spells as callsigns (lowercase, ≤32, no spaces/dots)", (t) => {
	const root = makeRoot(t, {});
	assert.equal(callsignForBotDir(join(root, "Admin"), root), undefined);
	assert.equal(callsignForBotDir(join(root, "a b"), root), undefined);
	assert.equal(callsignForBotDir(join(root, ".hidden"), root), undefined);
	assert.equal(callsignForBotDir(join(root, "code-review"), root), "code-review");
	assert.equal(callsignForBotDir(join(root, "9lives"), root), "9lives");
	assert.equal(callsignForBotDir(join(root, "a".repeat(32)), root), "a".repeat(32));
	assert.equal(callsignForBotDir(join(root, "a".repeat(33)), root), undefined);
});

test("planCallsignNudge: a session in a bot's own dir renames to the bot, unless it already is", (t) => {
	const root = makeRoot(t, { admin: "---\ndescription: d\n---\nbody" });
	const cwd = join(root, "admin");
	assert.deepEqual(planCallsignNudge({ cwd, root }), { action: "set", callsign: "admin" });
	// a resumed session holding another (auto) word still takes the bot's name
	assert.deepEqual(planCallsignNudge({ cwd, root, remembered: { callsign: "alpha", chosen: false } }), {
		action: "set",
		callsign: "admin",
	});
	// already the bot's name: nothing to do
	assert.deepEqual(planCallsignNudge({ cwd, root, remembered: { callsign: "admin", chosen: false } }), {
		action: "skip",
		why: "already",
	});
});

// PI_TELECOM_CALLSIGN (the tmux launcher) and a word the human chose stay; a
// subagent child is named after its parent by pi-telecom, and only the bot's own
// dir counts. A word a live peer holds is pi-telecom's own answer to
// `/telecom name` ("… is taken in this project") — never decided — or tested — here.
test("planCallsignNudge: never over env, a chosen word, a child, or outside the bot's own dir", (t) => {
	const root = makeRoot(t, { admin: "---\ndescription: d\n---\nbody" });
	const cwd = join(root, "admin");
	// PI_TELECOM_CALLSIGN wins, whatever it says; a blank one is no word at all
	assert.deepEqual(planCallsignNudge({ cwd, root, env: "admin" }), { action: "skip", why: "env" });
	assert.deepEqual(planCallsignNudge({ cwd, root, env: "zulu" }), { action: "skip", why: "env" });
	assert.deepEqual(planCallsignNudge({ cwd, root, env: "  " }), { action: "set", callsign: "admin" });
	// a word its human gave the session (`/telecom name`) is kept
	assert.deepEqual(planCallsignNudge({ cwd, root, remembered: { callsign: "zulu", chosen: true } }), {
		action: "skip",
		why: "chosen",
	});
	// a subagent child is its parent's, not a bot
	assert.deepEqual(planCallsignNudge({ cwd, root, child: true }), { action: "skip", why: "child" });
	// only the bot's own directory names a bot
	assert.deepEqual(planCallsignNudge({ cwd: join(root, "admin", "sub"), root }), { action: "skip", why: "no-bot-dir" });
	assert.deepEqual(planCallsignNudge({ cwd: root, root }), { action: "skip", why: "no-bot-dir" });
	assert.deepEqual(planCallsignNudge({ cwd: "/tmp", root }), { action: "skip", why: "no-bot-dir" });
	assert.deepEqual(planCallsignNudge({ cwd: undefined, root }), { action: "skip", why: "no-bot-dir" });
	assert.deepEqual(planCallsignNudge({ cwd: join(root, "Admin"), root }), { action: "skip", why: "no-bot-dir" });
});

/* ─── claim logic ───────────────────────────────────────────────────────────── */

test("claim: acquire on free bot, refresh by same session, live-other refused, stale takeover", (t) => {
	const root = makeRoot(t, { admin: "---\ndescription: d\n---\nbody" });
	const me = "session-me";
	const mine = acquireClaim("admin", { sessionId: me }, root);
	assert.equal(mine.ok, true);
	assert.equal(inspectClaim("admin", me, root).kind, "mine");

	// re-acquire by the same session refreshes instead of refusing
	assert.equal(acquireClaim("admin", { sessionId: me }, root).ok, true);

	// a LIVE other session (its pid = this test process) is refused with holder info
	const other = acquireClaim("admin", { sessionId: "session-other", pid: process.pid }, root);
	assert.equal(other.ok, false);
	assert.equal(other.holder?.sessionId, me);
	assert.match(other.error ?? "", /live session session-me/);
	assert.equal(inspectClaim("admin", "session-other", root).kind, "live-other");

	// release only by the holder; a live other session cannot steal it
	assert.equal(releaseClaim("admin", "session-other", root), false);
	assert.equal(readState("admin", root).claim?.sessionId, me);
	assert.equal(releaseClaim("admin", me, root), true);
	assert.equal(inspectClaim("admin", me, root).kind, "free");
	assert.equal(readState("admin", root).status, "idle");

	// a stale claim (holder pid gone) is taken over silently
	const dead = spawnSync("true");
	const deadPid = dead.pid ?? 0;
	assert.equal(pidAlive(deadPid), false);
	writeState("admin", { claim: { sessionId: "ghost", pid: deadPid, since: "2020-01-01T00:00:00Z" }, status: "busy", updatedAt: "" }, root);
	assert.equal(inspectClaim("admin", me, root).kind, "stale");
	const takeover = acquireClaim("admin", { sessionId: me }, root);
	assert.equal(takeover.ok, true);
	assert.equal(takeover.state?.claim?.sessionId, me);
	assert.equal(inspectClaim("admin", me, root).kind, "mine");
});

test("claim: pidAlive probes only real pids", () => {
	assert.equal(pidAlive(process.pid), true);
	assert.equal(pidAlive(0), false);
	assert.equal(pidAlive(-1), false);
	assert.equal(pidAlive(Number.NaN), false);
});

test("state.json: atomic write leaves no tmp files; corrupt file reads as default", (t) => {
	const root = makeRoot(t, { admin: "---\ndescription: d\n---\nbody" });
	writeState("admin", { claim: { sessionId: "s1", pid: 1, tmuxSession: "pi-bot:admin", since: "now" }, status: "busy", updatedAt: "" }, root);
	const leftover = readdirSync(join(root, "admin")).filter((f) => f.includes(".tmp-"));
	assert.deepEqual(leftover, []);
	const onDisk = JSON.parse(readFileSync(statePath("admin", root), "utf8"));
	assert.equal(onDisk.claim.sessionId, "s1");
	assert.equal(onDisk.status, "busy");
	assert.match(onDisk.updatedAt, /^\d{4}-\d{2}-\d{2}T/);

	writeFileSync(statePath("admin", root), "{not json", "utf8");
	const corrupted = readState("admin", root);
	assert.deepEqual(corrupted, { claim: null, status: "idle", updatedAt: "" });
	assert.equal(acquireClaim("admin", { sessionId: "s2" }, root).ok, true); // corrupt claim does not block
});

/* ─── tmux helpers ──────────────────────────────────────────────────────────── */

// ONE shared session `pi-bot`, one window per bot; `pi-bot:<bot>` is the
// window's tmux target (session:window) and the value recorded in claims — it is
// also the bot's pi session name (its telecom callsign is the bare bot name).
test("tmux: shared session pi-bot + per-bot window target, name validation and absence detection", () => {
	assert.equal(TMUX_SESSION, "pi-bot");
	assert.equal(tmuxTarget("admin"), "pi-bot:admin");
	assert.equal(hasWindow("zz-no-such-bot"), false); // works (false) even when tmux is missing
	assert.equal(hasWindow("bad name; rm -rf"), false); // invalid names are refused, never passed to tmux
});

// `hasWindow` reads a `tmux list-panes -s` dump of the WHOLE shared session:
// without `-s`, `list-panes -t <session>` lists only the current window's panes,
// so every bot in a non-active window looked dead and `launchBot` spawned a
// second window for a bot that was already running.
test("listPanesArgs: `-s` (every window of the session) + window-name/pane_dead format", () => {
	const args = listPanesArgs();
	assert.deepEqual(args, ["list-panes", "-s", "-t", "pi-bot", "-F", "#{window_name}\t#{pane_dead}"]);
	assert.ok(args.includes("-s"), "-s is what makes all windows visible");
	assert.equal(args.includes("-t"), true);
	assert.equal(args[args.indexOf("-t") + 1], TMUX_SESSION);
});

// The dump has one `<window name>\t<pane dead>` row per pane, across all windows
// and all panes of a window (pi-panel adds a sidebar pane); a window counts as
// running when AT LEAST ONE of its panes is alive.
test("runningInPanes / parsePanes: any window, any live pane; dead-only windows are not running", () => {
	// two bots, the active window is the LAST one (the regression: alpha used to look dead)
	const dump = ["alpha\t0", "beta\t0"].join("\n");
	assert.deepEqual(parsePanes(dump), [
		{ window: "alpha", dead: false },
		{ window: "beta", dead: false },
	]);
	assert.equal(runningInPanes(dump, "alpha"), true); // the first window is not the active one
	assert.equal(runningInPanes(dump, "beta"), true);
	assert.equal(runningInPanes(dump, "gamma"), false); // no such window

	// a window with a dead pane only (remain-on-exit) is not a running bot
	assert.equal(runningInPanes("alpha\t1\nbeta\t0", "alpha"), false);
	// pi + pi-panel sidebar: one pane died, the other still runs → running
	assert.equal(runningInPanes("alpha\t1\nalpha\t0\nbeta\t0", "alpha"), true);
	assert.equal(runningInPanes("alpha\t1\nalpha\t1\nbeta\t0", "alpha"), false);
	// window names are matched exactly, never by prefix/substring
	assert.equal(runningInPanes("alpha2\t0\nbeta\t0", "alpha"), false);

	// empty / malformed dumps are not running (no tmux session, odd output, CRLF)
	assert.deepEqual(parsePanes(""), []);
	assert.equal(runningInPanes("", "alpha"), false);
	assert.equal(runningInPanes("alpha\n", "alpha"), false); // no tab → skipped
	assert.equal(runningInPanes("alpha\t0\r\n", "alpha"), true);
});

// The window command runs `<pi> --name pi-bot:<bot>` with PI_TELECOM_CALLSIGN=<bot>
// in its env: tmux execs the command argv directly (no shell), so the env rides
// through tmux's own `-e NAME=value` option, BEFORE the command argv. A
// `VAR=value` argv element would make tmux look for a program of that name.
test("launchArgs: `-e PI_TELECOM_CALLSIGN=<bot>` before the command argv + pi-bot:<bot> --name; invalid callsigns skip `-e`", () => {
	const dir = "/bots/admin";
	const envOf = (args: string[]) => args.filter((a) => a.startsWith("PI_TELECOM_CALLSIGN="));
	const piBin = "/bin/pi";

	const fresh = launchArgs("admin", dir, piBin, false);
	assert.deepEqual(fresh, [
		"new-session", "-d", "-s", "pi-bot", "-n", "admin", "-c", dir,
		"-e", "PI_TELECOM_CALLSIGN=admin", piBin, "--name", "pi-bot:admin",
	]);
	// `-t pi-bot:` (trailing colon): a bot named `pi-bot` would otherwise be read
	// as a window target in its own session ("index 0 in use").
	const withSession = launchArgs("admin", dir, piBin, true);
	assert.deepEqual(withSession, [
		"new-window", "-t", "pi-bot:", "-n", "admin", "-c", dir,
		"-e", "PI_TELECOM_CALLSIGN=admin", piBin, "--name", "pi-bot:admin",
	]);
	// the env goes through `-e` (never as a bare argv element) and is the last thing before the command
	for (const args of [fresh, withSession]) {
		assert.ok(args.indexOf("-e") < args.indexOf(piBin), "-e must precede the command argv");
		assert.equal(args[args.indexOf("-e") + 1], `PI_TELECOM_CALLSIGN=admin`);
		// env value stays within telecom-safe characters (no shell metacharacters)
		assert.match(envOf(args)[0], /^PI_TELECOM_CALLSIGN=[a-z0-9][a-z0-9_-]{0,31}$/);
		// the env assignment is never an argv element of its own
		assert.equal(args.filter((a) => a.includes("=")).length, 1);
	}

	// a name that can not be a callsign (33 chars) still launches, without `-e`
	const long = "a".repeat(33);
	const noCallsign = launchArgs(long, "/bots/x", piBin, false);
	assert.deepEqual(noCallsign, ["new-session", "-d", "-s", "pi-bot", "-n", long, "-c", "/bots/x", piBin, "--name", `pi-bot:${long}`]);
	assert.deepEqual(envOf(noCallsign), []);
	assert.equal(noCallsign.includes("-e"), false);
	assert.equal(launchArgs(long, "/bots/x", piBin, true).includes("-e"), false);
});

// `launchBot` does not trust tmux's exit 0: it watches the new window and reports
// a window that exited immediately as a failure. The watch is a plain poll loop.
test("pollWindowLiveness: true only when the window survives the whole window; false at once when it is gone", () => {
	// survives every check
	let checks = 0;
	assert.equal(
		pollWindowLiveness(() => {
			checks++;
			return true;
		}, 60, 20),
		true,
	);
	assert.ok(checks >= 2, `expected repeated checks, got ${checks}`);

	// the window is gone on the 2nd check: fails right away (and says so)
	let alive = 1; // first check alive, then gone
	let probes = 0;
	assert.equal(
		pollWindowLiveness(() => {
			probes++;
			return alive-- > 0;
		}, 5_000, 10),
		false,
	);
	assert.equal(probes, 2); // no waiting out the 5s timeout

	// already gone on the first check
	assert.equal(pollWindowLiveness(() => false, 5_000, 10), false);

	// a zero timeout still checks once
	let once = 0;
	assert.equal(
		pollWindowLiveness(() => {
			once++;
			return true;
		}, 0, 10),
		true,
	);
	assert.equal(once, 1);
});

test("tmux: launchBot refuses invalid names and missing bot dirs without spawning", () => {
	const badName = launchBot("bad name; rm -rf", "/tmp");
	assert.equal(badName.ok, false);
	assert.equal(badName.created, false);
	assert.match(badName.error ?? "", /invalid bot name/);

	const missingDir = launchBot("zz-no-such-bot-xyz", "/nonexistent-dir-for-pi-bot-test");
	assert.equal(missingDir.ok, false);
	assert.equal(missingDir.created, false);
	assert.match(missingDir.error ?? "", /does not exist/);
});

// stopBot kills a bot's window (tmux ends the shared session when its last
// window closes). Invalid names never reach tmux; missing window/session → false.
test("tmux: stopBot refuses invalid names; missing window returns false", () => {
	assert.equal(stopBot("bad name; rm -rf"), false);
	assert.equal(stopBot("zz-no-such-bot-xyz"), false);
});

/* ─── listing (listing.ts — /pi-bot list/status + pi-bot tool) ───── */

// One name line per bot, then one indented line per field (no tmux line —
// whether a window exists says nothing about who is playing the bot).
// `bot-scope` is the VISIBILITY scope (global vs a repo's .pi-bot); `scope` is
// the bot's own mission statement from BOT.md.
test("botLines: one name line + one indented line per field", (t) => {
	const root = makeRoot(t, {
		admin: "---\ndescription: 总控/派活\nscope: 全局管理\nrepos: /home/sang/workspaces\n---\nbody",
	});
	const meta = loadBot("admin", root)!.bot!;
	assert.deepEqual(botLines(meta, "session-x", root), [
		"• admin (总控/派活)",
		"  bot-scope: global",
		`  dir: ${join(root, "admin")}`,
		"  scope: 全局管理",
		"  repos: /home/sang/workspaces",
		"  claim: free",
	]);
});

test("botLines: missing description/scope/repos are omitted cleanly", (t) => {
	const root = makeRoot(t, { bare: "plain instructions" });
	const meta = loadBot("bare", root)!.bot!;
	assert.deepEqual(botLines(meta, "session-x", root), ["• bare", "  bot-scope: global", `  dir: ${join(root, "bare")}`, "  claim: free"]);
});

test("botLines: held claim gets its own indented line", (t) => {
	const root = makeRoot(t, { admin: "---\ndescription: 总控/派活\n---\nbody" });
	acquireClaim("admin", { sessionId: "s1" }, root);
	const meta = loadBot("admin", root)!.bot!;
	const lines = botLines(meta, "s1", root);
	assert.equal(lines[0], "• admin (总控/派活)");
	assert.match(lines[lines.length - 1], /^  claim: held by THIS session \(pid \d+, since \d{4}-/);
});

/* ─── /pi-bot argument completions ─────────────────────────────────────────────────── */

// Pi renders `label` as the menu's primary text and inserts `value` on accept,
// so value must be the completed argument and label must lead with the bot name.
test("botArgumentCompletions: bots first (`name (description)` labels), then status/launch/off/create with Chinese labels", (t) => {
	const root = makeRoot(t, {
		admin: "---\ndescription: 总控/派活\n---\nbody",
		nodesc: "plain instructions",
	});
	const all = botArgumentCompletions("", listBots(root));
	assert.ok(all);
	assert.deepEqual(all.map((i) => i.value), ["admin", "nodesc", "status", "launch", "off", "create"]);
	assert.deepEqual(all.map((i) => i.label), [
		"admin (总控/派活)",
		"nodesc", // no description → bare name
		"status — 查看当前 bot 的 claim 状态",
		"launch <name> — 在共享 tmux 会话 pi-bot 里启动该 bot",
		"off — 解除当前 session 的 bot 身份",
		"create <name> [--project|--global] — 创建 bot（repo 内默认 .pi-bot/<name>）",
	]);
});

test("botArgumentCompletions: skips unreadable bots, filters by value prefix, null when nothing matches", () => {
	const entries: BotEntry[] = [
		{ name: "admin", dir: "/x/admin", bot: { name: "admin", description: "总控/派活", scope: [], repos: [], dir: "/x/admin", body: "" } },
		{ name: "broken", dir: "/x/broken", error: "BOT.md unreadable: boom" },
	];
	assert.deepEqual(botArgumentCompletions("ad", entries)!.map((i) => i.value), ["admin"]);
	assert.deepEqual(botArgumentCompletions("st", entries)!.map((i) => i.value), ["status"]);
	assert.deepEqual(botArgumentCompletions("o", entries)!.map((i) => i.value), ["off"]);
	assert.equal(botArgumentCompletions("zz", entries), null);
	// `pi-bot:<name>` (tolerated by the handler) is not offered as a completion
	assert.equal(botArgumentCompletions("pi-bot:", entries), null);
});

/* ─── which bot does this session belong to ─────────────────────────────────── */

// A throwaway bots root: <root>/<name>/BOT.md (+ optional state.json claim).
interface IdentityFixture {
	root: string;
	repo: string;
	addBot(name: string, claimSessionId?: string): string;
}

function identityFixture(t: { after(fn: () => void): void }): IdentityFixture {
	const base = mkdtempSync(join(tmpdir(), "pi-bot-identity-"));
	const root = join(base, "bots");
	const repo = join(base, "work");
	mkdirSync(root, { recursive: true });
	mkdirSync(repo, { recursive: true });
	t.after(() => rmSync(base, { recursive: true, force: true }));
	return {
		root,
		repo,
		addBot(name, claimSessionId) {
			const dir = join(root, name);
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, "BOT.md"), `---\nname: ${name}\n---\n\nbot ${name}\n`, "utf8");
			if (claimSessionId !== undefined) {
				writeFileSync(
					join(dir, "state.json"),
					JSON.stringify({ claim: { sessionId: claimSessionId, tmuxSession: `pi-bot:${name}` } }),
					"utf8",
				);
			}
			return dir;
		},
	};
}

test("defaultBotsRoot follows HOME", (t) => {
	const saved = process.env.HOME;
	t.after(() => {
		if (saved === undefined) delete process.env.HOME;
		else process.env.HOME = saved;
	});
	process.env.HOME = "/tmp/some-home";
	assert.equal(defaultBotsRoot(), "/tmp/some-home/.pi/bots");
});

test("defaultBotsRoot never falls back to a cwd-relative .pi/bots", (t) => {
	const savedHome = process.env.HOME;
	const savedUserProfile = process.env.USERPROFILE;
	const savedCwd = process.cwd();
	t.after(() => {
		process.chdir(savedCwd);
		if (savedHome === undefined) delete process.env.HOME;
		else process.env.HOME = savedHome;
		if (savedUserProfile === undefined) delete process.env.USERPROFILE;
		else process.env.USERPROFILE = savedUserProfile;
	});
	const f = identityFixture(t);
	// A decoy bots tree in the process cwd: `<cwd>/.pi/bots/decoy`.
	const decoyDir = join(f.repo, ".pi", "bots", "decoy");
	mkdirSync(decoyDir, { recursive: true });
	writeFileSync(join(decoyDir, "BOT.md"), "---\nname: decoy\n---\n", "utf8");
	process.chdir(f.repo);
	process.env.HOME = "";
	process.env.USERPROFILE = "";

	const root = defaultBotsRoot();
	assert.ok(isAbsolute(root), `root must be absolute, got ${root}`);
	// Some runtimes resolve a real home for an empty HOME (bun does), so the root
	// may exist — but it is never the cwd-relative `.pi/bots` decoy.
	assert.notEqual(root, join(".pi", "bots"));
	// the decoy must never be probed through the default root
	assert.equal(botNameFromEnv({ PI_TELECOM_CALLSIGN: "decoy" }, root), undefined);
	assert.equal(
		resolveBotName({
			env: { PI_TELECOM_CALLSIGN: "decoy" },
			sessionId: "sess-decoy",
			cwd: decoyDir,
			sessionName: "pi-bot:decoy",
		}),
		undefined,
	);
});

test("env callsign names the bot only when it is a declared bot", (t) => {
	const f = identityFixture(t);
	f.addBot("admin");
	f.addBot("Pi-Extension");
	assert.equal(botNameFromEnv({ PI_TELECOM_CALLSIGN: "admin" }, f.root), "admin");
	// telecom lowercases callsigns; the bot dir may keep its case
	assert.equal(botNameFromEnv({ PI_TELECOM_CALLSIGN: "pi-extension" }, f.root), "Pi-Extension");
	// an auto-picked NATO callsign or a leaked env names no bot
	assert.equal(botNameFromEnv({ PI_TELECOM_CALLSIGN: "charlie" }, f.root), undefined);
	assert.equal(botNameFromEnv({ PI_TELECOM_CALLSIGN: "" }, f.root), undefined);
	assert.equal(botNameFromEnv({}, f.root), undefined);
	assert.equal(botNameFromEnv(undefined, f.root), undefined);
});

test("state.json claim names the bot of this session id only", (t) => {
	const f = identityFixture(t);
	f.addBot("admin", "sess-admin");
	f.addBot("pi-extension", "sess-ext");
	f.addBot("idle-bot");
	assert.equal(botNameFromClaim("sess-ext", f.root), "pi-extension");
	assert.equal(botNameFromClaim("sess-admin", f.root), "admin");
	assert.equal(botNameFromClaim("someone-else", f.root), undefined);
	assert.equal(botNameFromClaim("", f.root), undefined);
	assert.equal(botNameFromClaim(undefined, f.root), undefined);
	// missing root, broken state.json
	assert.equal(botNameFromClaim("sess-ext", join(f.root, "nope")), undefined);
	mkdirSync(join(f.root, "broken"), { recursive: true });
	writeFileSync(join(f.root, "broken", "BOT.md"), "x", "utf8");
	writeFileSync(join(f.root, "broken", "state.json"), "{not json", "utf8");
	assert.equal(botNameFromClaim("sess-ext", f.root), "pi-extension");
});

test("a state.json claim only names a bot whose BOT.md is still there", (t) => {
	const f = identityFixture(t);
	f.addBot("admin", "sess-admin");
	// half-removed bot dir: only the stale claim is left behind
	const gone = join(f.root, "gone");
	mkdirSync(gone, { recursive: true });
	writeFileSync(
		join(gone, "state.json"),
		JSON.stringify({ claim: { sessionId: "sess-gone", tmuxSession: "pi-bot:gone" } }),
		"utf8",
	);
	assert.equal(botNameFromClaim("sess-gone", f.root), undefined);
	assert.equal(botNameFromClaim("sess-admin", f.root), "admin");
	assert.equal(
		resolveBotName({ env: {}, sessionId: "sess-gone", cwd: f.repo, sessionName: "sess", root: f.root }),
		undefined,
	);
});

test("cwd inside ~/.pi/bots/<name> names that bot, a repo names none", (t) => {
	const f = identityFixture(t);
	const adminDir = f.addBot("admin");
	assert.equal(botNameFromCwd(adminDir, f.root), "admin");
	assert.equal(botNameFromCwd(join(adminDir, "sessions", "x"), f.root), "admin");
	// the bots root itself, an undeclared dir, and a plain repo
	assert.equal(botNameFromCwd(f.root, f.root), undefined);
	assert.equal(botNameFromCwd(f.repo, f.root), undefined);
	mkdirSync(join(f.root, "not-a-bot"), { recursive: true });
	assert.equal(botNameFromCwd(join(f.root, "not-a-bot"), f.root), undefined);
	assert.equal(botNameFromCwd("", f.root), undefined);
	assert.equal(botNameFromCwd(undefined, f.root), undefined);
	// a path that merely shares the root prefix is not inside it
	assert.equal(botNameFromCwd(`${f.root}-other/admin`, f.root), undefined);
});

test("session name pi-bot:<name> is a fallback for declared bots only", (t) => {
	const f = identityFixture(t);
	f.addBot("admin");
	assert.equal(botNameFromSessionName("pi-bot:admin", f.root), "admin");
	assert.equal(botNameFromSessionName("pi-bot:ghost", f.root), undefined);
	assert.equal(botNameFromSessionName("an auto title", f.root), undefined);
	assert.equal(botNameFromSessionName("", f.root), undefined);
	assert.equal(botNameFromSessionName(null, f.root), undefined);
});

test("resolveBotName prefers env > claim > cwd > session name", (t) => {
	const f = identityFixture(t);
	const adminDir = f.addBot("admin", "sess-1");
	const extDir = f.addBot("pi-extension", "sess-2");
	f.addBot("third");
	const cwd = extDir;

	assert.equal(
		resolveBotName({ env: { PI_TELECOM_CALLSIGN: "third" }, sessionId: "sess-1", cwd, sessionName: "pi-bot:admin", root: f.root }),
		"third",
	);
	assert.equal(
		resolveBotName({ env: {}, sessionId: "sess-1", cwd, sessionName: "pi-bot:third", root: f.root }),
		"admin",
	);
	assert.equal(
		resolveBotName({ env: {}, sessionId: "unknown", cwd, sessionName: "pi-bot:admin", root: f.root }),
		"pi-extension",
	);
	assert.equal(
		resolveBotName({ env: {}, sessionId: "unknown", cwd: f.repo, sessionName: "pi-bot:admin", root: f.root }),
		"admin",
	);
	// non-bot session: a plain repo with no env, no claim, no bot cwd, plain name
	assert.equal(
		resolveBotName({ env: {}, sessionId: "unknown", cwd: f.repo, sessionName: "fix pi-status", root: f.root }),
		undefined,
	);
	assert.ok(adminDir !== f.repo);
});

test("resolveBotName defaults to ~/.pi/bots and process.env", (t) => {
	const f = identityFixture(t);
	const savedHome = process.env.HOME;
	const savedCallsign = process.env.PI_TELECOM_CALLSIGN;
	t.after(() => {
		if (savedHome === undefined) delete process.env.HOME;
		else process.env.HOME = savedHome;
		if (savedCallsign === undefined) delete process.env.PI_TELECOM_CALLSIGN;
		else process.env.PI_TELECOM_CALLSIGN = savedCallsign;
	});
	process.env.HOME = join(f.root, "..", "home");
	mkdirSync(join(process.env.HOME, ".pi", "bots", "admin"), { recursive: true });
	writeFileSync(join(process.env.HOME, ".pi", "bots", "admin", "BOT.md"), "x", "utf8");
	delete process.env.PI_TELECOM_CALLSIGN;
	assert.equal(resolveBotName({ cwd: f.repo }), undefined);
	assert.equal(resolveBotName({ cwd: join(process.env.HOME, ".pi", "bots", "admin") }), "admin");
	process.env.PI_TELECOM_CALLSIGN = "admin";
	assert.equal(resolveBotName({ cwd: f.repo }), "admin");
});

/* ─── statusline segment (published through pi-status's ext-status) ─────────── */

// pi-tui's `visibleWidth` for these codepoints: every glyph involved is
// single-width, so the cell count is the codepoint count. (The astral glyph is
// a surrogate pair in UTF-16 — `"...".length` would over-measure it, `[...s]`
// does not; pi-status's own render tests measure it with the real kernel.)
const visibleWidth = (s: string): number => [...s].length;

function recordingSink(): { sink: BotStatusSink; registered: Array<[string, unknown]>; statuses: Array<[string, string | undefined]> } {
	const registered: Array<[string, unknown]> = [];
	const statuses: Array<[string, string | undefined]> = [];
	return {
		registered,
		statuses,
		sink: {
			registerSource: (key, source) => registered.push([key, source]),
			setStatus: (key, text) => statuses.push([key, text]),
		},
	};
}

test("status: registration carries the glyph, color and priority of the segment", () => {
	const rec = recordingSink();
	registerBotStatus(rec.sink);
	assert.deepEqual(rec.registered, [
		[BOT_STATUS_KEY, { glyph: BOT_STATUS_GLYPH, color: BOT_STATUS_COLOR, priority: BOT_STATUS_PRIORITY }],
	]);
	assert.equal(BOT_STATUS_KEY, "ext-lead");
	assert.equal(BOT_STATUS_COLOR, "orange");
	// >= 90: the render kernel never drops such a segment (the title yields)
	assert.equal(BOT_STATUS_PRIORITY, 105);
	assert.ok(BOT_STATUS_PRIORITY >= 90);

	// The glyph is nf-md-robot (U+F06A9): one codepoint, one grapheme, one
	// terminal cell, and no emoji variation/ZWJ sequence.
	const glyph = BOT_STATUS_GLYPH;
	assert.equal(glyph.codePointAt(0), 0xf06a9);
	assert.equal(glyph.length, 2, "astral codepoint is a surrogate pair");
	assert.equal([...glyph].length, 1);
	assert.equal(visibleWidth(glyph), 1, "one terminal cell");
	assert.ok(!/\p{Extended_Pictographic}/u.test(glyph), "not an emoji");
	assert.ok(!/\uFE0F|\u200D/u.test(glyph), "no variation selector or ZWJ");
	// glyph + space + a 5-char name = 7 cells, measured cell-by-cell
	assert.equal(visibleWidth(`${glyph} admin`), 7);
	assert.equal(visibleWidth(`${glyph} admin`), visibleWidth(glyph) + 1 + visibleWidth("admin"));
});

test("status: the bot name is published bare (glyph stays presentation-only), non-bot clears", (t) => {
	const f = identityFixture(t);
	const adminDir = f.addBot("admin", "sess-admin");
	const rec = recordingSink();
	const probe = (extra: Partial<Parameters<typeof resolveBotName>[0]>) =>
		publishBotStatus(rec.sink, { env: {}, sessionId: "nobody", cwd: f.repo, sessionName: "sess", root: f.root, ...extra });

	// a plain repo session belongs to no bot -> nothing published (segment gone)
	assert.equal(probe({}), undefined);
	// identity sources, strongest first (same precedence as resolveBotName)
	assert.equal(probe({ cwd: adminDir }), "admin");
	assert.equal(probe({ sessionId: "sess-admin" }), "admin");
	assert.equal(probe({ sessionName: "pi-bot:admin" }), "admin");
	assert.equal(probe({ env: { PI_TELECOM_CALLSIGN: "admin" } }), "admin");
	assert.equal(probe({ env: { PI_TELECOM_CALLSIGN: "charlie" } }), undefined);

	// Everything went to the same key, in order, with the bare name — the glyph
	// never travels in the text, so it cannot leak into a web card.
	assert.deepEqual(rec.statuses, [
		[BOT_STATUS_KEY, undefined],
		[BOT_STATUS_KEY, "admin"],
		[BOT_STATUS_KEY, "admin"],
		[BOT_STATUS_KEY, "admin"],
		[BOT_STATUS_KEY, "admin"],
		[BOT_STATUS_KEY, undefined],
	]);
	for (const [, text] of rec.statuses) {
		if (text === undefined) continue;
		assert.ok(!text.includes(BOT_STATUS_GLYPH), text);
		assert.equal(visibleWidth(`${BOT_STATUS_GLYPH} ${text}`), 7);
	}
});

test("status: pi-status's shipped config carries the generic lead slot pi-bot publishes to", () => {
	// The one cross-extension contract: pi-bot publishes under BOT_STATUS_KEY,
	// pi-status's config.json decides where that key lands. pi-status itself must
	// know nothing about bots — the slot names no glyph, color or priority, and
	// pi-bot's registration is what supplies them.
	const here = dirname(fileURLToPath(import.meta.url));
	const shipped = JSON.parse(readFileSync(join(here, "..", "pi-status", "config.json"), "utf8"));
	const render = shipped.render;
	const left = render.lines[0].left as string[];
	const at = left.findIndex((name) => render.modules[name]?.key === BOT_STATUS_KEY);
	assert.ok(at >= 0, `line 0 left: ${JSON.stringify(left)}`);
	assert.ok(at < left.indexOf("title"), `line 0 left: ${JSON.stringify(left)}`);
	const module = render.modules[left[at]!];
	assert.equal(module.source, "ext-status");
	assert.equal(module.lead, true, "hoisted into the web card header, before the title");
	assert.equal(module.glyph, undefined, "presentation belongs to pi-bot, not pi-status");
	assert.equal(module.color, undefined);
	assert.equal(module.priority, undefined);
	// no bot wording anywhere in pi-status's configuration
	assert.ok(!/\bbots?\b|pi-bot|callsign/i.test(JSON.stringify(shipped)), "pi-status config must not mention bots");
});

/* ─── project-scoped bots (<repo>/.pi-bot/<name>) ───────────────────────────── */

// A throwaway world: a global bots root, two independent git repos, and a plain
// directory outside any repo. `<repo>/.pi-bot/<name>/BOT.md` (+ optional claim).
interface ProjectFixture {
	root: string;
	/** a repo (real `git init`) */
	repo: string;
	/** a SECOND repo: its project bots must stay invisible from `repo` and vice versa */
	other: string;
	/** a plain directory outside every repo (no `.git` above it) */
	outside: string;
	addGlobal(name: string, claimSessionId?: string): string;
	addProject(repo: string, name: string, claimSessionId?: string): string;
}

/** `git init` a directory (a `.git` DIR); falls back to an empty `.git` when git is missing. */
function gitRepo(dir: string): string {
	mkdirSync(dir, { recursive: true });
	const r = spawnSync("git", ["init", "-q", dir], { encoding: "utf8" });
	if (r.status !== 0) mkdirSync(join(dir, ".git"), { recursive: true });
	return dir;
}

function writeBot(dir: string, name: string, claimSessionId?: string): string {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "BOT.md"), `---\nname: ${name}\ndescription: ${name} bot\n---\n\nbot ${name}\n`, "utf8");
	if (claimSessionId !== undefined) {
		writeFileSync(
			join(dir, "state.json"),
			JSON.stringify({ claim: { sessionId: claimSessionId, tmuxSession: `pi-bot:${name}` } }),
			"utf8",
		);
	}
	return dir;
}

function projectFixture(t: { after(fn: () => void): void }): ProjectFixture {
	const base = mkdtempSync(join(tmpdir(), "pi-bot-project-"));
	const root = join(base, "bots");
	const repo = gitRepo(join(base, "repo"));
	const other = gitRepo(join(base, "other"));
	const outside = join(base, "plain");
	for (const dir of [root, outside]) mkdirSync(dir, { recursive: true });
	t.after(() => rmSync(base, { recursive: true, force: true }));
	return {
		root,
		repo,
		other,
		outside,
		addGlobal: (name, claimSessionId) => writeBot(join(root, name), name, claimSessionId),
		addProject: (r, name, claimSessionId) => writeBot(join(r, PROJECT_BOTS_DIR, name), name, claimSessionId),
	};
}

// The repo root is the innermost `.git` above cwd (a directory for a clone, a
// FILE for a worktree/submodule), except that a path inside `<repo>/.pi-bot/...`
// belongs to the directory holding that `.pi-bot` segment. A path with neither is
// in no repo, so no project bot can ever be visible there.
test("repoRootFor: innermost .git, worktree .git file, <repo>/.pi-bot names its repo, no repo → undefined", (t) => {
	const f = projectFixture(t);
	const sub = join(f.repo, "src", "deep");
	mkdirSync(sub, { recursive: true });
	assert.equal(repoRootFor(f.repo), f.repo);
	assert.equal(repoRootFor(sub), f.repo);
	assert.equal(repoRootFor(join(f.repo, ".pi-bot")), f.repo);
	assert.equal(repoRootFor(join(f.repo, ".pi-bot", "builder")), f.repo);
	assert.equal(repoRootFor(join(f.repo, ".pi-bot", "builder", "sessions")), f.repo);

	// a nested repo wins over the outer one (innermost `.git`)
	const inner = gitRepo(join(f.repo, "vendor", "inner"));
	assert.equal(repoRootFor(join(inner, "x")), inner);
	assert.equal(repoRootFor(join(f.repo, "src")), f.repo);

	// a worktree/submodule carries `.git` as a FILE
	const worktree = join(f.outside, "worktree");
	mkdirSync(worktree, { recursive: true });
	writeFileSync(join(worktree, ".git"), `gitdir: ${join(f.repo, ".git", "worktrees", "wt")}\n`, "utf8");
	assert.equal(repoRootFor(worktree), worktree);

	// no `.git` above and no `.pi-bot` segment: a plain directory is in no repo
	assert.equal(repoRootFor(f.outside), undefined);
	assert.equal(repoRootFor(join(f.outside, "a", "b")), undefined);
	assert.equal(repoRootFor(""), undefined);
	assert.equal(repoRootFor(undefined), undefined);

	assert.equal(projectBotsRoot(f.repo), join(f.repo, ".pi-bot"));
	assert.deepEqual(projectBotsForCwd(f.repo), { repo: f.repo, root: join(f.repo, ".pi-bot") });
	assert.equal(projectBotsForCwd(f.outside), undefined);
});

// A project bot is visible ONLY from a cwd inside its repo (root, any subdir, or
// its own `.pi-bot/<name>`); a global bot is visible everywhere. Outside the repo
// the project bot does not exist for pi-bot at all.
test("visible bots: a repo's project bots show inside that repo only, global bots everywhere", (t) => {
	const f = projectFixture(t);
	f.addGlobal("admin");
	f.addGlobal("shared");
	f.addProject(f.repo, "builder");
	f.addProject(f.other, "other-bot");
	const sub = join(f.repo, "src");
	mkdirSync(sub, { recursive: true });

	const names = (cwd: string) => listVisibleBots(cwd, f.root).map((e) => `${e.scope}:${e.name}`);
	// project bots first (they shadow), sorted by name, then the global ones
	assert.deepEqual(names(f.repo), ["project:builder", "global:admin", "global:shared"]);
	assert.deepEqual(names(sub), ["project:builder", "global:admin", "global:shared"]);
	assert.deepEqual(names(join(f.repo, ".pi-bot", "builder")), ["project:builder", "global:admin", "global:shared"]);
	// another repo sees only its own project bot; `builder` is gone
	assert.deepEqual(names(f.other), ["project:other-bot", "global:admin", "global:shared"]);
	// outside any repo: no project bot at all
	assert.deepEqual(names(f.outside), ["global:admin", "global:shared"]);

	const builder = findVisibleBot("builder", f.repo, f.root);
	assert.ok(builder?.bot);
	assert.equal(builder.scope, "project");
	assert.equal(builder.repo, f.repo);
	assert.equal(builder.root, join(f.repo, ".pi-bot"));
	assert.equal(builder.dir, join(f.repo, ".pi-bot", "builder"));
	// the same name is unknown outside the repo — and in another repo
	assert.equal(findVisibleBot("builder", f.outside, f.root), undefined);
	assert.equal(findVisibleBot("builder", f.other, f.root), undefined);
	assert.equal(findVisibleBot("other-bot", f.repo, f.root), undefined);
	// a global bot is found from anywhere, with scope "global"
	assert.equal(findVisibleBot("admin", f.outside, f.root)?.scope, "global");
	assert.equal(findVisibleBot("admin", f.repo, f.root)?.scope, "global");
	assert.equal(findVisibleBot("nope", f.repo, f.root), undefined);

	// roots order: the repo's .pi-bot first, the global root second
	assert.deepEqual(botRootsForCwd(f.repo, f.root), [
		{ root: join(f.repo, ".pi-bot"), scope: "project", repo: f.repo },
		{ root: f.root, scope: "global" },
	]);
	assert.deepEqual(botRootsForCwd(f.outside, f.root), [{ root: f.root, scope: "global" }]);
});

// Same name in both scopes: inside the repo the project bot is the one every
// lookup returns, but both stay listed. Their claims live in their own dirs, so
// one can not block or steal the other.
test("same name global + project: project wins inside the repo, both listed, claims never collide", (t) => {
	const f = projectFixture(t);
	const globalDir = f.addGlobal("admin");
	const projectDir = f.addProject(f.repo, "admin");

	const inside = listVisibleBots(f.repo, f.root).filter((e) => e.name === "admin");
	assert.deepEqual(inside.map((e) => e.scope), ["project", "global"]);
	assert.equal(findVisibleBot("admin", f.repo, f.root)?.dir, projectDir);
	assert.equal(findVisibleBot("admin", f.outside, f.root)?.dir, globalDir);

	// the project bot's claim is in its own state.json, the global one's in its own
	assert.equal(acquireClaim("admin", { sessionId: "sess-project" }, join(f.repo, ".pi-bot")).ok, true);
	assert.notEqual(statePath("admin", join(f.repo, ".pi-bot")), statePath("admin", f.root));
	assert.equal(inspectClaim("admin", "sess-project", join(f.repo, ".pi-bot")).kind, "mine");
	assert.equal(inspectClaim("admin", "sess-project", f.root).kind, "free");
	// a live holder of the project bot does NOT block the global one (and vice versa)
	assert.equal(acquireClaim("admin", { sessionId: "sess-global" }, f.root).ok, true);
	assert.equal(releaseClaim("admin", "sess-global", join(f.repo, ".pi-bot")), false);
	assert.equal(readState("admin", join(f.repo, ".pi-bot")).claim?.sessionId, "sess-project");
	assert.equal(readState("admin", f.root).claim?.sessionId, "sess-global");
});

// Auto-adopt (cwd adopt) follows the same rule as a global bot: only a bot's OWN
// directory names it. `<repo>/.pi-bot/<name>[/...]` adopts that bot; the repo root,
// `<repo>/.pi-bot` itself and a repo subdir name none — there an explicit
// `/pi-bot <name>` adopt is what binds the session.
test("botLocationForCwd: only <repo>/.pi-bot/<name> auto-adopts, the repo root does not", (t) => {
	const f = projectFixture(t);
	const botDir = f.addProject(f.repo, "builder");
	const globalDir = f.addGlobal("admin");
	mkdirSync(join(botDir, "sessions"), { recursive: true });
	mkdirSync(join(f.repo, "src"), { recursive: true });

	const loc = botLocationForCwd(botDir, f.root);
	assert.deepEqual(loc, { name: "builder", dir: botDir, root: join(f.repo, ".pi-bot"), scope: "project", repo: f.repo });
	assert.equal(botLocationForCwd(join(botDir, "sessions"), f.root)?.name, "builder");

	// the repo root, <repo>/.pi-bot itself and a repo subdir name no bot
	assert.equal(botLocationForCwd(f.repo, f.root), undefined);
	assert.equal(botLocationForCwd(join(f.repo, ".pi-bot"), f.root), undefined);
	assert.equal(botLocationForCwd(join(f.repo, "src"), f.root), undefined);
	// a project bot of ANOTHER repo is not adoptable from here
	assert.equal(botLocationForCwd(f.repo, f.root), undefined);

	// global bots keep their cwd auto-adopt
	assert.deepEqual(botLocationForCwd(globalDir, f.root), { name: "admin", dir: globalDir, root: f.root, scope: "global" });
	assert.equal(botLocationForCwd(f.outside, f.root), undefined);
	assert.equal(botLocationForCwd("", f.root), undefined);
	assert.equal(botLocationForCwd(undefined, f.root), undefined);
});

// A `pi` started by hand in `<repo>/.pi-bot/<name>` is that bot: the directory
// name becomes its telecom callsign, the same way `~/.pi/bots/<name>` does. A
// repo root is NOT a bot dir — there the callsign only changes through an
// explicit `/pi-bot <name>` adopt.
test("callsignForBotDir / planCallsignNudge: <repo>/.pi-bot/<name> names the bot, a repo root names none", (t) => {
	const f = projectFixture(t);
	const botDir = f.addProject(f.repo, "builder");
	f.addProject(f.repo, "Builder");
	mkdirSync(join(f.repo, "src"), { recursive: true });

	assert.equal(callsignForBotDir(botDir, f.root), "builder");
	assert.equal(callsignForBotDir(join(botDir, "sessions"), f.root), undefined); // nested: not the bot's own dir
	assert.equal(callsignForBotDir(join(f.repo, ".pi-bot", "Builder"), f.root), undefined); // not a callsign as spelled
	assert.equal(callsignForBotDir(f.repo, f.root), undefined);
	assert.equal(callsignForBotDir(join(f.repo, ".pi-bot"), f.root), undefined);
	assert.equal(callsignForBotDir(join(f.repo, "src"), f.root), undefined);
	assert.equal(callsignForBotDir(f.outside, f.root), undefined);

	assert.deepEqual(planCallsignNudge({ cwd: botDir, root: f.root }), { action: "set", callsign: "builder" });
	// PI_TELECOM_CALLSIGN still wins over the bot dir
	assert.deepEqual(planCallsignNudge({ cwd: botDir, root: f.root, env: "zulu" }), { action: "skip", why: "env" });
	assert.deepEqual(planCallsignNudge({ cwd: botDir, root: f.root, child: true }), { action: "skip", why: "child" });
	// the repo root names no bot: no callsign is taken without an explicit adopt
	assert.deepEqual(planCallsignNudge({ cwd: f.repo, root: f.root }), { action: "skip", why: "no-bot-dir" });
});

// The statusline identity (resolveBotName / resolveBotIdentity) resolves a
// project bot through the same env > claim > cwd > session-name signals, using
// the repo's .pi-bot root for a cwd inside that repo — and never outside it.
test("resolveBotIdentity: project bots resolve by cwd, claim, env and session name (and stay invisible outside)", (t) => {
	const f = projectFixture(t);
	const botDir = f.addProject(f.repo, "builder", "sess-proj");
	f.addGlobal("admin", "sess-global");

	const viaCwd = resolveBotIdentity({ env: {}, sessionId: "nobody", cwd: botDir, sessionName: "x", root: f.root });
	assert.deepEqual(viaCwd, {
		name: "builder",
		dir: botDir,
		root: join(f.repo, ".pi-bot"),
		scope: "project",
		repo: f.repo,
	});
	// claim in the project's own state.json, cwd = repo root (adopted by /pi-bot <name>)
	assert.equal(resolveBotName({ env: {}, sessionId: "sess-proj", cwd: f.repo, sessionName: "x", root: f.root }), "builder");
	// the tmux launcher's callsign, cwd = the project bot dir
	assert.equal(resolveBotName({ env: { PI_TELECOM_CALLSIGN: "builder" }, sessionId: "nobody", cwd: botDir, sessionName: "x", root: f.root }), "builder");
	// the launcher's session name `pi-bot:<repo>-<name>`, cwd = repo root
	assert.equal(resolveBotName({ env: {}, sessionId: "nobody", cwd: f.repo, sessionName: "pi-bot:repo-builder", root: f.root }), "builder");
	// ...but NOT when the session is outside the repo: the bot does not exist there
	assert.equal(resolveBotName({ env: {}, sessionId: "sess-proj", cwd: f.outside, sessionName: "pi-bot:repo-builder", root: f.root }), undefined);
	assert.equal(resolveBotName({ env: { PI_TELECOM_CALLSIGN: "builder" }, sessionId: "nobody", cwd: f.outside, sessionName: "x", root: f.root }), undefined);

	// a plain session in the repo belongs to no bot (the repo root names none)
	assert.equal(resolveBotName({ env: {}, sessionId: "nobody", cwd: f.repo, sessionName: "fix bug", root: f.root }), undefined);
	// the global bot keeps working, from inside and outside the repo
	assert.equal(resolveBotName({ env: {}, sessionId: "sess-global", cwd: f.repo, sessionName: "x", root: f.root }), "admin");
	assert.equal(resolveBotName({ env: {}, sessionId: "sess-global", cwd: f.outside, sessionName: "x", root: f.root }), "admin");
});

// Two same-named bots (another repo's, or the global one) must never fight over
// one tmux window / pi session name: a project bot's window is `<repo>-<name>`,
// while its telecom callsign stays the bare `<name>`.
test("tmuxLabel / repoSlug: project bot windows are <repo>-<name>, global ones keep <name>", () => {
	assert.equal(tmuxLabel("admin"), "admin");
	assert.equal(tmuxLabel("admin", "/x/yauth"), "yauth-admin");
	assert.equal(tmuxLabel("admin", "/x/my.repo"), "my-repo-admin");
	assert.equal(tmuxLabel("admin", "/x/My Repo!"), "My-Repo-admin");
	assert.equal(repoSlug("/"), "repo");
	assert.equal(repoSlug("/x/.hidden"), "hidden");
	assert.equal(repoSlug("/x/9lives"), "9lives");
	// labels stay NAME_RE-safe (they are tmux window names and bot-dir-like names)
	for (const label of [tmuxLabel("admin"), tmuxLabel("admin", "/x/yauth"), tmuxLabel("admin", "/x/my.repo")]) {
		assert.ok(NAME_RE.test(label), `label ${label} must be NAME_RE-safe`);
		assert.equal(label.includes(":"), false, "no tmux target syntax in a window name");
	}
	// same bot name, three different owners → three different windows / targets
	const globalTarget = tmuxTarget(tmuxLabel("admin"));
	const repoATarget = tmuxTarget(tmuxLabel("admin", "/x/yauth"));
	const repoBTarget = tmuxTarget(tmuxLabel("admin", "/x/yops"));
	assert.equal(new Set([globalTarget, repoATarget, repoBTarget]).size, 3);
});

test("launchArgs: a project bot keeps its bare callsign while the window/--name carry the repo prefix", () => {
	const piBin = "/bin/pi";
	const projectDir = "/repos/yauth/.pi-bot/admin";
	// launchArgs(label, dir, piBin, sessionUp, callsign)
	const args = launchArgs("yauth-admin", projectDir, piBin, true, "admin");
	assert.deepEqual(args, [
		"new-window", "-t", "pi-bot:", "-n", "yauth-admin", "-c", projectDir,
		"-e", "PI_TELECOM_CALLSIGN=admin", piBin, "--name", "pi-bot:yauth-admin",
	]);
	// the global bot of the same name gets its own window and its own session name
	const global = launchArgs("admin", "/home/sang/.pi/bots/admin", piBin, true);
	assert.ok(global.includes("admin") && global.includes("pi-bot:admin"));
	assert.notEqual(args[args.indexOf("-n") + 1], global[global.indexOf("-n") + 1]);
	assert.notEqual(args[args.indexOf("--name") + 1], global[global.indexOf("--name") + 1]);

	// a project bot whose name can NOT be a callsign launches without `-e` (never a wrong callsign)
	const long = "a".repeat(33);
	const noCallsign = launchArgs(`yauth-${long}`, projectDir, piBin, false, telecomCallsign(long));
	assert.equal(noCallsign.includes("-e"), false);
	assert.equal(noCallsign[noCallsign.indexOf("-n") + 1], `yauth-${long}`);
});

test("launchBot: a project bot's window is its label and refuses a missing bot dir", (t) => {
	const f = projectFixture(t);
	const botDir = f.addProject(f.repo, "builder");
	const label = tmuxLabel("builder", f.repo);
	assert.equal(label, "repo-builder");
	// the bot dir exists but there is no tmux session in the test: launchBot only
	// gets as far as the dir/name validation (hasWindow is false without tmux)
	const missing = launchBot(label, join(f.repo, ".pi-bot", "nope"));
	assert.equal(missing.ok, false);
	assert.equal(missing.created, false);
	assert.match(missing.error ?? "", /bot dir does not exist/);
	assert.equal(missing.tmuxSession, `pi-bot:${label}`);
	assert.equal(hasWindow(label), false);
	assert.ok(existsSync(join(botDir, "BOT.md")));
});

// Creating bots: inside a repo the default is a PROJECT bot in .pi-bot/<name>,
// outside it a global one; `scope: "global"` still works inside a repo. Only
// BOT.md is written (no MEMORY.md/state.json litter), and an existing bot is
// never overwritten.
test("create: project bot inside a repo (default), global outside, explicit scope, existing/invalid errors", (t) => {
	const f = projectFixture(t);
	assert.equal(defaultCreateScope(f.repo), "project");
	assert.equal(defaultCreateScope(f.outside), "global");

	// default inside a repo → <repo>/.pi-bot/<name>
	const project = createBot({ name: "builder", cwd: f.repo, globalRoot: f.root, description: "builds the repo", instructions: "Build and test the repo." });
	assert.equal(project.ok, true);
	assert.equal(project.scope, "project");
	assert.equal(project.dir, join(f.repo, ".pi-bot", "builder"));
	assert.equal(project.file, join(f.repo, ".pi-bot", "builder", "BOT.md"));
	assert.equal(project.repo, f.repo);
	assert.deepEqual(readdirSync(project.dir!), ["BOT.md"], "a fresh bot dir holds BOT.md only");
	// the template is a normal BOT.md: frontmatter + body, loaded back by loadBot
	const raw = readFileSync(project.file!, "utf8");
	const loaded = loadBot("builder", join(f.repo, ".pi-bot"), "project", f.repo);
	assert.ok(loaded?.bot);
	assert.equal(loaded.bot.description, "builds the repo");
	assert.match(loaded.bot.body, /Build and test the repo\./);
	assert.match(loaded.bot.body, /Project-scoped pi-bot/);
	assert.match(loaded.bot.body, /\.pi-bot\/builder\//);
	assert.match(raw, /^---\nname: builder\n/);

	// already exists → refused, BOT.md untouched
	writeFileSync(project.file!, "---\nname: builder\n---\nkeep me\n", "utf8");
	const again = createBot({ name: "builder", cwd: f.repo, globalRoot: f.root });
	assert.equal(again.ok, false);
	assert.match(again.error ?? "", /already exists/);
	assert.equal(readFileSync(project.file!, "utf8"), "---\nname: builder\n---\nkeep me\n");

	// explicit global inside a repo → ~/.pi/bots/<name>; a note flags the same name in both scopes
	const inBoth = createBot({ name: "builder", cwd: f.repo, scope: "global", globalRoot: f.root });
	assert.equal(inBoth.ok, true);
	assert.equal(inBoth.scope, "global");
	assert.equal(inBoth.dir, join(f.root, "builder"));
	assert.match(inBoth.note ?? "", /project bot "builder" also exists/);

	// outside a repo the default is global; project would have no repo to live in
	const outside = createBot({ name: "gadmin", cwd: f.outside, globalRoot: f.root });
	assert.equal(outside.ok, true);
	assert.equal(outside.scope, "global");
	assert.equal(outside.dir, join(f.root, "gadmin"));
	assert.deepEqual(readdirSync(outside.dir!), ["BOT.md"]);
	const noRepo = createBot({ name: "nope", cwd: f.outside, scope: "project", globalRoot: f.root });
	assert.equal(noRepo.ok, false);
	assert.match(noRepo.error ?? "", /not inside a git repo/);

	// invalid names never reach the filesystem
	for (const bad of ["", "bad name", "../escape", "-lead", "a/b"]) {
		const r = createBot({ name: bad, cwd: f.repo, globalRoot: f.root });
		assert.equal(r.ok, false, `name ${JSON.stringify(bad)} must be refused`);
		assert.match(r.error ?? "", /invalid bot name/);
	}
	// the created project bot is visible from the repo and invisible outside it
	assert.equal(findVisibleBot("builder", f.repo, f.root)?.dir, join(f.repo, ".pi-bot", "builder"));
	assert.equal(findVisibleBot("gadmin", f.repo, f.root)?.scope, "global");
	assert.equal(findVisibleBot("gadmin", f.outside, f.root)?.dir, join(f.root, "gadmin"));
});

test("botTemplate: global bots get no project wording; project bots name their repo", () => {
	const global = botTemplate({ name: "admin", scope: "global" });
	assert.match(global, /^---\nname: admin\n---\n/);
	assert.ok(!/project/i.test(global), global);
	const project = botTemplate({ name: "admin", scope: "project", repo: "/repos/yauth" });
	assert.match(project, /\.pi-bot\/admin\//);
	assert.match(project, /\/repos\/yauth/);
	assert.match(project, /\/pi-bot admin/);
});

// Listing output carries the visibility scope and the bot dir, and reads the
// claim from the bot's OWN root.
test("botLines: a project bot shows its repo scope and dir, and its claim comes from its own root", (t) => {
	const f = projectFixture(t);
	const dir = f.addProject(f.repo, "builder");
	const projectRoot = join(f.repo, ".pi-bot");
	const meta = loadBot("builder", projectRoot, "project", f.repo)!.bot!;
	const lines = botLines(meta, "sess-1", projectRoot, { scope: "project", repo: f.repo });
	assert.deepEqual(lines, [
		"• builder (builder bot)",
		`  bot-scope: project (${f.repo})`,
		`  dir: ${dir}`,
		"  claim: free",
	]);
	// a claim held in the project's state.json is what the listing reports
	acquireClaim("builder", { sessionId: "sess-1" }, projectRoot);
	const held = botLines(meta, "sess-1", projectRoot, { scope: "project", repo: f.repo });
	assert.match(held[held.length - 1], /^  claim: held by THIS session/);
	// the same name in the global root is a different bot (and has no claim here)
	assert.equal(readState("builder", f.root).claim, null);
});

// Same rule for the /pi-bot completion menu: only the bots visible from this cwd,
// project bots tagged [project], plus the create subcommand.
test("completions: project bots appear only in their repo, tagged [project]; create is offered", (t) => {
	const f = projectFixture(t);
	f.addGlobal("admin");
	f.addProject(f.repo, "builder");
	const inside = botArgumentCompletions("", listVisibleBots(f.repo, f.root))!;
	assert.deepEqual(inside.map((i) => i.value), ["builder", "admin", "status", "launch", "off", "create"]);
	assert.equal(inside.find((i) => i.value === "builder")?.label, "builder (builder bot) [project]");
	assert.equal(inside.find((i) => i.value === "admin")?.label, "admin (admin bot)");
	const outsideItems = botArgumentCompletions("", listVisibleBots(f.outside, f.root))!;
	assert.deepEqual(outsideItems.map((i) => i.value), ["admin", "status", "launch", "off", "create"]);
	assert.equal(outsideItems.some((i) => i.label.includes("builder")), false);
	assert.equal(botArgumentCompletions("bui", listVisibleBots(f.outside, f.root)), null);
});

// The statusline segment (󰚩 <name>) names a project bot the same way as a global
// one: the bare bot name, resolved through the repo's .pi-bot root.
test("status: a session in <repo>/.pi-bot/<name> (or holding its claim) publishes that bot", (t) => {
	const f = projectFixture(t);
	const botDir = f.addProject(f.repo, "builder", "sess-proj");
	const rec = recordingSink();
	const probe = (extra: Partial<Parameters<typeof resolveBotName>[0]>) =>
		publishBotStatus(rec.sink, { env: {}, sessionId: "nobody", cwd: f.repo, sessionName: "sess", root: f.root, ...extra });

	assert.equal(probe({}), undefined); // repo root, no claim, no env → no bot
	assert.equal(probe({ cwd: botDir }), "builder");
	assert.equal(probe({ sessionId: "sess-proj" }), "builder");
	assert.equal(probe({ env: { PI_TELECOM_CALLSIGN: "builder" }, cwd: botDir }), "builder");
	assert.equal(probe({ cwd: f.outside, sessionId: "sess-proj" }), undefined); // invisible outside the repo
	assert.deepEqual(
		rec.statuses.map(([, text]) => text),
		[undefined, "builder", "builder", "builder", undefined],
	);
});
