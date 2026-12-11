import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const PROVISION_SCRIPT = "bin/lib/worktreeprovision.sh";
const PROVISION = `bash ${PROVISION_SCRIPT}`;

export function directDependencies(root) {
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  } catch {
    return [];
  }
  return Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) });
}

export function installGaps(root) {
  return directDependencies(root).filter((dep) => !existsSync(join(root, "node_modules", dep, "package.json")));
}

export function provisionInstall(root) {
  if (existsSync(join(root, "node_modules"))) return false;
  if (!existsSync(join(root, PROVISION_SCRIPT))) return false;
  const stdio = ["ignore", process.stderr.fd, process.stderr.fd];
  return spawnSync("bash", [PROVISION_SCRIPT], { cwd: root, stdio }).status === 0;
}

export function installRefusal(root) {
  const deps = directDependencies(root);
  if (deps.length === 0) return null;
  const gaps = installGaps(root);
  if (gaps.length === 0) return null;
  const state = existsSync(join(root, "node_modules")) ? "incomplete" : "absent";
  return [
    `test-parallel: refusing to run — node_modules is ${state}: ${gaps.length} of ${deps.length} direct dependencies do not resolve (${gaps.join(", ")}, each would fail as an opaque module error once the suite runs).`,
    `Provision with: ${PROVISION}`,
    `If that command fails partway, check that the npm cache directory exists (a missing cache dir fails with ENOENT on mkdir) and that package-lock.json matches package.json, then re-run.`,
  ].join("\n");
}
