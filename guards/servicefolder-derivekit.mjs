/**
 * Service-folder family kit — the surface derivation.
 *
 * From the real (or synthetic) repo tree it derives each service folder's
 * public surface: consumed modules, demanded symbols and CLI tokens.
 * `deriveFolderSurfaces` is pure over its inputs — the fixtures feed it
 * synthetic trees, the suites feed it `realTree` from the surfacekit.
 */

import assert from "node:assert/strict";

import { dirname } from "node:path";

import {
  stripTpl,
  DERIVED_DOC_EXTENSIONS,
  moduleReferenceRe,
  classifyConsumer,
  resolveSpecifier,
  locallyDeclared,
  reExportedFrom,
} from "./servicefolder-lexkit.mjs";

function newSurface(folderDef) {
  assert(typeof folderDef.name === "string", `a service folder is named by its manifest entry, got ${typeof folderDef.name}`);
  assert(Array.isArray(folderDef.srcFiles), `a service folder's sources arrive as a list of file names, got ${typeof folderDef.srcFiles} for ${folderDef.name}`);
  const srcFiles = [...folderDef.srcFiles].sort();
  return { name: folderDef.name, srcFiles, moduleNames: srcFiles.map(stripTpl), consumedModules: new Set(), symbolDemands: new Map(), cliDemands: [] };
}

function isCandidatePath(path, folder, renderedNames) {
  assert(typeof path === "string", `a candidate path is read off the tree's listing, got ${typeof path}; the listing supplies each one, so pass an entry of the tree's paths rather than a split path or an index`);
  assert(renderedNames instanceof Set, `the rendered copies arrive as a set of names, got ${typeof renderedNames}; the caller hands this set in, so pass the Set it holds — an empty one where the tree has no rendered copies`);
  if (path.startsWith(`${folder}/`)) return false;
  if (path.startsWith(".sandcastle/") && (renderedNames.has(path.slice(".sandcastle/".length)) || path.startsWith(".sandcastle/.pi/"))) return false;
  if (path.startsWith("harness/fixtures/")) return false;
  const base = path.split("/").pop();
  const stem = base.endsWith(".tpl") ? base.slice(0, -4) : base;
  const ext = stem.includes(".") ? stem.split(".").pop() : "";
  return ext !== "" && !DERIVED_DOC_EXTENSIONS.has(ext);
}

function referenceReMap(surfaces) {
  assert(surfaces instanceof Map, `the reference map is built from the derived surfaces, got ${typeof surfaces}; the derivation builds this Map, so pass the surfaces it returns rather than a list of folder definitions`);
  const reByModule = new Map();
  let seen = 0;
  for (const surface of surfaces.values()) {
    for (const module of surface.moduleNames) {
      seen += 1;
      if (!reByModule.has(module)) reByModule.set(module, moduleReferenceRe(module));
    }
  }
  assert(reByModule.size <= seen, `the reference map holds at most one entry per module name, ${reByModule.size} entries for ${seen} module names seen; one count walks every name and the other is keyed by it, so re-derive the surfaces from the tree if the two separate`);
  return reByModule;
}

function referencedModulesOf(text, module, reByModule) {
  assert(typeof text === "string", `the references were read from one file's text, got ${typeof text}`);
  assert(reByModule instanceof Map, `the references are resolved against the module map, got ${typeof reByModule}`);
  const referenced = new Set([module]);
  for (const [otherModule, otherRe] of reByModule) {
    if (otherModule !== module && otherRe.test(text)) referenced.add(otherModule);
  }
  return referenced;
}

function consumersOf(ctx, surface, module) {
  const { tree, reByModule, renderedNames } = ctx;
  assert(typeof tree.read === "function", `every consumer's text is read through the tree, got ${typeof tree.read}`);
  assert(reByModule instanceof Map, `the consumers of ${module} are matched through the module map, got ${typeof reByModule}`);
  const consumers = [];
  for (const path of tree.paths) {
    if (!isCandidatePath(path, surface.name, renderedNames)) continue;
    const text = tree.read(path);
    if (!reByModule.get(module).test(text)) continue;
    const referencedModules = referencedModulesOf(text, module, reByModule);
    consumers.push({ path, ...classifyConsumer(path, text, module, referencedModules) });
  }
  return consumers;
}

function ownerFolderLookup(surfaces) {
  assert(surfaces instanceof Map, `the owner lookup is built from the derived surfaces, got ${typeof surfaces}; the lookup keys each surface by its own name, so pass the derived surfaces Map the derivation returns`);
  const prefixes = [...surfaces.values()].map((surface) => [`${surface.name}/src/`, surface]);
  assert(prefixes.length === surfaces.size, `every derived surface owns one src prefix, ${prefixes.length} of ${surfaces.size}; one prefix is built per surface, so re-derive the surfaces from the tree if the two counts differ`);
  return (sourcePath) => {
    const hit = prefixes.find(([prefix]) => sourcePath.startsWith(prefix));
    return hit ? hit[1] : null;
  };
}

