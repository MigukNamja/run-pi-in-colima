import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeBinary } from "./fakebinary.mjs";
import { ROOT } from "./compatenv.mjs";

export function containerPlatform() {
  const esbuild = JSON.parse(readFileSync(join(ROOT, "node_modules", "esbuild", "package.json"), "utf8"));
  const plat = `linux-${process.arch}`;
  return { plat, version: esbuild.optionalDependencies?.[`@esbuild/${plat}`] ?? "" };
}

export function linkNodeModules(dst) {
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
}

export function stubPlatformPackage(dir, plat, version) {
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name: `@esbuild/${plat}`, version }, null, 2)}\n`);
  const real = join(ROOT, ".sandcastle", "esbuild-cache", version, plat, "bin", "esbuild");
  writeFileSync(join(dir, "bin", "esbuild"), existsSync(real) ? readFileSync(real) : fakeBinary(plat), { mode: 0o755 });
}
