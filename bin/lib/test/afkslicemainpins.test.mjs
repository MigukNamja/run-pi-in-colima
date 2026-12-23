import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { makeAfksliceRepo, runAfkslicePhase, readBucket } from "../../../harness/lib/afkslicefixture.mjs";
import { EXPECTED_MAIN } from "../../../harness/lib/afkslicemain.mjs";
import { mutantRoot } from "../../../harness/lib/afkslicemutant.mjs";

const PINNABLE = /^(import |const AFK_GH_TOKEN|await startupGuard\(|const AFK_FORWARDS|if \(!Object\.keys\(AFK_FORWARDS\)|const AFK_PLAN = |const PROXY = |const VMGUARD_LOG|vmGuard = startVmGuard\(|network: PROXY\.network,|logPath: VMGUARD_LOG,|const AFK_AMBIENT_SNAPSHOT|for \(const name of AFK_PLAN\.toDelete\) delete|mkdirSync\(resolve|queueResult = await runQueue\(|gates: \{ |sandbox: humanOnlySandbox\(|maxIterations: |ghToken: |env: AFK_PLAN|vmGuard\?\.stop\(\);|await PROXY\.teardown\(\);|process\.exit\(queueResult)/;
const STOCK_IMPORT = /^import \{ run, pi \}|^import \{ z \}/;

function derivedPins(repo, root) {
  const { r, buckets } = runAfkslicePhase(repo, root ? { root } : undefined);
  const pins = r.status === 0 ? readBucket(readFileSync(buckets, "utf8"), "main_pins").split("\x1f").filter(Boolean) : [];
  return { r, pins };
}

test("#906: the derived pin set equals the pinnable lines of the golden main.mts", () => {
  const repo = makeAfksliceRepo();
  try {
    const { r, pins } = derivedPins(repo);
    assert.equal(r.status, 0, r.stderr);
    const pinnable = EXPECTED_MAIN.split("\n").map((l) => l.trim()).filter((l) => PINNABLE.test(l) && !STOCK_IMPORT.test(l));
    assert.deepEqual([...pins].sort(), [...new Set(pinnable)].sort());
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#906: dropping an emitted literal from the wiring is refused at provisioning time by the derived pin", () => {
  const { root, dropped } = mutantRoot("env");
  const repo = makeAfksliceRepo();
  try {
    assert.equal(dropped, 1, "the mutant must remove the one print that emits the literal");
    const { r } = derivedPins(repo, root);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /pass verification failed: missing 'env: AFK_PLAN\.forwarded,'/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});
