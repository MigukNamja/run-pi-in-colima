import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, resolve } from "node:path";

export const SANDBOX_HOMEDIR = "/home/agent";
export const SANDBOX_REPO_DIR = "/home/agent/workspace";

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
