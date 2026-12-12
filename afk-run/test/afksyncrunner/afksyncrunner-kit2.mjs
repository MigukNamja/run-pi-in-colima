import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { endOfRunSync } from "../../src/afksync.mjs";
import { ROOT, BRANCH, fixture, REAL_GIT } from "./afksyncrunner-kit.mjs";
import { cpTree } from "../../../harness/lib/cptree.mjs";

export function runSyncInChildWithGitShim(h, gate, failLine, deepGate = null) {
  const shimDir = join(h.dir, "shim-bin");
  mkdirSync(shimDir, { recursive: true });
  writeFileSync(join(shimDir, "git"), `#!/bin/sh\n${failLine}\nexec '${REAL_GIT}' "$@"\n`);
  chmodSync(join(shimDir, "git"), 0o755);
  const f = join(h.dir, "sync-child.mjs");
  writeFileSync(f, `import { endOfRunSync } from ${JSON.stringify(resolve(import.meta.dirname, "..", "..", "src", "afksync.mjs"))};
const r = await endOfRunSync({ repoRoot: process.argv[2], shapeGate: { argv: ["true"], timeoutSecs: 5 }, suiteGate: JSON.parse(process.argv[3])${deepGate ? ", deepGate: JSON.parse(process.argv[4])" : ""} });
process.stdout.write(JSON.stringify(r));
`);
  const gated = { bashVersion: "5.2.15", ...gate };
  if (gated.captureArgv === undefined) gated.captureArgv = ["node", "fake-capture.cjs"];
  const r = spawnSync(process.execPath, [f, h.dir, JSON.stringify(gated), ...(deepGate ? [JSON.stringify(deepGate)] : [])], {
    cwd: h.dir,
    encoding: "utf8",
    env: { ...process.env, PATH: `${shimDir}:${process.env.PATH}` },
  });
  rmSync(f, { force: true });
  rmSync(shimDir, { recursive: true, force: true });
  assert.equal(r.status, 0, `child failed: ${r.stderr}`);
  return { result: JSON.parse(r.stdout), stderr: r.stderr };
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

export function commitLandedTicket(h, n) {
  h.git(["checkout", "-q", "main"]);
  writeFileSync(join(h.dir, `landed-${n}.txt`), `#${n}\n`);
  h.git(["add", "-A"]);
  h.git(["commit", "-q", "-m", `#${n}: landed earlier`]);
}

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
