/**
 * Service-folder family kit — the real-tree surface cache and the README
 * Interface-section readers (ADR-0031).
 *
 * `serviceSurfaces()` derives every shipped folder's surface once per
 * process; the section readers pin the contract prose to the derived
 * demands and fail naming what moved.
 */

import assert from "node:assert/strict";

import { readdirSync, readFileSync } from "node:fs";

import { join } from "node:path";

import { repoFiles } from "./lib/repofiles.mjs";

import { ROOT, GUIDE, INTERFACE_SECTION, modules, serviceFolders } from "./servicefolder-helpers.mjs";

import { deriveFolderSurfaces } from "./servicefolder-derivekit.mjs";

function realTree() {
  const paths = repoFiles([], ROOT);
  const cache = new Map();
  return {
    paths,
    read(path) {
      if (!cache.has(path)) {
        try {
          cache.set(path, readFileSync(join(ROOT, path), "utf8"));
        } catch {
          cache.set(path, "");
        }
      }
      return cache.get(path);
    },
  };
}

let serviceSurfacesCache = null;

export function serviceSurfaces() {
  if (!serviceSurfacesCache) {
    const folderDefs = serviceFolders().map((name) => ({ name, srcFiles: readdirSync(join(ROOT, name, "src")) }));
    serviceSurfacesCache = deriveFolderSurfaces(realTree(), folderDefs, new Set(modules()));
  }
  return serviceSurfacesCache;
}

export function interfaceSectionOf(readmeText, folder) {
  const start = readmeText.indexOf(INTERFACE_SECTION);
  assert.ok(start !== -1, `${folder}/README.md has no ${INTERFACE_SECTION} section (ADR-0031)`);
  const next = readmeText.indexOf("\n## ", start + 1);
  return readmeText.slice(start, next === -1 ? undefined : next);
}

export function assertInterfaceCovers(folder, sectionText, demands, rationale) {
  for (const demand of demands) {
    assert.ok(
      sectionText.includes(demand.name),
      `${folder}/README.md's ${INTERFACE_SECTION} section does not name "${demand.name}" — derived from ${demand.module}: ${demand.via}. ${rationale}`,
    );
  }
}

export const SYMBOL_DEMAND_RATIONALE = "every symbol an outside consumer imports is the folder's public surface (ADR-0031) — name it in the contract, or shrink the consumer set";
export const CLI_DEMAND_RATIONALE = "a renamed or dropped subcommand or flag must be renamed in the contract too (ADR-0031)";
