import { execFileSync, spawn } from "node:child_process";
import { createBindMountSandboxProvider } from "@ai-hero/sandcastle";
import { createVitoContainer } from "./provider-create.mjs";
import { dockerExec } from "./provider-docker.mjs";
import { SANDBOX_HOMEDIR, processFileMountParents, resolveUserMounts } from "./provider-mounts.mjs";

export { buildDockerRunArgs } from "./provider-args.mjs";
export { dockerExec } from "./provider-docker.mjs";
export { SANDBOX_HOMEDIR, SANDBOX_REPO_DIR, processFileMountParents, resolveUserMounts } from "./provider-mounts.mjs";
export { registerShutdown } from "./provider-shutdown.mjs";

export function vitoLabels({ runId, task, createdAt }) {
  return {
    "vito.run-id": String(runId),
    "vito.task": String(task),
    "vito.created-at": String(createdAt),
  };
}

export function containerNameForRunId(runId) {
  return `vito-${runId}`;
}

export function vitoDocker(options = {}, deps = {}) {
  const runId = options.runId;
  if (!runId) throw new Error("vitoDocker requires a runId — container identity is creator-owned");
  const runDocker = deps.runDocker ?? dockerExec;
  const spawnImpl = deps.spawnImpl ?? spawn;
  const createdAt = options.createdAt ?? new Date().toISOString();
  const labels = vitoLabels({ runId, task: options.task ?? "", createdAt });
  const containerName = containerNameForRunId(runId);
  const stopSync = () => {
    try {
      execFileSync("docker", ["rm", "-f", containerName], { stdio: "ignore" });
    } catch {}
  };
  const userMounts = options.mounts ? resolveUserMounts(options.mounts, SANDBOX_HOMEDIR) : [];
  const parentDirsToCreate = processFileMountParents(userMounts, SANDBOX_HOMEDIR);
  const provider = createBindMountSandboxProvider({
    name: "vito-docker",
    env: options.env,
    sandboxHomedir: SANDBOX_HOMEDIR,
    create: (createOptions) =>
      createVitoContainer(
        {
          runId,
          containerName,
          labels,
          options,
          deps: { runDocker, spawnImpl, stopSync },
          userMounts,
          parentDirsToCreate,
        },
        createOptions,
      ),
  });
  const stop = async () => {
    try {
      await runDocker(["stop", containerName]);
    } catch {}
  };
  return { provider, containerName, labels, stop, stopSync };
}
