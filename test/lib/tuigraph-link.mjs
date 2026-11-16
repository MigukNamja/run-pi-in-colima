import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

const entry = pathToFileURL(process.argv[2]).href;
const modules = new Map();

function namesFor(src) {
  const map = new Map();
  const add = (spec, name) => {
    const set = map.get(spec) ?? new Set();
    set.add(name);
    map.set(spec, set);
  };
  for (const m of src.matchAll(/import\s+(?:([\w$]+)\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*["']([^"']+)["']/g)) {
    const [, def, named, spec] = m;
    if (def) add(spec, "default");
    for (const part of (named ?? "").split(",")) {
      const name = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/).pop();
      if (name) add(spec, name);
    }
  }
  for (const m of src.matchAll(/export\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)) {
    for (const part of m[1].split(",")) {
      const name = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/).pop();
      if (name) add(m[2], name);
    }
  }
  return map;
}

function moduleFor(url) {
  if (modules.has(url)) return modules.get(url);
  if (url.startsWith("node:") || !url.startsWith("file:")) {
    return new vm.SyntheticModule([], () => {}, { identifier: url });
  }
  const path = fileURLToPath(url);
  const raw = readFileSync(path, "utf8");
  const code = path.endsWith(".mts") ? stripTypeScriptTypes(raw, { mode: "strip" }) : raw;
  const mod = new vm.SourceTextModule(code, { identifier: url });
  mod.requested = namesFor(code);
  modules.set(url, mod);
  return mod;
}

const linker = (specifier, referencing) => {
  if (specifier.startsWith(".") || specifier.startsWith("/")) {
    return moduleFor(new URL(specifier, referencing.identifier).href);
  }
  const names = referencing.requested?.get(specifier) ?? [];
  return new vm.SyntheticModule([...names], () => {}, { identifier: specifier });
};

const root = moduleFor(entry);
await root.link(linker);
console.log(`linked ${modules.size} modules from ${entry}`);
