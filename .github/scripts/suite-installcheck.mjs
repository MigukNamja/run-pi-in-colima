import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { STOCK_DEP } from "../../harness/lib/stockcli.mjs";

const OPTIONAL = [STOCK_DEP];

const PROVISION_SCRIPT = "bin/lib/worktreeprovision.sh";
const PROVISION = `bash ${PROVISION_SCRIPT}`;

export function directDependencies(root) {
  assert(typeof root === "string" && root !== "", `directDependencies reads ${JSON.stringify(root)}/package.json; test-parallel passes process.cwd(), and an empty root would read the package.json of wherever the runner happens to be`);
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  } catch {
    return [];
  }
  assert(pkg !== null, `package.json in ${root} parsed to null; the spread below dereferences pkg.dependencies, and a null parse would throw a TypeError instead of reporting the tree's dependencies`);
  return Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) });
}

export function installGaps(root) {
  assert(typeof root === "string" && root !== "", `installGaps probes ${JSON.stringify(root)}/node_modules for each direct dependency; an empty root would probe the runner's own working directory and report the tree it happens to be standing in`);
  const deps = directDependencies(root).filter((dep) => !OPTIONAL.includes(dep));
  const gaps = deps.filter((dep) => !existsSync(join(root, "node_modules", dep, "package.json")));
  assert(gaps.length <= deps.length, `installGaps reports ${gaps.length} unresolved of ${deps.length} dependencies; installRefusal prints that pair as "N of M direct dependencies do not resolve", and a gap count over the dependency count would name more missing packages than the tree has`);
  return gaps;
}

export function provisionInstall(root) {
  assert(typeof root === "string" && root !== "", `provisionInstall runs bash ${PROVISION_SCRIPT} with cwd ${JSON.stringify(root)}; an empty cwd fails to start bash with ENOENT, and the caller would be told the tree was never provisioned`);
  if (existsSync(join(root, "node_modules"))) return false;
  if (!existsSync(join(root, PROVISION_SCRIPT))) return false;
  const stdio = ["ignore", process.stderr.fd, process.stderr.fd];
  const status = spawnSync("bash", [PROVISION_SCRIPT], { cwd: root, stdio }).status;
  assert(status === null || Number.isInteger(status), `provisionInstall read exit status ${JSON.stringify(status)} from the provisioner; the caller re-reads the install refusal only on a clean exit, and spawnSync answers an integer status or null when bash could not run at all`);
  return status === 0;
}

export function installRefusal(root) {
  assert(typeof root === "string" && root !== "", `installRefusal probes ${JSON.stringify(root)} for a complete install before the suite runs; test-parallel calls it with process.cwd(), and an empty root would refuse or clear the wrong tree`);
  const deps = directDependencies(root);
  if (deps.length === 0) return null;
  const gaps = installGaps(root);
  if (gaps.length === 0) return null;
  const state = existsSync(join(root, "node_modules")) ? "incomplete" : "absent";
  const line = [
    `test-parallel: refusing to run — node_modules is ${state}: ${gaps.length} of ${deps.length} direct dependencies do not resolve (${gaps.join(", ")}, each would fail as an opaque module error once the suite runs).`,
    `Provision with: ${PROVISION}`,
    `If that command fails partway, check that the npm cache directory exists (a missing cache dir fails with ENOENT on mkdir) and that package-lock.json matches package.json, then re-run.`,
  ].join("\n");
  assert(line.includes(state) && line.includes(PROVISION) && line.includes(gaps.join(", ")), `installRefusal is the line test-parallel prints before it refuses to run; the covering tests match on the node_modules state, the provision command, and the unresolved names, and a line missing one would hand the operator a refusal that names nothing actionable`);
  return line;
}