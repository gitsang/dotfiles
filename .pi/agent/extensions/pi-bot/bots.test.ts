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
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import test from "node:test";
import {
	BOTS_ROOT,
	botForCwd,
	botMatches,
	botNameFromClaim,
	botNameFromCwd,
	botNameFromEnv,
	botNameFromSessionName,
	callsignForBotDir,
	defaultBotsRoot,
	findBot,
	findBotsByKeyword,
	listBots,
	loadBot,
	parseFrontmatter,
	planCallsignNudge,
	resolveBotName,
	telecomCallsign,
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
test("botLines: one name line + one indented line per field", (t) => {
	const root = makeRoot(t, {
		admin: "---\ndescription: 总控/派活\nscope: 全局管理\nrepos: /home/sang/workspaces\n---\nbody",
	});
	const meta = loadBot("admin", root)!.bot!;
	assert.deepEqual(botLines(meta, "session-x", root), [
		"• admin (总控/派活)",
		"  scope: 全局管理",
		"  repos: /home/sang/workspaces",
		"  claim: free",
	]);
});

test("botLines: missing description/scope/repos are omitted cleanly", (t) => {
	const root = makeRoot(t, { bare: "plain instructions" });
	const meta = loadBot("bare", root)!.bot!;
	assert.deepEqual(botLines(meta, "session-x", root), ["• bare", "  claim: free"]);
});

test("botLines: held claim gets its own indented line", (t) => {
	const root = makeRoot(t, { admin: "---\ndescription: 总控/派活\n---\nbody" });
	acquireClaim("admin", { sessionId: "s1" }, root);
	const meta = loadBot("admin", root)!.bot!;
	const lines = botLines(meta, "s1", root);
	assert.equal(lines[0], "• admin (总控/派活)");
	assert.match(lines[1], /^  claim: held by THIS session \(pid \d+, since \d{4}-/);
});

/* ─── /pi-bot argument completions ─────────────────────────────────────────────────── */

// Pi renders `label` as the menu's primary text and inserts `value` on accept,
// so value must be the completed argument and label must lead with the bot name.
test("botArgumentCompletions: bots first (`name (description)` labels), then status/off with Chinese labels", (t) => {
	const root = makeRoot(t, {
		admin: "---\ndescription: 总控/派活\n---\nbody",
		nodesc: "plain instructions",
	});
	const all = botArgumentCompletions("", listBots(root));
	assert.ok(all);
	assert.deepEqual(all.map((i) => i.value), ["admin", "nodesc", "status", "off"]);
	assert.deepEqual(all.map((i) => i.label), [
		"admin (总控/派活)",
		"nodesc", // no description → bare name
		"status — 查看当前 bot 的 claim 状态",
		"off — 解除当前 session 的 bot 身份",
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
