import { existsSync, openSync, readSync, closeSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ELF_MAGIC = "7f454c46";

function isElf(path) {
  let fd;
  try {
    fd = openSync(path, "r");
    const head = Buffer.alloc(4);
    return readSync(fd, head, 0, 4, 0) === 4 && head.toString("hex") === ELF_MAGIC;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function pinnedVersion(root, platform) {
  try {
    const pkg = JSON.parse(readFileSync(join(root, "node_modules", "esbuild", "package.json"), "utf8"));
    const pin = String(pkg.optionalDependencies?.[`@esbuild/${platform}`] ?? "");
    return /^\d+\.\d+\.\d+$/.test(pin) ? pin : null;
  } catch {
    return null;
  }
}

export function treeContainerBinary(root, platform, exists = existsSync, elf = isElf) {
  if (!root || !platform) return null;
  const version = pinnedVersion(root, platform);
  const candidates = [
    version ? join(root, ".sandcastle", "esbuild-cache", version, platform, "bin", "esbuild") : null,
    join(root, "node_modules", "@esbuild", platform, "bin", "esbuild"),
  ];
  return candidates.find((path) => path && exists(path) && elf(path)) ?? null;
}
