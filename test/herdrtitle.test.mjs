// Seam: the process.title = "pi" argv0 spoof in the generated tui.mts
// (issue #44, M13). The Herdr bridge documents itself as "gated … byte-for-
// byte inert outside a Herdr pane" (HERDR_ENV=1 + HERDR_PANE_ID + herdr CLI),
// but the title spoof sat at module top unconditionally — every TUI run
// shows as "pi" in `ps`, Herdr pane or not.
//
// Spec, independent of the implementation: the spoof must live BEHIND the
// bridge's own gate (inside startHerdrBridge, after the herdrActive early
// return) in both the live tui.mts and the installer heredoc — one gate, no
// duplicate, nothing unconditional at module top. (The spoof itself is a
// one-line assignment in generated TS that imports the interactive TUI — a
// behavioral test would have to boot the TUI; the gate placement is what
// the issue pins, so it is asserted structurally.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const INSTALLER = resolve(import.meta.dirname, "..", "bin", "init-repo.sh");
const LIVE_TUI = resolve(import.meta.dirname, "..", ".sandcastle", "tui.mts");

for (const [name, src] of [
  ["live tui.mts", () => readFileSync(LIVE_TUI, "utf8")],
  [
    "tui.mts heredoc",
    () => {
      const m = readFileSync(INSTALLER, "utf8").match(/cat > \.sandcastle\/tui\.mts <<TUI_EOF\n([\s\S]*?)\nTUI_EOF\n/);
      assert.ok(m, "installer must generate tui.mts via the TUI_EOF heredoc");
      return m[1];
    },
  ],
]) {
  test(`argv0 spoof is gated to Herdr panes (${name})`, () => {
    const text = src();
    const gate = text.indexOf("if (!herdrActive) return undefined;");
    assert.ok(gate >= 0, `${name}: the bridge's herdrActive gate must exist`);
    const spoof = text.indexOf('process.title = "pi";');
    assert.ok(spoof >= 0, `${name}: the spoof must still exist (herdr agent prompt gate, #20)`);
    assert.ok(
      spoof > gate,
      `${name}: process.title = "pi" must sit AFTER the bridge's herdrActive gate — unconditional at module top it fires in every TUI run (M13)`,
    );
    // Exactly one spoof, and it lives inside the bridge function body: no
    // second occurrence anywhere before the gate.
    const second = text.indexOf('process.title = "pi";', spoof + 1);
    assert.equal(second, -1, `${name}: the spoof must appear exactly once (single gate, no duplicate)`);
    const beforeGate = text.slice(0, gate);
    assert.ok(!beforeGate.includes('process.title = "pi"'), `${name}: nothing above the gate may set process.title (comment mentions are fine, assignments are not)`);
  });
}
