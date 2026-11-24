import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { hardeningFlags, STEP_HOME, STEP_WORKDIR } from "./runner-args.mjs";
import { assertMountsSafe } from "./runner-mountguard.mjs";

export const CHECKS = [
  { name: "test", argv: ["npm", "test"] },
  { name: "gate", argv: ["npm", "run", "gate"] },
];

const CLONE_ARGS = ["clone", "--quiet", "--local", "--no-hardlinks", "--template="];

export function checkRunArgs({ runId, check, image, cloneDir, uid, gid, nodeModules, hostOnlyPaths = [] }) {
  const mounts = [{ hostPath: cloneDir, sandboxPath: STEP_WORKDIR }, ...(nodeModules ? [{ hostPath: nodeModules, sandboxPath: `${STEP_WORKDIR}/node_modules`, readonly: true }] : [])];
  assertMountsSafe(mounts, hostOnlyPaths);
  const [bin, ...rest] = check.argv;
  return [
    "run", "--rm", "--name", `vito-check-${runId}-${check.name}`, "--label", `vito.run-id=${runId}`, "--label", "vito.role=check",
    "--network", "none", ...hardeningFlags({ uid, gid }), "-w", STEP_WORKDIR, "-e", `HOME=${STEP_HOME}`,
    ...mounts.flatMap((m) => ["-v", `${m.hostPath}:${m.sandboxPath}${m.readonly ? ":ro" : ""}`]),
    "--entrypoint", bin, image, ...rest,
  ];
}

const realGit = (args) => execFileSync("git", args, { stdio: "ignore" });
const realDocker = (args) => spawnSync("docker", args, { stdio: "inherit" }).status ?? 1;

export function runChecks({ runId, source, ref, workRoot, image, uid, gid, nodeModules, hostOnlyPaths, git = realGit, docker = realDocker, checks = CHECKS }) {
  return checks.map((check) => {
    const dir = mkdtempSync(join(workRoot, `check-${check.name}-`));
    const cloneDir = join(dir, "clone");
    try {
      git([...CLONE_ARGS, source, cloneDir]);
      git(["-C", cloneDir, "checkout", "--quiet", "--detach", ref]);
      const code = docker(checkRunArgs({ runId, check, image, cloneDir, uid, gid, nodeModules, hostOnlyPaths }));
      return { name: check.name, code, ok: code === 0 };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