function declaringSurfaceOf(moduleText, modulePath, symbol, ownerOf) {
  assert(typeof moduleText === "string", `the declaration search reads one module's text, got ${typeof moduleText} for ${modulePath}; the tree supplies that text, so pass what the tree reads back for the path rather than the path itself`);
  assert(typeof ownerOf === "function", `the declaring surface is attributed through the owner lookup, got ${typeof ownerOf}; the owner lookup answers a source path with its surface, so pass the lookup function the derivation built`);
  if (locallyDeclared(moduleText, symbol)) return null;
  const from = reExportedFrom(moduleText, symbol);
  if (!from) return null;
  const declarer = resolveSpecifier(dirname(modulePath), from);
  const owner = ownerOf(declarer);
  return owner ? { surface: owner, module: declarer.split("/").pop() } : null;
}

function attributeSymbol({ surface, module, moduleText, modulePath, symbol, consumerPath, ownerOf }) {
  const declared = declaringSurfaceOf(moduleText, modulePath, symbol, ownerOf) ?? { surface, module };
  const { symbolDemands } = declared.surface;
  assert(symbolDemands instanceof Map, `the demand for ${symbol} lands in its owning surface's map, got ${typeof symbolDemands}; every derived surface carries a Map of its own, so pass a surface the derivation built rather than a bare definition`);
  assert(typeof consumerPath === "string", `the demand for ${symbol} is sourced to a consumer file, got ${typeof consumerPath}; the demand records where it was seen, so pass the tree's path for that consumer file`);
  let demand = symbolDemands.get(symbol);
  if (!demand) {
    demand = { module: declared.module, via: new Set() };
    symbolDemands.set(symbol, demand);
  }
  demand.via.add(consumerPath);
}

function cliDemandsOf(modulePath, srcFile, text) {
  assert(typeof text === "string", `the CLI demands were read from one module's text, got ${typeof text} for ${modulePath}`);
  assert(typeof srcFile === "string", `every CLI demand is attributed to a source file, got ${typeof srcFile}`);
  const demands = [];
  if (!/process\.argv\[1\]/.test(text)) return demands;
  let line = 1;
  let scanned = 0;
  for (const m of text.matchAll(/\bcase\s+"([^"]+)"/g)) {
    let nl = text.indexOf("\n", scanned);
    while (nl !== -1 && nl < m.index) {
      line += 1;
      scanned = nl + 1;
      nl = text.indexOf("\n", scanned);
    }
    demands.push({ name: m[1], module: srcFile, via: `the case "${m[1]}" dispatcher line ${line} of ${modulePath}` });
  }
  const usage = text.match(/[Uu]sage:[^\n]*/);
  if (usage) {
    for (const m of usage[0].matchAll(/--([a-z][\w-]*)/g)) {
      demands.push({ name: `--${m[1]}`, module: srcFile, via: `the usage line of ${modulePath}` });
    }
  }
  return demands;
}

function deriveModuleSurfaces(ctx, surface, srcFile, module) {
  assert(typeof srcFile === "string", `the module surface is derived from one source file, got ${typeof srcFile} of ${surface.name}`);
  assert(typeof module === "string", `the module surface is named by its template-stripped file name, got ${typeof module} for ${srcFile}`);
  const modulePath = `${surface.name}/src/${srcFile}`;
  const moduleText = ctx.tree.read(modulePath);
  const consumers = consumersOf(ctx, surface, module);
  if (consumers.length) surface.consumedModules.add(srcFile);
  for (const consumer of consumers) {
    for (const symbol of consumer.symbols) {
      attributeSymbol({ surface, module, moduleText, modulePath, symbol, consumerPath: consumer.path, ownerOf: ctx.ownerOf });
    }
  }
  surface.cliDemands.push(...cliDemandsOf(modulePath, srcFile, moduleText));
}

export function deriveFolderSurfaces(tree, folderDefs, renderedNames) {
  assert(typeof tree.read === "function", `every folder's surface is derived from the tree's files, got ${typeof tree.read}`);
  assert(Array.isArray(folderDefs), `the derivation walks a list of folder definitions, got ${typeof folderDefs}`);
  const surfaces = new Map(folderDefs.map((f) => [f.name, newSurface(f)]));
  const ctx = { tree, reByModule: referenceReMap(surfaces), renderedNames, ownerOf: ownerFolderLookup(surfaces) };
  for (const surface of surfaces.values()) {
    for (let i = 0; i < surface.srcFiles.length; i++) {
      deriveModuleSurfaces(ctx, surface, surface.srcFiles[i], surface.moduleNames[i]);
    }
  }
  return surfaces;
}

export function syntheticSurfaces(files, folderDefs) {
  assert(files !== null && typeof files === "object", `the synthetic tree arrives as a map of path to text, got ${files === null ? "null" : typeof files}; the tree is read back by path, so pass an object keyed by repo-root-relative path to that file's text`);
  assert(Array.isArray(folderDefs), `the synthetic folders arrive as a list of definitions, got ${typeof folderDefs}; each definition names one folder and lists its sources, so pass an array of those definitions rather than a single one`);
  const surfaces = deriveFolderSurfaces({ paths: Object.keys(files), read: (p) => files[p] ?? "" }, folderDefs, new Set());
  assert(folderDefs.every((folderDef) => surfaces.has(folderDef.name)), `every synthetic folder comes back under its own name, got ${[...surfaces.keys()].join(", ")}; the derivation keys every surface by its definition's name, so pass the definitions it was given if a name is missing`);
  return surfaces;
}
