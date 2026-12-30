import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findForeignLiveSession } from "../src/session-presence.ts";
import { makeTempDir, removeDir } from "./helpers.ts";

const SESSION = "01a2c560-00cd-7229-a381-1257bbb98c9d";
const FOREIGN_PID = 4242;
const OTHER_PID = 5150;

/** in-memory stand-in for the two record directories */
function fakeFs(files: Record<string, string>): {
	readDir: (dir: string) => string[];
	readFile: (path: string) => string | null;
} {
	return {
		readDir: (dir) => Object.keys(files).filter((path) => path.startsWith(`${dir}/`) && !path.slice(dir.length + 1).includes("/")).map((path) => path.slice(dir.length + 1)),
		readFile: (path) => files[path] ?? null,
	};
}

const STATUS_DIR = "/run/pi-status";
const TELECOM_DIR = "/run/pi-telecom/presence";

function statusRecord(pid: number, sessionId: string): string {
	return JSON.stringify({ version: 1, pid, sessionId, state: "idle", updatedAt: 1_750_000_000_000, cwd: "/work/proj" });
}

function presenceRecord(id: string, pid: number): string {
	return JSON.stringify({ v: 1, id, callsign: "pi-foreign", pid, ticks: 123, cwd: "/work/proj", role: "main", startedAt: 1, heartbeatAt: 2 });
}

test("session presence: pi-status store record with a live pid counts", () => {
	const fs = fakeFs({ [`${STATUS_DIR}/${FOREIGN_PID}.json`]: statusRecord(FOREIGN_PID, SESSION) });
	const hit = findForeignLiveSession(SESSION, {
		statusDir: STATUS_DIR,
		telecomDir: TELECOM_DIR,
		selfPid: OTHER_PID,
		pidAlive: (pid) => pid === FOREIGN_PID,
		...fs,
	});
	assert.deepEqual(hit, { pid: FOREIGN_PID, source: "status" });
});

test("session presence: pi-telecom presence record is the fallback signal", () => {
	const fs = fakeFs({ [`${TELECOM_DIR}/${SESSION}.json`]: presenceRecord(SESSION, FOREIGN_PID) });
	const hit = findForeignLiveSession(SESSION, {
		statusDir: STATUS_DIR,
		telecomDir: TELECOM_DIR,
		selfPid: OTHER_PID,
		pidAlive: (pid) => pid === FOREIGN_PID,
		...fs,
	});
	assert.deepEqual(hit, { pid: FOREIGN_PID, source: "telecom" });
});

test("session presence: the status store wins when both signals match", () => {
	const fs = fakeFs({
		[`${STATUS_DIR}/${FOREIGN_PID}.json`]: statusRecord(FOREIGN_PID, SESSION),
		[`${TELECOM_DIR}/${SESSION}.json`]: presenceRecord(SESSION, OTHER_PID),
	});
	const hit = findForeignLiveSession(SESSION, {
		statusDir: STATUS_DIR,
		telecomDir: TELECOM_DIR,
		selfPid: 1,
		pidAlive: (pid) => pid === FOREIGN_PID || pid === OTHER_PID,
		...fs,
	});
	assert.deepEqual(hit, { pid: FOREIGN_PID, source: "status" });
});

test("session presence: dead pids never count", () => {
	const fs = fakeFs({
		[`${STATUS_DIR}/${FOREIGN_PID}.json`]: statusRecord(FOREIGN_PID, SESSION),
		[`${TELECOM_DIR}/${SESSION}.json`]: presenceRecord(SESSION, OTHER_PID),
	});
	const hit = findForeignLiveSession(SESSION, {
		statusDir: STATUS_DIR,
		telecomDir: TELECOM_DIR,
		selfPid: 1,
		pidAlive: () => false,
		...fs,
	});
	assert.equal(hit, null);
});

test("session presence: our own pid and explicitly excluded pids are excluded", () => {
	const fs = fakeFs({
		[`${STATUS_DIR}/${FOREIGN_PID}.json`]: statusRecord(FOREIGN_PID, SESSION),
		[`${TELECOM_DIR}/${SESSION}.json`]: presenceRecord(SESSION, FOREIGN_PID),
	});
	const base = {
		statusDir: STATUS_DIR,
		telecomDir: TELECOM_DIR,
		pidAlive: () => true,
		...fs,
	};
	// own pid
	assert.equal(findForeignLiveSession(SESSION, { ...base, selfPid: FOREIGN_PID }), null);
	// a pi process the daemon started itself reading the same session file
	assert.equal(findForeignLiveSession(SESSION, { ...base, selfPid: 1, excludePids: [FOREIGN_PID] }), null);
	// ...but another pid is still foreign
	assert.deepEqual(findForeignLiveSession(SESSION, { ...base, selfPid: 1, excludePids: [OTHER_PID], }), {
		pid: FOREIGN_PID,
		source: "status",
	});
});

