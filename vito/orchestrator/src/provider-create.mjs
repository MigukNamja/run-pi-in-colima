import { defaultImageName } from "@ai-hero/sandcastle/sandboxes/docker";
import { buildDockerRunArgs } from "./provider-args.mjs";
import { checkImageUid } from "./provider-docker.mjs";
import { makeHandle } from "./provider-exec.mjs";
import { SANDBOX_HOMEDIR, SANDBOX_REPO_DIR } from "./provider-mounts.mjs";
import { registerShutdown } from "./provider-shutdown.mjs";

function vitoIdentity(options, hostRepoPath) {
  return {
    imageName: options.imageName ?? defaultImageName(hostRepoPath),
    uid: options.containerUid ?? process.getuid?.() ?? 1000,
    gid: options.containerGid ?? process.getgid?.() ?? 1000,
  };
}

async function createVitoContainerRun(runDocker, ctx, opts, createOptions, identity, volumeMounts, worktreePath) {
  await runDocker(
    buildDockerRunArgs({
      containerName: ctx.containerName,
      labels: ctx.labels,
      env: { ...createOptions.env, HOME: SANDBOX_HOMEDIR },
      volumeMounts,
      workdir: worktreePath,
      user: `${identity.uid}:${identity.gid}`,
      network: opts.network,
      groups: opts.groups,
      devices: opts.devices,
      cpus: opts.cpus,
      selinuxLabel: opts.selinuxLabel ?? "z",
      imageName: identity.imageName,
    }),
  );
}

async function createParentDirs(runDocker, containerName, dirs, uid, gid) {
  for (const dir of dirs) {
    await runDocker([
      "exec",
      "--user",
      "0:0",
      containerName,
      "sh",
      "-c",
      `mkdir -p "$1" && chown "$2" "$1"`,
      "sh",
      dir,
      `${uid}:${gid}`,
    ]);
  }
}

export async function createVitoContainer(ctx, createOptions) {
  const { containerName, options, deps, userMounts } = ctx;
  const runDocker = deps.runDocker;
  const identity = vitoIdentity(options, createOptions.hostRepoPath);
  const worktreePath =
    createOptions.mounts.find((m) => m.hostPath === createOptions.worktreePath)?.sandboxPath ?? SANDBOX_REPO_DIR;
  const volumeMounts = [...createOptions.mounts, ...userMounts].map((m) => ({
    hostPath: m.hostPath,
    sandboxPath: m.sandboxPath,
    readonly: m.readonly,
  }));
  await checkImageUid(runDocker, identity.imageName, identity.uid);

  const existing = await runDocker(["ps", "-a", "--filter", `name=^${containerName}$`, "--format", "{{.Names}}"]);
  if (existing.trim() === containerName) {
    throw new Error(
      `Container '${containerName}' already exists — the run id owns this name and a stale container must be ` +
        `swept first (docker rm -f ${containerName}). The label vito.run-id=${ctx.runId} is the identity of record, not the name.`,
    );
  }

  await createVitoContainerRun(runDocker, ctx, options, createOptions, identity, volumeMounts, worktreePath);
  await createParentDirs(runDocker, containerName, ctx.parentDirsToCreate, identity.uid, identity.gid);

  const unregisterShutdown = registerShutdown(deps.stopSync, { signals: !options.noSignalHandlers });
  return makeHandle({
    containerName,
    worktreePath,
    spawnImpl: deps.spawnImpl,
    maxOutputTailChars: options.maxOutputTailChars ?? 65536,
    unregisterShutdown,
    runDocker,
  });
}
