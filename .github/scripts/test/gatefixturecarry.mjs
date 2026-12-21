/**
 * Seam: .github/scripts/test/gatefixturecarry.mjs — the one carry-list both gate-fixture builders
 * provision from: copyGateFixtures() lays the gate scripts and library trees a mirror step can reach
 * into the temporary repo it builds, so a step's gate cannot be carried by one builder and missing
 * from the other (#2036). carryCommitZanityGate() does the same for the pre-commit hook's zanity
 * step, which is a whole mirror entry point rather than one script.
 */

import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { cpTree } from "../../../harness/lib/cptree.mjs";

const ROOT = join(import.meta.dirname, "..", "..", "..");
export const GATE_SCRIPTS = ["domains.mjs", "suite-guard.mjs", "suite-childenv.mjs", "suite-owner.mjs", "suite-stalldump.cjs", "suite-stalldump-darwin.cjs", "suite-heartbeat.mjs", "suite-log-verdict.sh", "suite-telemetry.mjs", "deps-satisfied.mjs", "assertions-gate.mjs", "paddinggate.mjs", "docscopegate.mjs", "guarddeletiongate.mjs", "zanityledger.mjs", "gateverdict.mjs", "agentsbudgetgate.mjs", "gateexec.mjs", "zanitymodel.mjs", "suite-stalldump-argv.cjs", "agents-budget.json", "assertions-vetted.json", "assertions-allowlist.json", "suite-tmpdir.mjs", "suiteclone.mjs", "suite-solo.mjs", "suite-slots.mjs", "suite-procgroup.mjs", "suite-timing.cjs", "suite-timing.mjs"];
export const GATE_LIBS = ["assertionslib", "domainslib", "paddinglib", "verifylocallib"];
export const GATE_TREES = ["comment-gate/src/nocomments"];

export function copyGateFixtures(root, dir) {
  const into = join(dir, ".github", "scripts");
  for (const name of GATE_SCRIPTS) cpTree(join(root, ".github", "scripts", name), join(into, name));
  for (const name of GATE_LIBS) cpTree(join(root, ".github", "scripts", name), join(into, name), { recursive: true });
  for (const tree of GATE_TREES) cpTree(join(root, tree), join(dir, tree), { recursive: true });
}

export function pinnedZanity() {
  const pin = /^zanity\|binary\|([0-9][0-9.]*)\|/m.exec(readFileSync(join(ROOT, "vito", "cezar", "lib", "tools.list"), "utf8"));
  if (!pin) throw new Error("vito/cezar/lib/tools.list carries no zanity pin row, so a fixture cannot name the version the gate demands");
  return pin[1];
}

export function carryCommitZanityGate(dir, stubBin) {
  const into = join(dir, ".github", "scripts");
  for (const name of ["verify-local.sh", "zanity-ratchet.mjs", "zanitysem.mjs", "zanitymodel.mjs", "gateverdict.mjs", "gateexec.mjs"]) {
    cpTree(join(ROOT, ".github", "scripts", name), join(into, name));
  }
  cpTree(join(ROOT, ".github", "scripts", "verifylocallib"), join(into, "verifylocallib"), { recursive: true });
  const version = pinnedZanity();
  mkdirSync(join(dir, "vito", "cezar", "lib"), { recursive: true });
  writeFileSync(join(dir, "vito", "cezar", "lib", "tools.list"), `zanity|binary|${version}|v${version}|benomahony/zanity|zanity-linux-{arch}|-|x|y|-\n`);
  const stub = join(stubBin, "zanity");
  writeFileSync(stub, `#!/bin/sh\necho "zanity ${version}"\nexit 0\n`);
  chmodSync(stub, 0o755);
}

export function runCommitHook(hookPath, dir, stubBin, env) {
  symlinkSync(process.execPath, join(stubBin, "node"));
  const git = (words) => spawnSync("git", words, { cwd: dir, encoding: "utf8" });
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "t@t"]);
  git(["config", "user.name", "t"]);
  carryCommitZanityGate(dir, stubBin);
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  return spawnSync("bash", [hookPath], { cwd: dir, encoding: "utf8", env });
}
