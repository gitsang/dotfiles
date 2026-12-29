/**
 * pi-bot/bots.test.ts — unit tests for frontmatter parsing, claim logic,
 * bot listing/finding and the tmux helpers.
 *
 * Run with: node --experimental-vm-modules --test bots.test.ts
 * (node ≥ 23.6 strips TS types natively; --experimental-vm-modules keeps the
 * ESM test loader happy)
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	BOTS_ROOT,
	botForCwd,
	botMatches,
	findBot,
	findBotsByKeyword,
	listBots,
	loadBot,
	parseFrontmatter,
	telecomCallsign,
	type BotEntry,
} from "./bots.ts";
import { botArgumentCompletions } from "./completions.ts";
import { botLines } from "./listing.ts";
import { acquireClaim, inspectClaim, pidAlive, readState, releaseClaim, statePath, writeState } from "./claim.ts";
import { TMUX_SESSION, hasWindow, launchArgs, launchBot, stopBot, tmuxTarget } from "./tmux.ts";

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

// The window command runs `PI_TELECOM_CALLSIGN=<bot> pi --name pi-bot:<bot>`:
// the pi session name carries the `pi-bot:` prefix (as before) and telecom gets
// the bare bot name as a fixed callsign.
// tmux joins the argv with spaces for the window's shell, so the env assignment
// rides as a prefix element — safe because the callsign is pattern-checked.
test("launchArgs: env-assignment prefix + pi-bot:<bot> --name, per session state; invalid callsigns skip the env", () => {
	const dir = "/bots/admin";
	const envOf = (args: string[]) => args.filter((a) => a.startsWith("PI_TELECOM_CALLSIGN="));

	const fresh = launchArgs("admin", dir, "/bin/pi", false);
	assert.deepEqual(fresh, ["new-session", "-d", "-s", "pi-bot", "-n", "admin", "-c", dir, "PI_TELECOM_CALLSIGN=admin", "/bin/pi", "--name", "pi-bot:admin"]);
	const withSession = launchArgs("admin", dir, "/bin/pi", true);
	assert.deepEqual(withSession, ["new-window", "-t", "pi-bot", "-n", "admin", "-c", dir, "PI_TELECOM_CALLSIGN=admin", "/bin/pi", "--name", "pi-bot:admin"]);
	// env value stays within telecom-safe characters (no shell metacharacters)
	assert.match(envOf(fresh)[0], /^PI_TELECOM_CALLSIGN=[a-z0-9][a-z0-9_-]{0,31}$/);
	assert.match(envOf(withSession)[0], /^PI_TELECOM_CALLSIGN=[a-z0-9][a-z0-9_-]{0,31}$/);

	// a name that can not be a callsign (33 chars) still launches, without the env
	const long = "a".repeat(33);
	const noCallsign = launchArgs(long, "/bots/x", "/bin/pi", false);
	assert.deepEqual(noCallsign.slice(0, 8), ["new-session", "-d", "-s", "pi-bot", "-n", long, "-c", "/bots/x"]);
	assert.deepEqual(noCallsign.slice(8), ["/bin/pi", "--name", `pi-bot:${long}`]);
	assert.deepEqual(envOf(noCallsign), []);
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
