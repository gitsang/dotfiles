import { test } from "node:test";
import assert from "node:assert/strict";

import { ApiError, getEntryFull, openSessionStream, prewarmSession, promptDisposition, resumeSession, sendCommand, stopSession } from "./api.ts";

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

test("stopSession / prewarmSession: close target and live prewarm are surfaced", async () => {
  const previous = (globalThis as { fetch?: unknown }).fetch;
  const calls: string[] = [];
  let nextBody: unknown = { ok: true, closed: "live" };
  (globalThis as { fetch?: unknown }).fetch = async (url: string) => {
    calls.push(String(url));
    return new Response(JSON.stringify(nextBody), { status: 200 });
  };
  try {
    // live session: the daemon asked the terminal pi to quit
    assert.deepEqual(await stopSession("sess/1"), { closed: "live" });
    assert.equal(calls.at(-1), "/api/sessions/sess%2F1/stop");
    // daemon-owned session: the rpc child was stopped
    nextBody = { ok: true, closed: "daemon" };
    assert.deepEqual(await stopSession("sess-2"), { closed: "daemon" });
    // prewarm on a session already live (here: in a terminal pi) spawns nothing
    nextBody = { ok: true, disposition: "live" };
    assert.deepEqual(await prewarmSession("sess-3"), { disposition: "live" });
    nextBody = { ok: true, disposition: "starting", starting: true };
    assert.deepEqual(await prewarmSession("sess-4"), { disposition: "starting" });
  } finally {
    (globalThis as { fetch?: unknown }).fetch = previous;
  }
});

test("sendCommand: live_elsewhere reports the terminal pi pid", async () => {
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

test("resumeSession: a 409 already_live payload carries the terminal pi pid", async () => {
  const previous = (globalThis as { fetch?: unknown }).fetch;
  const calls: string[] = [];
  (globalThis as { fetch?: unknown }).fetch = async (url: string) => {
    calls.push(String(url));
    return new Response(
      JSON.stringify({ ok: false, error: "already_live", pid: 4242, message: "live in pi process 4242" }),
      { status: 409 },
    );
  };
  try {
    await assert.rejects(
      () => resumeSession("sess/1"),
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.code === "already_live" &&
        error.pid === 4242 &&
        error.message === "live in pi process 4242",
    );
    assert.equal(calls[0], "/api/sessions/sess%2F1/resume");
  } finally {
    (globalThis as { fetch?: unknown }).fetch = previous;
  }
});
