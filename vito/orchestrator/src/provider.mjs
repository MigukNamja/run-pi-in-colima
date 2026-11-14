import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, resolve } from "node:path";
import readline from "node:readline";
import { createBindMountSandboxProvider } from "@ai-hero/sandcastle";
import { defaultImageName } from "@ai-hero/sandcastle/sandboxes/docker";

export const SANDBOX_HOMEDIR = "/home/agent";
export const SANDBOX_REPO_DIR = "/home/agent/workspace";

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

function expandTilde(p, homeDirPath) {
  const home = homeDirPath ?? homedir();
  if (p === "~") return home;
  if (p.startsWith("~/") || p.startsWith("~\\")) return home + "/" + p.slice(2);
  return p;
}

function resolveHostPath(hostPath) {
  const expanded = expandTilde(hostPath);
  return isAbsolute(expanded) ? expanded : resolve(process.cwd(), expanded);
}

function resolveSandboxPath(sandboxPath, sandboxHomedir) {
  const hasTilde = sandboxPath === "~" || sandboxPath.startsWith("~/") || sandboxPath.startsWith("~\\");
  if (hasTilde && sandboxHomedir === undefined) {
    throw new Error(`sandboxPath "${sandboxPath}" contains a tilde but the provider has no sandboxHomedir set`);
  }
  const expanded = hasTilde ? expandTilde(sandboxPath, sandboxHomedir) : sandboxPath;
  return isAbsolute(expanded) ? expanded : resolve(SANDBOX_REPO_DIR, expanded);
}

export function resolveUserMounts(mounts, sandboxHomedir = SANDBOX_HOMEDIR) {
  return mounts.map((m) => {
    const resolvedHostPath = resolveHostPath(m.hostPath);
    if (!existsSync(resolvedHostPath)) {
      throw new Error(
        `Mount hostPath does not exist: ${m.hostPath}` +
          (m.hostPath !== resolvedHostPath ? ` (resolved to ${resolvedHostPath})` : ""),
      );
    }
    return {
      hostPath: resolvedHostPath,
      sandboxPath: resolveSandboxPath(m.sandboxPath, sandboxHomedir),
      ...(m.readonly ? { readonly: true } : {}),
    };
  });
}

export function processFileMountParents(mounts, sandboxHomedir = SANDBOX_HOMEDIR, statFn = statSync) {
  const parentDirs = new Set();
  for (const mount of mounts) {
    let isFile;
    try {
      isFile = statFn(mount.hostPath).isFile();
    } catch {
      continue;
    }
    if (!isFile) continue;
    const parentDir = dirname(mount.sandboxPath);
    if (parentDir === sandboxHomedir) continue;
    if (!parentDir.startsWith(sandboxHomedir + "/")) {
      throw new Error(
        `Cannot mount file to '${mount.sandboxPath}': parent directory '${parentDir}' is outside the sandbox home directory ('${sandboxHomedir}'). Mount the parent directory instead, or rebuild the image with '${parentDir}' pre-created.`,
      );
    }
    parentDirs.add(parentDir);
  }
  return [...parentDirs];
}

function formatVolumeMount(mount, selinuxLabel) {
  const base = `${mount.hostPath}:${mount.sandboxPath}`;
  const options = [mount.readonly ? "ro" : undefined, selinuxLabel || undefined]
    .filter((option) => option !== undefined)
    .join(",");
  return options ? `${base}:${options}` : base;
}

export function buildDockerRunArgs({
  containerName,
  labels,
  env,
  volumeMounts,
  workdir,
  user,
  network,
  groups,
  devices,
  cpus,
  selinuxLabel,
  imageName,
}) {
  const labelFlags = Object.entries(labels).flatMap(([k, v]) => ["--label", `${k}=${v}`]);
  const envFlags = Object.entries(env ?? {}).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  const volumeFlags = volumeMounts.flatMap((m) => ["-v", formatVolumeMount(m, selinuxLabel)]);
  const workdirFlags = workdir ? ["-w", workdir] : [];
  const userFlags = user ? ["--user", user] : [];
  const networks = network ? (Array.isArray(network) ? network : [network]) : [];
  const networkFlags = networks.flatMap((n) => ["--network", n]);
  const groupAddFlags = (groups ?? []).flatMap((g) => ["--group-add", String(g)]);
  const deviceFlags = (devices ?? []).flatMap((d) => ["--device", d]);
  const cpusFlags = cpus !== undefined ? ["--cpus", String(cpus)] : [];
  return [
    "run",
    "-d",
    "--name",
    containerName,
    ...labelFlags,
    ...envFlags,
    ...volumeFlags,
    ...workdirFlags,
    ...userFlags,
    ...networkFlags,
    ...groupAddFlags,
    ...deviceFlags,
    ...cpusFlags,
    imageName,
  ];
}

export function dockerExec(args) {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile("docker", args, { maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        rejectPromise(new Error(`docker ${args[0]} failed: ${stderr?.toString() || error.message}`));
      } else {
        resolvePromise(stdout.toString());
      }
    });
  });
}

async function checkImageUid(runDocker, imageName, expectedUid) {
  let stdout;
  try {
    stdout = await runDocker(["image", "inspect", imageName, "--format", "{{.Config.User}}"]);
  } catch {
    throw new Error(`Image '${imageName}' not found locally. Build it first with 'sandcastle docker build-image'.`);
  }
  const imageUser = (stdout ?? "").trim();
  if (!imageUser) return;
  const imageUid = parseInt(imageUser.split(":")[0], 10);
  if (Number.isNaN(imageUid)) return;
  if (imageUid !== expectedUid) {
    throw new Error(
      `UID mismatch: image '${imageName}' was built with UID ${imageUid}, but the expected UID is ${expectedUid}. ` +
        `Rebuild the image with 'sandcastle docker build-image', or pass containerUid: ${imageUid} to match the image.`,
    );
  }
}

