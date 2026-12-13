import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeBinary } from "./fakebinary.mjs";
import { ROOT } from "./compatenv.mjs";

export function containerPlatform() {
  const esbuild = JSON.parse(readFileSync(join(ROOT, "node_modules", "esbuild", "package.json"), "utf8"));
  const plat = `linux-${process.arch}`;
  assert(plat.startsWith("linux-"), `containerPlatform named ${JSON.stringify(plat)} as the platform the container's esbuild binary must be, and a name that is not a linux platform links a binary the container cannot execute — the build inside fails on exec format rather than on the code`);
  assert(esbuild.optionalDependencies?.[`@esbuild/${plat}`]?.length > 0, `containerPlatform read ${JSON.stringify(esbuild.optionalDependencies?.[`@esbuild/${plat}`])} as the version esbuild names for ${JSON.stringify(plat)}, and the cache path is built from that version — an empty version points the stub at a cache directory that was never populated`);
  return { plat, version: esbuild.optionalDependencies?.[`@esbuild/${plat}`] ?? "" };
}

export function linkNodeModules(dst) {
  assert(typeof dst === "string" && dst.length > 0, `linkNodeModules linked this tree's dependencies into ${JSON.stringify(dst)}, and an empty destination links them beside the process instead of into the fixture — the container would resolve dependencies out of the host tree and the run would test a different install than the one it pinned`);
  const src = join(ROOT, "node_modules");
  const plat = `${process.platform}-${process.arch}`;
  const box = containerPlatform();
  mkdirSync(join(dst, "@esbuild"), { recursive: true });
  for (const entry of readdirSync(src)) {
    if (entry === "@esbuild") continue;
    symlinkSync(join(src, entry), join(dst, entry));
  }
  const linked = new Set();
  for (const entry of readdirSync(join(src, "@esbuild"))) {
    symlinkSync(join(src, "@esbuild", entry), join(dst, "@esbuild", entry));
    linked.add(entry);
  }
  if (!linked.has(plat)) mkdirSync(join(dst, "@esbuild", plat), { recursive: true });
  if (!linked.has(box.plat)) stubPlatformPackage(join(dst, "@esbuild", box.plat), box.plat, box.version);
  assert(existsSync(join(dst, "@esbuild", box.plat)), `linkNodeModules built ${JSON.stringify(join(dst, "@esbuild", box.plat))} for the container's platform and it is not there, and esbuild resolves its binary through that package — the build would fail on a missing optional dependency rather than on the code the run is measuring`);
}

export function stubPlatformPackage(dir, plat, version) {
  assert(typeof plat === "string" && plat.length > 0, `stubPlatformPackage built the ${JSON.stringify(plat)} package into ${JSON.stringify(dir)}, and the name is what esbuild looks for and part of the cache path — an empty name builds a package no resolver asks for`);
  assert(typeof version === "string" && version.length > 0, `stubPlatformPackage built @esbuild/${plat} at version ${JSON.stringify(version)}, and the real binary is read from .sandcastle/esbuild-cache/<version>/<plat> — an empty version reads a cache directory that does not exist and silently ships a fake binary`);
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name: `@esbuild/${plat}`, version }, null, 2)}\n`);
  const real = join(ROOT, ".sandcastle", "esbuild-cache", version, plat, "bin", "esbuild");
  writeFileSync(join(dir, "bin", "esbuild"), existsSync(real) ? readFileSync(real) : fakeBinary(plat), { mode: 0o755 });
}
