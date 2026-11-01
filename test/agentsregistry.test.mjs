import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const TPL = resolve(import.meta.dirname, "..", "bin", "lib", "tpl", "tui.mts.tpl");
const LIVE = resolve(import.meta.dirname, "..", ".sandcastle", "tui.mts");

const AGENTS_BLOCK = [
  "const AGENTS_DIR = `${homedir()}/.pi/agent/agents`;",
  "const agentsMounts = existsSync(AGENTS_DIR)",
  '  ? [{ hostPath: AGENTS_DIR, sandboxPath: "/home/agent/.pi/agent/agents", readonly: true }]',
  "  : [];",
].join("\n");

const surfaces = [
  ["template", () => readFileSync(TPL, "utf8")],
  ["live .sandcastle/tui.mts", () => readFileSync(LIVE, "utf8")],
];

test("both launcher surfaces carry the agents registry mount block", () => {
  for (const [name, read] of surfaces) {
    const src = read();
    assert.ok(
      src.includes(AGENTS_BLOCK),
      `${name} must mount the host agents registry read-only at /home/agent/.pi/agent/agents (ADR-0009): the exact 4-line block is missing — re-render ${name === "template" ? ".sandcastle/tui.mts and the golden" : "from bin/lib/tpl/tui.mts.tpl"} if this drifted`,
    );
    assert.ok(
      !AGENTS_BLOCK.match(/__[A-Z_][A-Z0-9_]*__/),
      "the pinned block itself must never contain a placeholder",
    );
  }
});

test("the docker() call spreads agentsMounts next to skillsMounts", () => {
  for (const [name, read] of surfaces) {
    const src = read();
    assert.ok(
      src.includes("mounts: [...configMounts, ...skillsMounts, ...agentsMounts]"),
      `${name}: the sandbox mounts array must include ...agentsMounts — without the spread the block above is dead code and the registry stays empty`,
    );
  }
});

test("a registry-less host warns instead of degrading silently", () => {
  for (const [name, read] of surfaces) {
    const src = read();
    assert.ok(
      /no agent registry at ~\/\.pi\/agent\/agents/.test(src),
      `${name}: launch must warn loudly when ~/.pi/agent/agents is absent on the host`,
    );
    assert.ok(
      /research, bug-hunter, code-review/.test(src),
      `${name}: the warning must name the degraded skills (research, bug-hunter, code-review)`,
    );
    assert.ok(
      /[Rr]emedy/.test(src),
      `${name}: the warning must state the remedy (author pi-shaped definitions, relaunch)`,
    );
  }
});
