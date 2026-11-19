import test from "node:test";
import assert from "node:assert/strict";
import { gateProgressLine, suiteReuseLine } from "../src/afksync/afksync-suiterun.mjs";
import { deepProgressLine, deepMarkerLine, deepReuseLine } from "../src/afkdeepgate.mjs";

const gate = { timeoutSecs: 600, minTickets: 5 };
const pass = { tip: "0123456789abcdef", testedAt: "2026-11-17T13:25:48.618Z" };
const branch = "afk/staging";

test("AFK sync progress lines fit an 80-column terminal", () => {
  const out = [
    gateProgressLine({ gate, ff: true }),
    gateProgressLine({ gate, ff: false }),
    gateProgressLine({ branch, hostBranch: "main", gate, ff: false, rebase: true }),
    suiteReuseLine({ branch, pass }),
    deepProgressLine({ gate, tickets: 12 }),
    deepMarkerLine({ gate, tickets: 12 }),
    deepReuseLine({ branch, pass }),
  ].join("");
  for (const line of out.split("\n")) {
    assert.ok([...line].length <= 80, `${[...line].length} cols: ${line}`);
    if (line) assert.ok(line.startsWith("==> The AFK run"), line);
  }
});