test("session presence: missing directories and corrupt records read as not live", () => {
	const empty = findForeignLiveSession(SESSION, {
		statusDir: STATUS_DIR,
		telecomDir: TELECOM_DIR,
		selfPid: 1,
		pidAlive: () => true,
		readDir: () => [],
		readFile: () => null,
	});
	assert.equal(empty, null);

	const corrupt = fakeFs({
		[`${STATUS_DIR}/${FOREIGN_PID}.json`]: "{not json",
		[`${STATUS_DIR}/readme.txt`]: statusRecord(FOREIGN_PID, SESSION),
		[`${TELECOM_DIR}/${SESSION}.json`]: "",
	});
	const hit = findForeignLiveSession(SESSION, {
		statusDir: STATUS_DIR,
		telecomDir: TELECOM_DIR,
		selfPid: 1,
		pidAlive: () => true,
		...corrupt,
	});
	assert.equal(hit, null);
});

test("session presence: records for another session / pid mismatch are ignored", () => {
	const fs = fakeFs({
		// record written under another pid's file name
		[`${STATUS_DIR}/${FOREIGN_PID}.json`]: statusRecord(OTHER_PID, SESSION),
		// another session
		[`${STATUS_DIR}/${OTHER_PID}.json`]: statusRecord(OTHER_PID, "some-other-session"),
		// presence file whose id field disagrees with its name
		[`${TELECOM_DIR}/${SESSION}.json`]: presenceRecord("some-other-session", OTHER_PID),
	});
	const hit = findForeignLiveSession(SESSION, {
		statusDir: STATUS_DIR,
		telecomDir: TELECOM_DIR,
		selfPid: 1,
		pidAlive: () => true,
		...fs,
	});
	assert.equal(hit, null);
});

test("session presence: path-like ids never read a telecom presence file", () => {
	const readPaths: string[] = [];
	const base = {
		statusDir: STATUS_DIR,
		telecomDir: TELECOM_DIR,
		selfPid: 1,
		pidAlive: () => true,
		readDir: () => [],
	};
	// records exist at every path a crafted id would resolve to
	const files = fakeFs({
		[`${TELECOM_DIR}/../secret.json`]: presenceRecord("../secret", FOREIGN_PID),
		[`${TELECOM_DIR}/sub/${SESSION}.json`]: presenceRecord(`sub/${SESSION}`, FOREIGN_PID),
		[`${TELECOM_DIR}/../${FOREIGN_PID}.left.json`]: presenceRecord("..", FOREIGN_PID),
		[`${TELECOM_DIR}/.hidden.json`]: presenceRecord(".hidden", FOREIGN_PID),
	});
	const readFile = (path: string): string | null => {
		readPaths.push(path);
		return files.readFile(path);
	};
	for (const id of ["../secret", `sub/${SESSION}`, "..", ".hidden", "a\\b"]) {
		assert.equal(findForeignLiveSession(id, { ...base, ...files, readFile }), null, `id=${id}`);
	}
	assert.deepEqual(readPaths, [], "no presence file is ever read for a path-like id");
});

test("session presence: reads the real directories when no dirs are injected", () => {
	const root = makeTempDir("pi-web-presence-");
	try {
		const statusDir = join(root, "pi-status");
		const telecomDir = join(root, "pi-telecom");
		mkdirSync(statusDir, { recursive: true });
		mkdirSync(telecomDir, { recursive: true });
		const env = { XDG_RUNTIME_DIR: root };

		// empty dirs → nothing live
		assert.equal(
			findForeignLiveSession(SESSION, { env, selfPid: 1, pidAlive: () => true }),
			null,
		);

		writeFileSync(join(statusDir, `${FOREIGN_PID}.json`), statusRecord(FOREIGN_PID, SESSION));
		assert.deepEqual(findForeignLiveSession(SESSION, { env, selfPid: 1, pidAlive: (pid) => pid === FOREIGN_PID }), {
			pid: FOREIGN_PID,
			source: "status",
		});
		// a dead pid is not evidence even though the file is there
		assert.equal(findForeignLiveSession(SESSION, { env, selfPid: 1, pidAlive: () => false }), null);

		// pi-telecom presence under <XDG_RUNTIME_DIR>/pi-telecom/presence
		const presenceDir = join(telecomDir, "presence");
		mkdirSync(presenceDir, { recursive: true });
		writeFileSync(join(presenceDir, `${SESSION}.json`), presenceRecord(SESSION, OTHER_PID));
		assert.deepEqual(findForeignLiveSession(SESSION, { env, selfPid: 1, pidAlive: (pid) => pid === OTHER_PID }), {
			pid: OTHER_PID,
			source: "telecom",
		});
	} finally {
		removeDir(root);
	}
});
