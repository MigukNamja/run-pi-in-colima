import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { renderedEntryPath } from "../../../../harness/lib/renderedentry.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..", "..");
const HELPER = join(import.meta.dirname, "..", "..", "..", "..", "harness", "lib", "tuigraph-link.mjs");
const ENTRY = renderedEntryPath("tui.mts");

test("#665/#680 the rendered TUI entry links against its whole rendered graph — a split that drops an export fails here, not at TUI boot", () => {
  const run = spawnSync(process.execPath, ["--experimental-vm-modules", "--no-warnings", HELPER, ENTRY], { encoding: "utf8" });
  assert.equal(
    run.status,
    0,
    `linking .sandcastle/tui.mts must resolve every named import — a sibling that stops exporting a name is an instantiation failure at boot (Node: "does not provide an export named …"), invisible to text greps:\n${run.stderr || run.stdout}`,
  );
});
