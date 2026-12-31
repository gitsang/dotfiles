import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { reportWebFocus } from "./focus.ts";

/** `App.tsx` has no DOM test harness; its focus wiring is asserted on the source. */
const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");

/** Records the session ids `reportWebFocus` asked to focus. */
function recorder(impl?: (id: string) => unknown): { sent: string[]; send: (id: string) => unknown } {
  const sent: string[] = [];
  return {
    sent,
    send: (id: string) => {
      sent.push(id);
      return impl ? impl(id) : undefined;
    },
  };
}

test("a user gesture reports focus for that session", async () => {
  const rec = recorder();
  assert.equal(await reportWebFocus("sess-1", "user", rec.send), true);
  assert.deepEqual(rec.sent, ["sess-1"]);
});

test("a programmatic selection never reports focus", async () => {
  const rec = recorder();
  assert.equal(await reportWebFocus("sess-1", "programmatic", rec.send), false);
  assert.deepEqual(rec.sent, []);
});

test("an empty or missing session id never reports focus", async () => {
  const rec = recorder();
  assert.equal(await reportWebFocus(null, "user", rec.send), false);
  assert.equal(await reportWebFocus(undefined, "user", rec.send), false);
  assert.equal(await reportWebFocus("", "user", rec.send), false);
  assert.deepEqual(rec.sent, []);
});

test("a synchronous send failure is swallowed and reports false", async () => {
  const rec = recorder(() => {
    throw new Error("network down");
  });
  assert.equal(await reportWebFocus("sess-1", "user", rec.send), false);
  assert.deepEqual(rec.sent, ["sess-1"]);
});

test("an asynchronous send failure is swallowed (no unhandled rejection)", async () => {
  const rec = recorder(async () => {
    throw new Error("404 not_found");
  });
  assert.equal(await reportWebFocus("sess-1", "user", rec.send), false);
  assert.deepEqual(rec.sent, ["sess-1"]);
});

test("App.tsx reports focus for exactly the user gestures (source contract)", () => {
  // Every `selectSession(x, "user")` call site: sidebar click, plugin
  // `ctx.host.openSession`, and the import dialog's Open button on a live row.
  const userSelects = app.match(/selectSession\([^)]*"user"\)/g) ?? [];
  assert.deepEqual(userSelects.sort(), [
    'selectSession(id, "user")',
    'selectSession(id, "user")',
    'selectSession(target.id, "user")',
  ]);
  // The sidebar's onSelect is a user click.
  assert.match(app, /const handleUserSelect = useCallback\(\(id: string\) => selectSession\(id, "user"\), \[selectSession\]\);/);
  assert.match(app, /onSelect=\{handleUserSelect\}/);
  // The composer's send is a user gesture.
  assert.match(app, /void reportWebFocus\(id, "user", api\.focusSession\);/);
  // Programmatic selections stay programmatic: handoff follow, Start CLI,
  // import, resume-into, /new and the live-elsewhere re-attach.
  for (const call of [
    "selectSession(handoff.sessionId)",
    "selectSession(session.id)",
    "selectSession(result.session.id)",
    "selectSession(newId)",
  ]) {
    assert.ok(app.includes(call), `expected programmatic call ${call}`);
  }
  // The report happens before the already-selected early return.
  const selectBody = app.slice(app.indexOf("const selectSession = useCallback("), app.indexOf("const handleUserSelect"));
  const reportAt = selectBody.indexOf("void reportWebFocus(id, origin, api.focusSession)");
  const earlyReturnAt = selectBody.indexOf("if (selectedRef.current === id) return;");
  assert.ok(reportAt > 0 && earlyReturnAt > 0, "expected the report and the early return");
  assert.ok(reportAt < earlyReturnAt, "the focus report must precede the early return");
});
