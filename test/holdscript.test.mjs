// Offline contract test for the baked sandcastle-hold.sh (issue #225, ADR-0013).
//
// The image CMD is a PID-1 holder whose TERM trap must run the bounded
// ts-trial teardown and exit 0 — the immediate-ephemeral-removal behavior
// that docker stop exercises. This test pins that contract WITHOUT docker:
// it extracts the exact printf-baked bytes from the Dockerfile template
// (the same bytes the image RUN writes, byte-for-byte — the golden test
// separately pins render == golden), checks they parse, and runs them with
// a stubbed ts-trial + timeout on PATH, then SIGTERMs the holder and asserts
// the trap fired: stub invoked, exit 0, fast.
//
// The 6s teardown bound and the docker-side exit/grace semantics are live
// probe territory (bin/lib/interactivebuild.sh stop-path smoke, #225) — a
// stubbed timeout cannot honor a real bound, and macOS hosts have no GNU
// timeout. What IS pinned here: the trap exists, the teardown path is
// invoked through `timeout 6`, and the hold is interruptible.

import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

// Extract the printf args that the Dockerfile template bakes into
// /usr/local/bin/sandcastle-hold.sh. Each contributing line is a quoted
// shell token ending in a line continuation — the same tokens the image's
// RUN printf concatenates with newlines.
function extractHoldScript() {
  const all = readFileSync(join(repoRoot, "bin/lib/tpl/Dockerfile.tpl"), "utf8").split("\n");
  const end = all.findIndex((l) => l.includes("> /usr/local/bin/sandcastle-hold.sh; \\"));
  assert.ok(end !== -1, "sandcastle-hold.sh printf block not found in Dockerfile.tpl");
  let start = -1;
  for (let i = end; i >= 0; i--) {
    if (all[i].startsWith("RUN printf '%s")) { start = i; break; }
  }
  assert.ok(start !== -1 && start < end, "printf RUN line not found above the hold redirect");
  const args = [];
  for (const raw of all.slice(start + 1, end)) {
    const s = raw.trim();
    assert.ok(s.endsWith(" \\"), `printf arg line lacks continuation: ${raw}`);
    const tok = s.slice(0, -1).trim();
    assert.ok(
      (tok.startsWith("'") && tok.endsWith("'")) || (tok.startsWith('"') && tok.endsWith('"')),
      `printf arg is not a quoted token: ${raw}`,
    );
    args.push(tok.slice(1, -1));
  }
  return args.join("\n") + "\n";
}

test("the baked CMD holder parses and pins its trap contract", () => {
  const script = extractHoldScript();
  assert.ok(script.split("\n").length >= 20, "suspiciously small hold script");
  // Content anchors: the bounded teardown, the trap, the interruptible hold.
  assert.match(script, /timeout 6 ts-trial teardown >\/dev\/null 2>&1 \|\| true/, "teardown must be time-bounded and failure-tolerant");
  assert.match(script, /^trap term TERM INT$/m, "TERM (docker stop) and INT must be trapped");
  assert.match(script, /^sleep infinity &$/m, "the hold must be a background child");
  assert.match(script, /^wait "\$!"$/m, "the hold must wait so the trapped signal interrupts it");
  assert.match(script, /^  exit 0$/m, "the trap must exit 0 — docker stop must see a clean stop");
  // The template parses under /bin/sh (dash in the image; bash-as-sh on macOS).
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

test("the image CMD is the holder, not sleep", () => {
  const src = readFileSync(join(repoRoot, "bin/lib/tpl/Dockerfile.tpl"), "utf8");
  assert.match(src, /^CMD \["\/usr\/local\/bin\/sandcastle-hold\.sh"\]$/m, "CMD must be the #225 holder");
  assert.doesNotMatch(src, /^CMD \["sleep", "infinity"\]$/m, "the old sleep CMD must be gone");
});

test("SIGTERM runs the stubbed teardown and exits 0, fast", async () => {
  const script = extractHoldScript();
  const tmp = mkdtempSync(join(tmpdir(), "holdscript-run-"));
  try {
    const stubDir = join(tmp, "stub");
    mkdirSync(stubDir);
    // ts-trial stub: record the invocation (with args) and exit 0 — the
    // keyless no-op path the probe exercises (no daemon, guard skips logout).
    writeFileSync(join(stubDir, "ts-trial"), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$TS_TRIAL_LOG"\nexit 0\n');
    // timeout stub: pass-through (host-agnostic; the real bound is probe territory).
    writeFileSync(join(stubDir, "timeout"), "#!/bin/sh\nshift\nexec \"$@\"\n");
    chmodSync(join(stubDir, "ts-trial"), 0o755);
    chmodSync(join(stubDir, "timeout"), 0o755);
    const hold = join(tmp, "sandcastle-hold.sh");
    writeFileSync(hold, script);
    const marker = join(tmp, "ts-trial.log");

    const child = spawn("sh", [hold], {
      env: { ...process.env, PATH: `${stubDir}:${process.env.PATH}`, TS_TRIAL_LOG: marker },
      stdio: "ignore",
    });
    const t0 = Date.now();
    await new Promise((r) => setTimeout(r, 300)); // let the trap install + hold start
    assert.equal(child.exitCode, null, "holder must still be alive before the TERM");
    child.kill("SIGTERM");
    const exit = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("holder did not exit within 5s of SIGTERM")), 5000);
      child.on("exit", (code) => { clearTimeout(timer); resolve(code); });
    });
    const elapsed = Date.now() - t0;
    assert.equal(exit, 0, "the trapped stop must exit 0 (docker stop sees a clean stop)");
    assert.ok(elapsed < 5000, `trapped stop took ${elapsed}ms — the hold is not interruptible`);
    assert.ok(existsSync(marker), "the TERM trap must have invoked ts-trial teardown");
    const log = readFileSync(marker, "utf8");
    assert.equal(log.trim(), "teardown", "exactly one teardown call, no subcommand drift");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
