import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const R = (p) => resolve(import.meta.dirname, "..", "..", p);
const BIN_DIR = R("bin");

const FIXTURE = {
  REPO: "/tmp/donesummary-fixture-repo",
};

function renderBanner(scriptDir) {
  const dir = mkdtempSync(join(tmpdir(), "donesummary-"));
  const binDir = join(dir, "bin");
  mkdirSync(binDir, { recursive: true });
  const canary = join(dir, "canary.txt");
  writeFileSync(
    join(binDir, "pi"),
    '#!/bin/sh\nprintf \'pi %s\\n\' "$*" >> "$CANARY"\necho "[canary] pi $*"\n',
    { mode: 0o755 },
  );
  const shq = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
  const script = [
    `export CANARY=${shq(canary)}`,
    `PATH=${shq(binDir)}:"$PATH"`,
    `SCRIPT_DIR=${shq(scriptDir)}`,
    `REPO=${shq(FIXTURE.REPO)}`,
    `source ${shq(R("bin/lib/initrepolib/donesummary.sh"))}`,
    "print_done_banner",
    "",
  ].join("\n");
  const scriptPath = join(dir, "render.sh");
  writeFileSync(scriptPath, script);
  const r = spawnSync("bash", [scriptPath], { encoding: "utf8" });
  const canaryLines = existsSync(canary)
    ? readFileSync(canary, "utf8").split("\n").filter(Boolean)
    : [];
  rmSync(dir, { recursive: true, force: true });
  if (scriptDir === BIN_DIR && r.status !== 0) {
    throw new Error(`donesummary: banner render exited ${r.status}:\n${r.stderr}`);
  }
  return { stdout: r.stdout ?? "", stderr: r.stderr ?? "", canaryLines };
}

test("#169 render purity: the banner render executes nothing (stubbed-pi canary stays absent)", () => {
  const { canaryLines } = renderBanner(BIN_DIR);
  assert.deepEqual(
    canaryLines,
    [],
    `the done summary must only DESCRIBE commands, never run them — a stubbed pi (first on PATH) was invoked during render:\n  ${canaryLines.join("\n  ")}`,
  );
});

test("#169 contract 1: the verdict line", () => {
  const { stdout } = renderBanner(BIN_DIR);
  assert.ok(
    stdout.includes("Sandbox ready — ONE provisioning, TWO launchers (the mode choice is run-time only)."),
    `verdict line missing from the rendered banner:\n${stdout.slice(0, 400)}`,
  );
});

test("#169 contract 2: the launcher block renders with the fixture repo path and both launcher commands", () => {
  const { stdout } = renderBanner(BIN_DIR);
  assert.ok(stdout.includes(`cd ${FIXTURE.REPO}`), `rendered banner must cd into $REPO — expected '${FIXTURE.REPO}' (proves the fixture's $REPO expansion is exercised, not skipped)`);
  assert.ok(stdout.includes("bin/tui.sh"), "launcher command bin/tui.sh missing from the rendered banner");
  assert.ok(stdout.includes("bin/afk.sh"), "launcher command bin/afk.sh missing from the rendered banner");
});


test("#830: none of the deleted explanatory prose is printed", () => {
  const { stdout } = renderBanner(BIN_DIR);
  for (const gone of ["Interactive slice", "AFK slice", "Both slices"]) {
    assert.ok(!stdout.includes(gone), `'${gone}' must not appear in the banner`);
  }
});
