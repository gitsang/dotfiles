import { test } from "node:test";
import assert from "node:assert/strict";

import {
  ApiError,
  closeSession,
  describeError,
  getEntryFull,
  getSessionCommands,
  importSession,
  listImportable,
  openSessionStream,
  promptDisposition,
  resumeInto,
  sendCommand,
  startCli,
} from "./api.ts";

/** Minimal EventSource stand-in: records URLs and lets the test dispatch frames. */
class FakeEventSource {
  static opened: string[] = [];
  readonly url: string;
  closed = false;
  private readonly listeners = new Map<string, Array<(event: unknown) => void>>();
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.opened.push(url);
  }

  addEventListener(name: string, handler: (event: unknown) => void): void {
    const list = this.listeners.get(name) ?? [];
    list.push(handler);
    this.listeners.set(name, list);
  }

  emit(name: string, data: unknown): void {
    for (const handler of this.listeners.get(name) ?? []) handler({ data: JSON.stringify(data) });
  }

  close(): void {
    this.closed = true;
  }
}

test("openSessionStream: `since` (and `tail`) are sent as query params and frames reach the handlers", () => {
  const previous = (globalThis as { EventSource?: unknown }).EventSource;
  FakeEventSource.opened = [];
  (globalThis as { EventSource?: unknown }).EventSource = FakeEventSource;
  try {
    const seen: { snapshots: string[]; events: number[]; resumes: unknown[]; sessions: string[]; closed: boolean } = {
      snapshots: [],
      events: [],
      resumes: [],
      sessions: [],
      closed: false,
    };
    const handlers = {
      onSnapshot: (snapshot: { id: string }) => seen.snapshots.push(snapshot.id),
      onEvent: (envelope: { seq: number }) => seen.events.push(envelope.seq),
      onSession: (summary: { id: string }) => seen.sessions.push(summary.id),
      onResume: (resume: unknown) => seen.resumes.push(resume),
    };

    // reconnect for a cached session: the current seq goes into `?since=`
    const source = openSessionStream("sess/1", handlers, { since: 12 }) as unknown as FakeEventSource;
    assert.equal(FakeEventSource.opened[0], "/api/sessions/sess%2F1/stream?since=12");

    source.emit("session", { id: "sess/1", state: "idle" });
    source.emit("resume", { sessionId: "sess/1", seq: 14, from: 12, count: 2 });
    source.emit("event", { seq: 13, event: { type: "message_delta", delta: "a" } });
    source.emit("event", { seq: 14, event: { type: "message_end", message: {} } });
    assert.deepEqual(seen.sessions, ["sess/1"]);
    assert.deepEqual(seen.resumes, [{ sessionId: "sess/1", seq: 14, from: 12, count: 2 }]);
    assert.deepEqual(seen.events, [13, 14]);

    // a fresh session (no cache) sends no `since`; `tail` is only sent when given
    openSessionStream("sess-2", handlers);
    assert.equal(FakeEventSource.opened[1], "/api/sessions/sess-2/stream");
    openSessionStream("sess-2", handlers, { since: null, tail: 80 });
    assert.equal(FakeEventSource.opened[2], "/api/sessions/sess-2/stream?tail=80");
    // invalid values are dropped instead of being sent as garbage
    openSessionStream("sess-2", handlers, { since: Number.NaN, tail: -5 });
    assert.equal(FakeEventSource.opened[3], "/api/sessions/sess-2/stream");

    // snapshot frames still work (fallback path when the daemon cannot resume)
    source.emit("snapshot", { id: "sess/1", seq: 1, entries: [] });
    assert.deepEqual(seen.snapshots, ["sess/1"]);
    source.close();
    assert.equal(source.closed, true);
  } finally {
    (globalThis as { EventSource?: unknown }).EventSource = previous;
  }
});