const teardownCallbacks = new Set();
let listenersInstalled = false;

function runTeardowns() {
  for (const teardown of teardownCallbacks) {
    try {
      teardown();
    } catch {}
  }
}

function detachListeners() {
  if (!listenersInstalled) return;
  listenersInstalled = false;
  process.removeListener("exit", onProcessExit);
  process.removeListener("SIGINT", onProcessSignal);
  process.removeListener("SIGTERM", onProcessSignal);
}

function onProcessExit() {
  runTeardowns();
}

function onProcessSignal() {
  detachListeners();
  runTeardowns();
  process.exit(1);
}

export function registerShutdown(teardown, { signals = true } = {}) {
  teardownCallbacks.add(teardown);
  if (!listenersInstalled) {
    listenersInstalled = true;
    process.on("exit", onProcessExit);
    if (signals) {
      process.on("SIGINT", onProcessSignal);
      process.on("SIGTERM", onProcessSignal);
    }
  }
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    teardownCallbacks.delete(teardown);
    if (teardownCallbacks.size === 0) detachListeners();
  };
}

function execArgs(containerName, command, opts) {
  const effectiveCommand = opts.sudo ? `sudo ${command}` : command;
  const args = ["exec"];
  if (opts.stdin !== undefined) args.push("-i");
  if (opts.cwd) args.push("-w", opts.cwd);
  args.push(containerName, "sh", "-c", effectiveCommand);
  return args;
}

function execWithLines(proc, opts, maxOutputTailChars, resolvePromise) {
  const onLine = opts.onLine;
  const stdoutTail = [];
  let stdoutTailChars = 0;
  const stderrChunks = [];
  const pushTail = (line) => {
    stdoutTail.push(line);
    stdoutTailChars += line.length + 1;
    while (stdoutTailChars > maxOutputTailChars && stdoutTail.length > 1) {
      stdoutTailChars -= stdoutTail.shift().length + 1;
    }
  };
  readline.createInterface({ input: proc.stdout }).on("line", (line) => {
    pushTail(line);
    onLine(line);
  });
  proc.stderr.on("data", (chunk) => stderrChunks.push(chunk.toString()));
  proc.on("close", (code) => {
    resolvePromise({ stdout: stdoutTail.join("\n"), stderr: stderrChunks.join(""), exitCode: code ?? 0 });
  });
}

function execWithChunks(proc, resolvePromise) {
  const stdoutChunks = [];
  const stderrChunks = [];
  proc.stdout.on("data", (chunk) => stdoutChunks.push(chunk.toString()));
  proc.stderr.on("data", (chunk) => stderrChunks.push(chunk.toString()));
  proc.on("close", (code) => {
    resolvePromise({ stdout: stdoutChunks.join(""), stderr: stderrChunks.join(""), exitCode: code ?? 0 });
  });
}

function interactiveExecIn(containerName, spawnImpl) {
  return (args, opts) => {
    return new Promise((resolvePromise, rejectPromise) => {
      const dockerArgs = ["exec"];
      if ("isTTY" in opts.stdin && opts.stdin.isTTY) dockerArgs.push("-it");
      else dockerArgs.push("-i");
      if (opts.cwd) dockerArgs.push("-w", opts.cwd);
      dockerArgs.push(containerName, ...args);
      const proc = spawnImpl("docker", dockerArgs, { stdio: [opts.stdin, opts.stdout, opts.stderr] });
      proc.on("error", (error) => rejectPromise(new Error(`docker exec failed: ${error.message}`)));
      proc.on("close", (code) => resolvePromise({ exitCode: code ?? 0 }));
    });
  };
}

function copyFileInThrough(containerName, runDocker) {
  return (hostPath, sandboxPath) =>
    runDocker(["cp", hostPath, `${containerName}:${sandboxPath}`]).then(
      () => undefined,
      (error) => {
        throw new Error(`docker cp (in) failed: ${error.message}`);
      },
    );
}

function copyFileOutThrough(containerName, runDocker) {
  return (sandboxPath, hostPath) =>
    runDocker(["cp", `${containerName}:${sandboxPath}`, hostPath]).then(
      () => undefined,
      (error) => {
        throw new Error(`docker cp (out) failed: ${error.message}`);
      },
    );
}

function closeContainer(containerName, runDocker, unregisterShutdown) {
  return async () => {
    unregisterShutdown();
    for (const args of [["stop", containerName], ["rm", containerName]]) {
      try {
        await runDocker(args);
      } catch {}
    }
  };
}

function makeHandle({ containerName, worktreePath, spawnImpl, maxOutputTailChars, unregisterShutdown, runDocker }) {
  const exec = (command, opts = {}) => {
    const args = execArgs(containerName, command, opts);
    return new Promise((resolvePromise, rejectPromise) => {
      const proc = spawnImpl("docker", args, {
        stdio: [opts.stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
      });
      proc.on("error", (error) => {
        rejectPromise(new Error(`docker exec failed: ${error.message}`));
      });
      if (opts.stdin !== undefined) {
        proc.stdin.write(opts.stdin);
        proc.stdin.end();
      }
      if (opts.onLine) execWithLines(proc, opts, maxOutputTailChars, resolvePromise);
      else execWithChunks(proc, resolvePromise);
    });
  };
  return {
    worktreePath,
    exec,
    interactiveExec: interactiveExecIn(containerName, spawnImpl),
    copyFileIn: copyFileInThrough(containerName, runDocker),
    copyFileOut: copyFileOutThrough(containerName, runDocker),
    close: closeContainer(containerName, runDocker, unregisterShutdown),
  };
}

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

async function createVitoContainer(ctx, createOptions) {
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
