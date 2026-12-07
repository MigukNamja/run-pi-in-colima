import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..");

function holdScript() {
  return readFileSync(join(repoRoot, "bin/lib/slice/tpl/hold.sh.tpl"), "utf8");
}

test("the baked CMD holder is just the holder: a backgrounded sleep it waits on", () => {
  const script = holdScript();
  assert.match(script, /^sleep infinity &$/m, "the hold must be a background child");
  assert.match(script, /^wait "\$!"$/m, "the hold must wait, so a signal interrupts it instead of deferring behind a foreground sleep");
  assert.doesNotMatch(script, /ts-trial|tailscale/, "the holder tears nothing down: the sandbox joins no tailnet (#1332)");
  const tmp = mkdtempSync(join(tmpdir(), "holdscript-"));
  try {
    const path = join(tmp, "sandcastle-hold.sh");
    writeFileSync(path, script);
    const chk = spawnSync("sh", ["-n", path], { encoding: "utf8" });
    assert.equal(chk.status, 0, `sh -n rejected the baked script:\n${chk.stderr}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("the holder traps SIGTERM so docker stop exits clean (#1421)", () => {
  const script = holdScript();
  assert.match(script, /^trap "exit 0" TERM$/m, "PID 1 gets no default signal action: with no TERM trap the signal is discarded, wait never returns, and docker SIGKILLs after the grace period (#1421)");
});

test("the image CMD is the holder, not sleep", () => {
  const src = readFileSync(join(repoRoot, "bin/lib/slice/tpl/Dockerfile.tpl"), "utf8");
  assert.match(src, /^CMD \["\/usr\/local\/bin\/sandcastle-hold\.sh"\]$/m, "CMD must be the #225 holder");
  assert.doesNotMatch(src, /^CMD \["sleep", "infinity"\]$/m, "the old sleep CMD must be gone");
  assert.doesNotMatch(src, /tailscale|ts-trial/i, "the image installs no tailscale and bakes no ts-trial (#1332)");
});