test("getEntryFull: GET /api/sessions/:id/entries/:entryRef/full wiring and error mapping", async () => {
  const previous = (globalThis as { fetch?: unknown }).fetch;
  const calls: string[] = [];
  let nextStatus = 200;
  let nextBody: unknown = {
    sessionId: "sess/1",
    entryRef: "ref-1",
    entry: { type: "message", id: "e1", message: { role: "toolResult", content: "FULL" } },
    entryBytes: 1234,
  };
  (globalThis as { fetch?: unknown }).fetch = async (url: string) => {
    calls.push(String(url));
    return new Response(JSON.stringify(nextBody), { status: nextStatus });
  };
  try {
    const full = await getEntryFull("sess/1", "ref-1");
    assert.equal(calls[0], "/api/sessions/sess%2F1/entries/ref-1/full");
    assert.equal(full.sessionId, "sess/1");
    assert.equal(full.entryRef, "ref-1");
    assert.equal(full.entryBytes, 1234);
    assert.equal((full.entry as { id: string }).id, "e1");

    // 404 entry_not_found surfaces as an ApiError with the server's code
    nextStatus = 404;
    nextBody = { ok: false, error: "entry_not_found" };
    await assert.rejects(
      () => getEntryFull("sess/1", "gone"),
      (error: unknown) => error instanceof ApiError && error.status === 404 && error.code === "entry_not_found",
    );
  } finally {
    (globalThis as { fetch?: unknown }).fetch = previous;
  }
});

test("promptDisposition: `pending` (slow preflight / slow resume) is distinguished from an unconfirmed dispatch", () => {
  // R2: the daemon answers `pending` when its wait for pi's ack timed out; the
  // message is queued and will be delivered, so the UI must not report a failure.
  assert.equal(promptDisposition({ ok: true, data: { disposition: "pending" } }), "pending");
  assert.equal(promptDisposition({ ok: true, data: { disposition: "dispatched_unconfirmed" } }), "dispatched_unconfirmed");
  // no disposition (older daemon / plain ok) and malformed payloads → null
  assert.equal(promptDisposition({ ok: true }), null);
  assert.equal(promptDisposition({ ok: true, data: {} }), null);
  assert.equal(promptDisposition({ ok: true, data: { disposition: 5 } }), null);
  assert.equal(promptDisposition({ ok: true, data: null }), null);
  assert.equal(promptDisposition(null), null);
  assert.equal(promptDisposition(undefined), null);
});

function summary(id: string) {
  return {
    id,
    sessionFile: `/tmp/${id}.jsonl`,
    cwd: "/repo",
    title: id,
    project: "repo",
    createdAt: "2024-12-03T14:00:00.000Z",
    updatedAt: "2024-12-03T14:01:00.000Z",
    messageCount: 2,
    source: "live",
    live: true,
    state: "idle",
    owner: "cli",
    model: null,
    thinkingLevel: null,
    contextUsage: null,
  };
}

test("closeSession: POST /api/sessions/:id/close asks the live terminal pi to quit", async () => {
  const previous = (globalThis as { fetch?: unknown }).fetch;
  const calls: Array<{ url: string; method: string }> = [];
  (globalThis as { fetch?: unknown }).fetch = async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: String(init?.method ?? "GET") });
    return new Response(JSON.stringify({ ok: true, closed: "live" }), { status: 200 });
  };
  try {
    assert.deepEqual(await closeSession("sess/1"), { closed: "live" });
    assert.deepEqual(calls, [{ url: "/api/sessions/sess%2F1/close", method: "POST" }]);
  } finally {
    (globalThis as { fetch?: unknown }).fetch = previous;
  }
});

