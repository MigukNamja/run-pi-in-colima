import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderedEntryPath } from "../../harness/lib/renderedentry.mjs";

const TPL_TUI_MTS = resolve(import.meta.dirname, "..", "..", "tui-run", "src", "tui.mts.tpl");
const LIVE_TUI = renderedEntryPath("tui.mts");

for (const [name, src] of [
  ["live tui.mts", () => readFileSync(LIVE_TUI, "utf8")],
  [
    "tui.mts template",
    () => {
      return readFileSync(TPL_TUI_MTS, "utf8");
    },
  ],
]) {
  test(`argv0 spoof is gated to Herdr panes (${name})`, () => {
    const text = src();
    const gate = text.indexOf("if (herdrActive) {");
    assert.ok(gate >= 0, `${name}: the ladder's herdrActive gate must exist (#67: the bridge is gone; the gate fronts the ladder construction)`);
    const spoof = text.indexOf('process.title = "pi";');
    assert.ok(spoof >= 0, `${name}: the spoof must still exist (herdr agent prompt gate, #20)`);
    assert.ok(
      spoof > gate,
      `${name}: process.title = "pi" must sit AFTER the herdrActive gate — unconditional at module top it fires in every TUI run (M13)`,
    );
    const second = text.indexOf('process.title = "pi";', spoof + 1);
    assert.equal(second, -1, `${name}: the spoof must appear exactly once (single gate, no duplicate)`);
    const beforeGate = text.slice(0, gate);
    assert.ok(!beforeGate.includes('process.title = "pi"'), `${name}: nothing above the gate may set process.title (comment mentions are fine, assignments are not)`);
  });
}
