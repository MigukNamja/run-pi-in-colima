import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runCaptured } from "../../../harness/lib/runcaptured.mjs";
import { BRANCH, makeAfksyncrunnerFixture, runSync, plantCapture, stderrOf, syncedSuiteGate } from "./afksyncrunner-kit.mjs";

test("#586 a publish gate that throws refuses as unknown: the host branch is untouched and the repair says so", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    const tip = h.commitOn();
    const mainBefore = h.rev("main");
    const gate = { ...syncedSuiteGate, testArgv: [42] };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "unknown", `stderr: ${stderr}`);
    assert.match(stderr, /a publish gate failed unexpectedly/);
    assert.match(stderr, /the host branch was left untouched; the refusal stands/);
    assert.equal(h.rev("main"), mainBefore, "the fail-closed path never publishes");
    assert.equal(h.rev(BRANCH), tip, "the run's commits stay on the staging branch");
  } finally {
    h.cleanup();
  }
});

test("#1472 the landing spawns no kernel closure process and prints no closure-rung line", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    const tip = h.commitOn();
    plantCapture(h, h.git(["rev-parse", `${tip}^{tree}`]).stdout.trim());
    const bin = join(h.dir, "closure-shim");
    mkdirSync(bin, { recursive: true });
    const log = join(h.dir, "closure-spawn.log");
    for (const tool of [["unsh", "are"], ["dock", "er"]].map((p) => p.join(""))) {
      const p = join(bin, tool);
      writeFileSync(p, `#!/bin/sh\nprintf '%s %s\\n' "${tool}" "$@" >> ${JSON.stringify(log)}\nexit 97\n`);
      chmodSync(p, 0o755);
    }
    const f = join(h.dir, "closure-child.mjs");
    const gate = { bashVersion: "5.2.15", installArgv: [], testArgv: ["true"], captureArgv: ["node", "fake-capture.cjs"], timeoutSecs: 7 };
    writeFileSync(f, `import { endOfRunSync } from ${JSON.stringify(resolve(import.meta.dirname, "..", "..", "src", "afksync.mjs"))};
import { greenShapeGate } from ${JSON.stringify(resolve(import.meta.dirname, "afksyncrunner-kit.mjs"))};
const r = await endOfRunSync({ repoRoot: process.argv[2], shapeGate: greenShapeGate, suiteGate: ${JSON.stringify(gate)} });
process.stdout.write(JSON.stringify(r));
`);
    const c = await runCaptured(process.execPath, [f, h.dir], { cwd: h.dir, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    assert.equal(c.status, 0, `child failed: ${c.stderr}`);
    const r = JSON.parse(c.stdout);
    const stderr = c.stderr;
    assert.equal(r.outcome, "synced", stderrOf(r));
    assert.equal(existsSync(log), false, `the landing spawned a kernel-closure process: ${existsSync(log) ? readFileSync(log, "utf8") : ""}`);
    assert.doesNotMatch(stderr, /egress deny/, "no run states a closure rung — the in-process guard is the closure");
  } finally {
    h.cleanup();
  }
});