test("startCli: POST /api/cli { cwd } returns the live session and surfaces launch errors", async () => {
  const previous = (globalThis as { fetch?: unknown }).fetch;
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  let nextStatus = 200;
  let nextBody: unknown = { ok: true, session: summary("sess-new") };
  (globalThis as { fetch?: unknown }).fetch = async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: String(init?.method ?? "GET"), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(nextBody), { status: nextStatus });
  };
  try {
    const session = await startCli("/repo");
    assert.equal(session.id, "sess-new");
    assert.equal(session.source, "live");
    assert.deepEqual(calls[0], { url: "/api/cli", method: "POST", body: { cwd: "/repo" } });

    nextStatus = 503;
    nextBody = { ok: false, error: "tmux_unavailable", message: "spawnSync tmux ENOENT" };
    await assert.rejects(
      () => startCli("/repo"),
      (error: unknown) => error instanceof ApiError && error.status === 503 && error.code === "tmux_unavailable",
    );
    assert.match(describeError(new ApiError(503, "tmux_unavailable")), /tmux is required \(session pi-web\)/);

    nextStatus = 403;
    nextBody = { ok: false, error: "cwd_not_allowed", message: "cwd is outside the allowed roots (/home/me): /etc" };
    await assert.rejects(
      () => startCli("/etc"),
      (error: unknown) => error instanceof ApiError && error.status === 403 && error.code === "cwd_not_allowed",
    );
    const cwdHint = describeError(new ApiError(403, "cwd_not_allowed", "/home/me"));
    assert.match(cwdHint, /allowed roots/i);

    nextStatus = 504;
    nextBody = { ok: false, error: "launch_timeout" };
    await assert.rejects(
      () => startCli("/repo"),
      (error: unknown) => error instanceof ApiError && error.status === 504 && error.code === "launch_timeout",
    );
    assert.match(describeError(new ApiError(504, "launch_timeout")), /did not connect in time/i);

    nextStatus = 500;
    nextBody = { ok: false, error: "window_died" };
    await assert.rejects(
      () => startCli("/repo"),
      (error: unknown) => error instanceof ApiError && error.status === 500 && error.code === "window_died",
    );
    assert.match(describeError(new ApiError(500, "window_died")), /exited before it connected/i);
    assert.match(describeError(new ApiError(500, "switch_failed")), /switch/i);
    assert.match(describeError(new ApiError(500, "quit_failed")), /close the terminal pi/i);
  } finally {
    (globalThis as { fetch?: unknown }).fetch = previous;
  }
});

test("listImportable: GET /api/sessions/importable?q=&limit= parses metadata rows", async () => {
  const previous = (globalThis as { fetch?: unknown }).fetch;
  const calls: string[] = [];
  let nextBody: unknown = {
    ok: true,
    sessions: [
      {
        id: "sess-1",
        sessionFile: "/sessions/a.jsonl",
        cwd: "/repo",
        title: "A",
        messageCount: 4,
        createdAt: "2024-12-03T14:00:00.000Z",
        updatedAt: "2024-12-03T14:01:00.000Z",
        size: 2048,
        live: false,
      },
      {
        id: "sess-2",
        sessionFile: "/sessions/b.jsonl",
        cwd: "/repo",
        title: "B",
        messageCount: 1,
        createdAt: "2024-12-03T14:00:00.000Z",
        updatedAt: "2024-12-03T14:02:00.000Z",
        size: 100,
        live: true,
        pid: 77,
      },
      {
        id: "sess-3",
        sessionFile: "/sessions/c.jsonl",
        cwd: "/other",
        title: "C",
        messageCount: 0,
        createdAt: "2024-12-03T14:00:00.000Z",
        updatedAt: "2024-12-03T14:03:00.000Z",
        size: 10,
        live: false,
        foreign: { pid: 88 },
      },
      { bogus: true },
    ],
  };
  (globalThis as { fetch?: unknown }).fetch = async (url: string) => {
    calls.push(String(url));
    return new Response(JSON.stringify(nextBody), { status: 200 });
  };
  try {
    const rows = await listImportable({ q: "  repo ", limit: 200 });
    assert.equal(calls[0], "/api/sessions/importable?q=repo&limit=200");
    assert.equal(rows.length, 3);
    assert.equal(rows[0].live, false);
    assert.equal(rows[1].pid, 77);
    assert.deepEqual(rows[2].foreign, { pid: 88 });

    // no q/limit → plain path; non-array payloads read as []
    await listImportable({});
    assert.equal(calls[1], "/api/sessions/importable");
    nextBody = { ok: true };
    assert.deepEqual(await listImportable(), []);
  } finally {
    (globalThis as { fetch?: unknown }).fetch = previous;
  }
});

