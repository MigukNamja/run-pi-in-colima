/**
 * Service-folder family kit — the surface derivation (ADR-0031).
 *
 * From the real (or synthetic) repo tree it derives each service folder's
 * public surface: consumed modules, demanded symbols and CLI tokens.
 * `deriveFolderSurfaces` is pure over its inputs — the fixtures feed it
 * synthetic trees, the suites feed it `realTree` from the surfacekit.
 */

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
  const srcFiles = [...folderDef.srcFiles].sort();
  return { name: folderDef.name, srcFiles, moduleNames: srcFiles.map(stripTpl), consumedModules: new Set(), symbolDemands: new Map(), cliDemands: [] };
}

function isCandidatePath(path, folder, renderedNames) {
  if (path.startsWith(`${folder}/`)) return false;
  if (path.startsWith(".sandcastle/") && (renderedNames.has(path.slice(".sandcastle/".length)) || path.startsWith(".sandcastle/.pi/"))) return false;
  if (path.startsWith("test/fixtures/")) return false;
  const base = path.split("/").pop();
  const stem = base.endsWith(".tpl") ? base.slice(0, -4) : base;
  const ext = stem.includes(".") ? stem.split(".").pop() : "";
  return ext !== "" && !DERIVED_DOC_EXTENSIONS.has(ext);
}

function referenceReMap(surfaces) {
  const reByModule = new Map();
  for (const surface of surfaces.values()) {
    for (const module of surface.moduleNames) {
      if (!reByModule.has(module)) reByModule.set(module, moduleReferenceRe(module));
    }
  }
  return reByModule;
}

function referencedModulesOf(text, module, reByModule) {
  const referenced = new Set([module]);
  for (const [otherModule, otherRe] of reByModule) {
    if (otherModule !== module && otherRe.test(text)) referenced.add(otherModule);
  }
  return referenced;
}

function consumersOf(tree, surface, module, reByModule, renderedNames) {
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
  const prefixes = [...surfaces.values()].map((surface) => [`${surface.name}/src/`, surface]);
  return (sourcePath) => {
    const hit = prefixes.find(([prefix]) => sourcePath.startsWith(prefix));
    return hit ? hit[1] : null;
  };
}

function declaringSurfaceOf(moduleText, modulePath, symbol, ownerOf) {
  if (locallyDeclared(moduleText, symbol)) return null;
  const from = reExportedFrom(moduleText, symbol);
  if (!from) return null;
  const declarer = resolveSpecifier(dirname(modulePath), from);
  const owner = ownerOf(declarer);
  return owner ? { surface: owner, module: declarer.split("/").pop() } : null;
}

function attributeSymbol({ surface, module, moduleText, modulePath, symbol, consumerPath, ownerOf }) {
  const declared = declaringSurfaceOf(moduleText, modulePath, symbol, ownerOf) ?? { surface, module };
  if (!declared.surface.symbolDemands.has(symbol)) declared.surface.symbolDemands.set(symbol, { module: declared.module, via: new Set() });
  declared.surface.symbolDemands.get(symbol).via.add(consumerPath);
}

function cliDemandsOf(modulePath, srcFile, text) {
  const demands = [];
  if (!/process\.argv\[1\]/.test(text)) return demands;
  for (const m of text.matchAll(/\bcase\s+"([^"]+)"/g)) {
    const line = text.slice(0, m.index).split("\n").length;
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
  const modulePath = `${surface.name}/src/${srcFile}`;
  const moduleText = ctx.tree.read(modulePath);
  const consumers = consumersOf(ctx.tree, surface, module, ctx.reByModule, ctx.renderedNames);
  if (consumers.length) surface.consumedModules.add(srcFile);
  for (const consumer of consumers) {
    for (const symbol of consumer.symbols) {
      attributeSymbol({ surface, module, moduleText, modulePath, symbol, consumerPath: consumer.path, ownerOf: ctx.ownerOf });
    }
  }
  surface.cliDemands.push(...cliDemandsOf(modulePath, srcFile, moduleText));
}

export function deriveFolderSurfaces(tree, folderDefs, renderedNames) {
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
  return deriveFolderSurfaces({ paths: Object.keys(files), read: (p) => files[p] ?? "" }, folderDefs, new Set());
}
