import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ROOT, BRANCH, fixture, REAL_GIT, SYNC_CHILD, runChildScript } from "./afksyncrunner-kit.mjs";
import { cpTree } from "../../../harness/lib/cptree.mjs";

export function runSyncInChildWithGitShim(h, gate, failLine, deepGate = null) {
  const shimDir = join(h.dir, "shim-bin");
  mkdirSync(shimDir, { recursive: true });
  writeFileSync(join(shimDir, "git"), `#!/bin/sh\n${failLine}\nexec '${REAL_GIT}' "$@"\n`);
  chmodSync(join(shimDir, "git"), 0o755);
  try {
    const gated = { bashVersion: "5.2.15", ...gate };
    if (gated.captureArgv === undefined) gated.captureArgv = ["node", "fake-capture.cjs"];
    const args = [JSON.stringify(gated), ...(deepGate ? [JSON.stringify(deepGate)] : [])];
    const body = SYNC_CHILD(`, suiteGate: JSON.parse(process.argv[3])${deepGate ? ", deepGate: JSON.parse(process.argv[4])" : ""}`);
    return runChildScript(h, body, args, { ...process.env, PATH: `${shimDir}:${process.env.PATH}` });
  } finally {
    rmSync(shimDir, { recursive: true, force: true });
  }
}

function builtFixture(build) {
  const h = fixture();
  try {
    build(h);
    return h;
  } catch (e) {
    h.cleanup();
    throw e;
  }
}

export function movedMainFixture() {
  return builtFixture((h) => {
    h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
  });
}

export function strandedFixture() {
  return builtFixture((h) => {
    h.commitOn("shared.txt");
    writeFileSync(join(h.dir, "shared.txt"), "main side\n");
    h.git(["add", "shared.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
  });
}

export { commitLandedTicket } from "../afkqueue/afkqueue-fixture.mjs";

export function commitPendingTicket(h, n, file = null) {
  h.git(["checkout", "-q", "-B", BRANCH]);
  writeFileSync(join(h.dir, file ?? `pending-${n}.txt`), `#${n}\n`);
  h.git(["add", "-A"]);
  h.git(["commit", "-q", "-m", `#${n}: the crossing work`]);
  const tip = h.git(["rev-parse", "HEAD"]).stdout.trim();
  h.git(["checkout", "-q", "main"]);
  return tip;
}

export function plantSuitePass(h, { tip, head, tree }) {
  mkdirSync(join(h.dir, ".sandcastle"), { recursive: true });
  writeFileSync(join(h.dir, ".sandcastle", "last-suite-pass.json"), JSON.stringify({ tip, head, tree, testedAt: "2026-01-01T00:00:00.000Z" }));
}

export const greenDeepGate = (marksPath) => ({
  argv: ["bash", "-c", `printf '%s\\n' "$(git rev-parse HEAD^{tree})" >> ${marksPath}`],
  minTickets: 5,
  timeoutSecs: 5,
});

export const existsDeep = (h, name) => {
  try {
    readFileSync(join(h.dir, ".sandcastle", name));
    return true;
  } catch {
    return false;
  }
};

export function requiresFixture(requiresByDomain) {
  return builtFixture((h) => {
    mkdirSync(join(h.dir, ".github", "scripts"), { recursive: true });
    copyFileSync(resolve(ROOT, ".github", "scripts", "verify-local.sh"), join(h.dir, ".github", "scripts", "verify-local.sh"));
    cpTree(resolve(ROOT, ".github", "scripts", "verifylocallib"), join(h.dir, ".github", "scripts", "verifylocallib"), { recursive: true });
    writeFileSync(
      join(h.dir, "domains.json"),
      JSON.stringify({ version: 1, domains: requiresByDomain.map((requires, i) => ({ name: `d${i}`, requires })) }),
    );
    h.git(["add", "domains.json", ".github/scripts/verify-local.sh", ".github/scripts/verifylocallib"]);
    h.git(["commit", "-q", "-m", "declare dependencies"]);
  });
}
