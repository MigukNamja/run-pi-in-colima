import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

const entry = pathToFileURL(process.argv[2]).href;
const modules = new Map();

function namesFor(src) {
  assert(typeof src === "string", `namesFor read the imports of ${JSON.stringify(src.slice(0, 40))}, and it scans that source with two regular expressions — a non-string carries no imports at all and the module links as if it asked for nothing`);
  const map = new Map();
  const add = (spec, name) => {
    assert(spec?.length > 0, `add recorded ${JSON.stringify(name)} as coming from ${JSON.stringify(spec)}, and the specifier is the key the linker resolves against the referencing module — an empty specifier resolves to the module's own URL and links the wrong file`);
    assert(name?.length > 0, `add recorded a binding from ${JSON.stringify(spec)} under the name ${JSON.stringify(name)}, and vm synthesises the module's exports from those names — an empty name asks for an export that no module has and the link fails on a name that was never written`);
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
  assert([...map.keys()].every((spec) => spec.length > 0), `namesFor read ${JSON.stringify(map.size)} import sources out of the module it was given, and the specifier is what linker matches a request against — an empty key would answer for a request the module never made`);
  return map;
}

function moduleFor(url) {
  assert(typeof url === "string" && url.length > 0, `moduleFor linked ${JSON.stringify(url)}, and every branch tests that value against the node: and file: prefixes — anything else links a module the vm cannot name`);
  if (modules.has(url)) return modules.get(url);
  if (url.startsWith("node:") || !url.startsWith("file:")) {
    return new vm.SyntheticModule([], () => {}, { identifier: url });
  }
  const path = fileURLToPath(url);
  const raw = readFileSync(path, "utf8");
  const code = path.endsWith(".mts") ? stripTypeScriptTypes(raw, { mode: "strip" }) : raw;
  const mod = new vm.SourceTextModule(code, { identifier: url });
  mod.requested = namesFor(code);
  assert(mod.requested instanceof Map, `moduleFor linked ${JSON.stringify(url)} and recorded ${JSON.stringify(mod.requested)} as the names it asks for, and the linker reads that value to synthesise the exports of a bare specifier — anything else answers every request with no names and the link fails on a binding that was imported`);
  modules.set(url, mod);
  return mod;
}

const linker = (specifier, referencing) => {
  assert(typeof specifier === "string" && specifier.length > 0, `the linker was asked to resolve ${JSON.stringify(specifier)} for ${JSON.stringify(referencing?.identifier)}, and it decides between a relative module and a bare one by the first character — an empty specifier resolves against the referencing module's own directory and links a file nobody imported`);
  assert(referencing !== null && typeof referencing === "object", `the linker was asked to resolve ${JSON.stringify(specifier)} for ${JSON.stringify(referencing)}, and it reads the referencing module's identifier to resolve a relative specifier — anything else throws inside the link rather than naming the module that asked`);
  if (specifier.startsWith(".") || specifier.startsWith("/")) {
    return moduleFor(new URL(specifier, referencing.identifier).href);
  }
  const names = referencing.requested?.get(specifier) ?? [];
  return new vm.SyntheticModule([...names], () => {}, { identifier: specifier });
};

const root = moduleFor(entry);
await root.link(linker);
console.log(`linked ${modules.size} modules from ${entry}`);
