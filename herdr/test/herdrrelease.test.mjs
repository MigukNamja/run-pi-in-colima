import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { LIB } from "./herdrrelease-fixture.mjs";
const PHASE = resolve(import.meta.dirname, "..", "..", "bin", "lib", "slice", "afkslicelib", "shipgate.sh");
const TUI_SH = resolve(import.meta.dirname, "..", "..", "bin", "tui.sh");
const TPL_TUI = resolve(import.meta.dirname, "..", "..", "bin", "lib", "slice", "tpl", "tui.sh.tpl");

test("seam exists: bin/lib/herdrrelease.sh with run_with_herdr_release", () => {
  assert.ok(existsSync(LIB), "bin/lib/herdrrelease.sh must exist");
  const src = readFileSync(LIB, "utf8");
  assert.match(src, /run_with_herdr_release\(\)/, "the seam function must be defined");
  assert.match(src, /trap ':' INT/, "the launcher must keep surviving SIGINT (ctrl+c path, #20)");
});

test("bin/tui.sh (live + template, in lockstep) wires the seam; plain exec path unchanged", () => {
  const live = readFileSync(TUI_SH, "utf8");
  const tpl = readFileSync(TPL_TUI, "utf8");
  const root = resolve(import.meta.dirname, "..", "..");
  const rendered = spawnSync(
    "bash",
    [
      "-c",
      'set -euo pipefail\n' +
      'cd "$1"\n' +
      'source bin/lib/slice/render.sh\n' +
      'tmp="$(mktemp)"\n' +
      'trap \'rm -f "$tmp"\' EXIT\n' +
      'render_template "$tmp" "$2"\n' +
      'cmp "$tmp" bin/tui.sh\n',
      "lockstep", root, TPL_TUI,
    ],
    { encoding: "utf8" },
  );
  assert.equal(rendered.status, 0, `render failed: ${rendered.stderr}`);

  assert.match(live, /source bin\/lib\/herdrrelease\.sh/, "tui.sh must source the release seam");
  assert.match(live, /run_with_herdr_release "\$HERDR_PANE_ID" npx --yes tsx \.sandcastle\/tui\.mts/, "the Herdr branch must run the TUI through the seam");
  assert.match(live, /exec npx --yes tsx \.sandcastle\/tui\.mts/, "non-Herdr runs keep the plain exec");

  assert.ok(!live.includes("herdr pane release-agent"), "tui.sh must not inline the release call anymore (it lives in the seam)");
  assert.ok(!tpl.includes("herdr pane release-agent"), "template must not inline the release call anymore");

  assert.match(
    readFileSync(PHASE, "utf8"),
    /shipmanifest_ship "\$SCRIPT_DIR"/,
    "the installer must ship the seam into provisioned repos (next to envcheck.sh, #39; by the AFK phase via the shipped-set module)",
  );
});
