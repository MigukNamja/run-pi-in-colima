/**
 * Service-folder family kit — the real-tree surface cache and the README
 * Interface-section readers.
 *
 * `serviceSurfaces()` derives every shipped folder's surface once per
 * process; the section readers pin the contract prose to the derived
 * demands and fail naming what moved.
 */

import assert from "node:assert/strict";

import { readdirSync, readFileSync } from "node:fs";

import { join } from "node:path";

import { repoFiles } from "../harness/lib/repofiles.mjs";

import { ROOT, GUIDE, INTERFACE_SECTION, modules, serviceFolders } from "./servicefolder-helpers.mjs";

import { deriveFolderSurfaces } from "./servicefolder-derivekit.mjs";

function realTree() {
  const paths = repoFiles([], ROOT);
  assert(paths.length > 0, `realTree listed ${paths.length} tracked files, and the derivation walks that list to find every consumer of a shipped module — an empty listing derives an empty surface for every folder and the interface suite passes over nothing`);
  const cache = new Map();
  const tree = {
    paths,
    read(path) {
      assert(typeof path === "string", `the tree was asked to read ${JSON.stringify(path)} rather than a path, and join() coerces whatever arrives — a non-string reads a different file than the caller meant, or reads none, and the derivation caches an empty module under it`);
      assert(path.length > 0, `the tree was asked to read ${JSON.stringify(path)}, and join(ROOT, "") is the repo root — readFileSync throws on a directory, the catch below turns that into an empty string, and the derivation reads the whole tree as one empty file`);
      if (!cache.has(path)) {
        try {
          cache.set(path, readFileSync(join(ROOT, path), "utf8"));
        } catch {
          cache.set(path, "");
        }
      }
      const text = cache.get(path);
      assert(typeof text === "string", `the tree read ${JSON.stringify(path)} as ${typeof text} rather than text, and every consumer is matched by regex over this value — a non-string is coerced, and a byte-order-marked or binary read attributes references that are not there`);
      return text;
    },
  };
  assert(tree.read("package.json").length > 0, `realTree's reader came back empty for package.json, a tracked file at the repo root, so join(ROOT, path) is not resolving against the tree it was built from — every consumer's text is then empty and no module has any`);
  return tree;
}

let serviceSurfacesCache = null;

export function serviceSurfaces() {
  if (!serviceSurfacesCache) {
    const folderDefs = serviceFolders().map((name) => ({ name, srcFiles: readdirSync(join(ROOT, name, "src")) }));
    serviceSurfacesCache = deriveFolderSurfaces(realTree(), folderDefs, new Set(modules()));
  }
  assert(serviceSurfacesCache.size > 0, `serviceSurfaces derived no surface for any service folder, and the interface suite loops over the derived folders — an empty derivation checks nothing and reports green`);
  assert([...serviceSurfacesCache.values()].every((s) => s.srcFiles.length > 0), `serviceSurfaces derived ${JSON.stringify([...serviceSurfacesCache.values()].filter((s) => s.srcFiles.length === 0).map((s) => s.name))} with no sources, and the interface suite's inventory loop runs over srcFiles — a folder with no sources is checked for nothing while still counting as covered`);
  return serviceSurfacesCache;
}

export function interfaceSectionOf(readmeText, folder) {
  assert(typeof readmeText === "string" && readmeText.length > 0, `interfaceSectionOf was handed ${JSON.stringify(readmeText)} as ${folder}/README.md, and an empty text has no ${INTERFACE_SECTION} heading to find — the refusal below then reads as a README the folder never wrote`);
  assert(folder.length > 0, `interfaceSectionOf read a README as belonging to ${JSON.stringify(folder)}, and the folder is the only thing the refusal can name — a nameless failure points at no contract`);
  const start = readmeText.indexOf(INTERFACE_SECTION);
  assert.ok(start !== -1, `${folder}/README.md has no ${INTERFACE_SECTION} section`);
  const next = readmeText.indexOf("\n## ", start + 1);
  const section = readmeText.slice(start, next === -1 ? undefined : next);
  assert(section.trim().length > INTERFACE_SECTION.length, `${folder}/README.md's ${INTERFACE_SECTION} section is its heading and nothing else, and the coverage check below reads demands out of that text — an empty section fails every demand with a message that blames the prose instead of the empty contract`);
  return section;
}

export function assertInterfaceCovers(folder, sectionText, demands, rationale) {
  assert(typeof sectionText === "string" && sectionText.length > 0, `assertInterfaceCovers was handed ${JSON.stringify(sectionText)} as ${folder}/README.md's ${INTERFACE_SECTION} section, and an empty section satisfies no demand — every one of them fails with a message blaming the contract rather than the section that was never read`);
  assert(demands.every((d) => typeof d.name === "string" && d.name.length > 0), `assertInterfaceCovers was handed ${JSON.stringify(demands.filter((d) => typeof d.name !== "string" || d.name.length === 0))} as demands for ${folder}, and an unnamed demand is satisfied by every section because "" is a substring of any text — the derivation then checks nothing while reporting the contract covered`);
  for (const demand of demands) {
    assert.ok(
      sectionText.includes(demand.name),
      `${folder}/README.md's ${INTERFACE_SECTION} section does not name "${demand.name}" — derived from ${demand.module}: ${demand.via}. ${rationale}`,
    );
  }
  assert(demands.every((d) => sectionText.includes(d.name)), `assertInterfaceCovers walked ${demands.length} demands for ${folder} and one of them is not in the section it just checked, so the loop below and the check here disagree about what was covered`);
}

export const SYMBOL_DEMAND_RATIONALE = "every symbol an outside consumer imports is the folder's public surface — name it in the contract, or shrink the consumer set";
export const CLI_DEMAND_RATIONALE = "a renamed or dropped subcommand or flag must be renamed in the contract too";
