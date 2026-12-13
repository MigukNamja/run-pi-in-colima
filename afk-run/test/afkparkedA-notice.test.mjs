import assert from "node:assert/strict";
import { test } from "node:test";
import { NOTICE_PREFIX, landingsLines } from "../src/scopenotice.mjs";

const bodyWith = (paths) => `#676 the ticket\n\n## Scope\n\n\`\`\`paths\n${paths.join("\n")}\n\`\`\`\n`;
const ABSENT_ROOT = "/tmp/afkparkeda-no-such-root";

test("a declared glob is reported as a glob with the ticket that declared it", () => {
  assert.deepEqual(landingsLines([{ number: 101, body: bodyWith(["tools/*.sh"]) }], false), [
    `${NOTICE_PREFIX}#101 tools/*.sh is a glob; declare literal paths`,
  ]);
});

test("the human-only switch is the setting's boolean, not whatever it was handed", () => {
  const issues = [{ number: 101, body: bodyWith(["tools/hook.sh"]) }];
  assert.throws(() => landingsLines(issues, "yes"), /human-only switch/);
  assert.throws(() => landingsLines(issues, 1), /human-only switch/);
});

test("an unreadable human-only set drops its line, so the notice prints nothing for a ticket the night could land", () => {
  const exempt = [{ number: 101, body: bodyWith([".github/scripts/verify-local.sh"]) }];
  assert.deepEqual(landingsLines(exempt, true, ABSENT_ROOT), []);
  assert.deepEqual(landingsLines(exempt, false), []);
  assert.deepEqual(landingsLines([], true, ABSENT_ROOT), []);
});