test("importSession / resumeInto: POST bodies, already flag and already_live pid", async () => {
  const previous = (globalThis as { fetch?: unknown }).fetch;
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  let nextStatus = 200;
  let nextBody: unknown = { ok: true, already: false, session: summary("sess-1") };
  (globalThis as { fetch?: unknown }).fetch = async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: String(init?.method ?? "GET"), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(nextBody), { status: nextStatus });
  };
  try {
    const imported = await importSession("sess/1");
    assert.equal(imported.already, false);
    assert.equal(imported.session.id, "sess-1");
    assert.deepEqual(calls[0], { url: "/api/sessions/import", method: "POST", body: { id: "sess/1" } });

    nextBody = { ok: true, already: true, session: summary("sess-1") };
    assert.equal((await importSession("sess-1")).already, true);

    nextStatus = 200;
    nextBody = { ok: true, already: false, session: summary("sess-2") };
    const switched = await resumeInto("sess/2", "sess-live");
    assert.equal(switched.session.id, "sess-2");
    assert.deepEqual(calls[2], { url: "/api/sessions/sess%2F2/resume-into", method: "POST", body: { target: "sess-live" } });

    // 409 already_live carries the other terminal pi pid
    nextStatus = 409;
    nextBody = { ok: false, error: "already_live", pid: 4242, message: "session sess-3 is already live in pi pid 4242" };
    await assert.rejects(
      () => importSession("sess-3"),
      (error: unknown) =>
        error instanceof ApiError && error.status === 409 && error.code === "already_live" && error.pid === 4242,
    );
    const described = describeError(new ApiError(409, "already_live", "session sess-3 is already live in pi pid 4242", 4242));
    assert.match(described, /already running in a terminal pi process/i);
    assert.match(described, /4242/);
    // pid-only errors still surface the pid
    assert.match(describeError(new ApiError(409, "already_live", undefined, 99)), /\(pid 99\)/);
  } finally {
    (globalThis as { fetch?: unknown }).fetch = previous;
  }
});

test("getSessionCommands: non-live session 404 is an ApiError", async () => {
  const previous = (globalThis as { fetch?: unknown }).fetch;
  (globalThis as { fetch?: unknown }).fetch = async () =>
    new Response(JSON.stringify({ ok: false, error: "not_found" }), { status: 404 });
  try {
    await assert.rejects(
      () => getSessionCommands("sess-gone"),
      (error: unknown) => error instanceof ApiError && error.status === 404 && error.code === "not_found",
    );
  } finally {
    (globalThis as { fetch?: unknown }).fetch = previous;
  }
});

test("sendCommand: a command error body carrying pid/message is surfaced on the ApiError", async () => {
  const previous = (globalThis as { fetch?: unknown }).fetch;
  (globalThis as { fetch?: unknown }).fetch = async () =>
    new Response(JSON.stringify({ ok: false, error: "live_elsewhere", pid: 4242, message: "live in pi process 4242" }), {
      status: 200,
    });
  try {
    await assert.rejects(
      () => sendCommand("sess-1", { command: "prompt", text: "hi" }),
      (error: unknown) =>
        error instanceof ApiError &&
        error.code === "live_elsewhere" &&
        error.pid === 4242 &&
        error.message === "live in pi process 4242",
    );
  } finally {
    (globalThis as { fetch?: unknown }).fetch = previous;
  }
});

