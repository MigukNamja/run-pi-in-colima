import { existsSync } from "node:fs";
import { join } from "node:path";
import { attachmentMounts } from "./attachments.mjs";
import { parseSpawnArgs, DEFAULT_IMAGE } from "./spawn-args.mjs";
import { DEFAULT_MODEL } from "./default-model.mjs";
import { vitoDocker } from "./provider.mjs";
import { startCredProxy } from "./proxy.mjs";

export function makeProviderFactory({ imageName, mounts, attachmentsDirFor = null, proxy, deps = {} }) {
  return ({ runId, task, createdAt, env }) =>
    vitoDocker(
      {
        runId,
        task,
        createdAt,
        imageName,
        mounts: [...mounts, ...attachmentMounts(attachmentsDirFor?.(runId))],
        noSignalHandlers: true,
        env: { ...env, ...(proxy?.env ?? {}) },
        network: proxy?.network,
      },
      deps,
    );
}

export function spawnArgsOrUsage(argv, err) {
  try {
    return parseSpawnArgs(argv, {
      model: process.env.VITO_MODEL || DEFAULT_MODEL,
      image: process.env.VITO_IMAGE || DEFAULT_IMAGE,
      useProxy: true,
    });
  } catch (e) {
    err.write(`${e?.message ?? e}\n`);
    return null;
  }
}

export function modelsJsonPath(repoRoot) {
  return join(repoRoot, ".sandcastle", "models.json");
}

export function missingModelsConfig(modelsJson, err) {
  if (existsSync(modelsJson)) return false;
  err.write(
    `ERROR: ${modelsJson} missing — run bin/init-repo.sh to provision (it copies your host provider config into the repo).\n`,
  );
  return true;
}

export function configMounts(repoRoot) {
  const mounts = [
    { hostPath: modelsJsonPath(repoRoot), sandboxPath: "/home/agent/.sandcastle-config/models.json", readonly: true },
  ];
  const advisorJson = join(repoRoot, ".sandcastle", "advisor.json");
  if (existsSync(advisorJson)) {
    mounts.push({ hostPath: advisorJson, sandboxPath: "/home/agent/.sandcastle-config/advisor.json", readonly: true });
  }
  return mounts;
}

export async function startProxyIfRequested(args, deps) {
  if (!args.useProxy) return null;
  return (deps.startProxy ?? startCredProxy)({ storeDir: deps.storeDir, noSignalHandlers: true });
}
