import { test } from "node:test";
import assert from "node:assert/strict";

import {
  CWD_POLICY_HINT,
  STARTING_LABEL,
  canCloseSession,
  canSendToSession,
  guessHomeDir,
  isSelectableSession,
  isStartingSession,
  normalizeCwdInput,
  uniqueCwds,
  validateCwdInput,
} from "./launch.ts";

test("normalizeCwdInput trims strings and ignores non-strings", () => {
  assert.equal(normalizeCwdInput("  /repo/a  "), "/repo/a");
  assert.equal(normalizeCwdInput(""), "");
  assert.equal(normalizeCwdInput(null), "");
  assert.equal(normalizeCwdInput(42), "");
});

test("validateCwdInput rejects empty, ~, relative and control-char paths with hints", () => {
  const empty = validateCwdInput("   ");
  assert.equal(empty.ok, false);
  assert.match(empty.message ?? "", /absolute path/i);
  assert.match(empty.message ?? "", /\$HOME/);

  const tilde = validateCwdInput("~/project");
  assert.equal(tilde.ok, false);
  assert.match(tilde.message ?? "", /does not expand ~/);
  assert.match(tilde.message ?? "", /\/home\//);

  const relative = validateCwdInput("project");
  assert.equal(relative.ok, false);
  assert.match(relative.message ?? "", /absolute path starting with \//);

  const nul = validateCwdInput("/repo\0bad");
  assert.equal(nul.ok, false);
  assert.match(nul.message ?? "", /control characters/);

  const ok = validateCwdInput("  /home/sang/project  ");
  assert.deepEqual(ok, { ok: true, cwd: "/home/sang/project" });
});

test("CWD_POLICY_HINT documents the allowed-roots policy", () => {
  assert.match(CWD_POLICY_HINT, /absolute directory/i);
  assert.match(CWD_POLICY_HINT, /PI_WEB_CLI_CWD_ROOTS/);
  assert.match(CWD_POLICY_HINT, /\$HOME/);
});

test("uniqueCwds dedupes trimmed non-empty paths preserving order", () => {
  assert.deepEqual(uniqueCwds(["/b", " /a ", "/b", "", null, undefined, "/a", "/c"]), ["/b", "/a", "/c"]);
  assert.deepEqual(uniqueCwds([]), []);
});

test("guessHomeDir infers $HOME from common path prefixes", () => {
  assert.equal(guessHomeDir(["/home/sang/projects/x"]), "/home/sang");
  assert.equal(guessHomeDir(["/opt/work", "/Users/alice/code"]), "/Users/alice");
  assert.equal(guessHomeDir(["/root/x"]), "/root");
  assert.equal(guessHomeDir(["/opt/work", "/srv/app"]), null);
  assert.equal(guessHomeDir([]), null);
  assert.equal(guessHomeDir(["/home/sang", "/home/sang/proj"]), "/home/sang");
});

test("starting placeholders are neither selectable nor sendable/closeable", () => {
  const live = { source: "live" as const };
  const starting = { source: "starting" as const };
  assert.equal(isStartingSession(live), false);
  assert.equal(isStartingSession(starting), true);
  assert.equal(isStartingSession(null), false);

  assert.equal(isSelectableSession(live), true);
  assert.equal(isSelectableSession(starting), false);
  assert.equal(isSelectableSession(null), false);
  assert.equal(isSelectableSession(undefined), false);

  assert.equal(canCloseSession(live), true);
  assert.equal(canCloseSession(starting), false);
  assert.equal(canCloseSession(null), false);

  assert.equal(canSendToSession(live), true);
  assert.equal(canSendToSession(starting), false);
  assert.equal(canSendToSession(null), false);
  assert.equal(STARTING_LABEL, "Starting…");
});
