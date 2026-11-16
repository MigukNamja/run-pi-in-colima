/**
 * Service-folder family — the ship manifest's folder contracts (ADR-0024).
 *
 * `test/servicefolder.test.mjs`, the owner suite, judges the manifest's own
 * promise: every service folder it names exists, owns its sources and
 * suites, carries the README contract — and the relocation recipe stays
 * reachable from the guard that enforces it. Topic siblings:
 *
 * - hostonly — the host-only folder contracts (ADR-0031/0034)
 * - twins — the rendered-copy byte-identity suite (ADR-0028/0030)
 * - interface — the README Interface section vs the derived surface (ADR-0031)
 * - derivefixtures — the derivation's classification rules, on synthetic trees
 *
 * Kits: helpers (manifest plumbing), lexkit (import lexing), derivekit
 * (surface derivation), surfacekit (real-tree cache + section readers).
 */

import { test } from "node:test";

import assert from "node:assert/strict";

import { readFileSync } from "node:fs";

import { join } from "node:path";

import { readAllFiles } from "./lib/readall.mjs";

import {
  ROOT,
  GUIDE,
  INTERFACE_SECTION,
  CONTRACT_SECTIONS,
  modules,
  moduleFolders,
  serviceFolders,
  trackedSuites,
  existAll,
} from "./servicefolder-helpers.mjs";

test("every service folder named by the ship manifest exists, owns its sources and suites, and carries the README contract", () => {
  const folders = serviceFolders();
  const byModule = moduleFolders(modules());
  assert.ok(
    folders.length >= 1,
    `a service folder exists only once shipmanifest_service_source names it (ADR-0024). Mapping read: ${[...byModule].map(([m, f]) => `${m} -> ${f}`).join(", ")}. Recipe: ${GUIDE}`,
  );
  const existing = existAll(folders.flatMap((f) => [f, `${f}/README.md`, `${f}/src`, `${f}/test`]));
  const readmes = readAllFiles(ROOT, folders.map((f) => `${f}/README.md`));
  const suitesByFolder = trackedSuites(folders);
  for (const folder of folders) {
    assert.ok(existing.has(folder), `${folder} is named by shipmanifest_service_source but does not exist — the mapping and the tree disagree`);
    const readme = `${folder}/README.md`;
    assert.ok(
      existing.has(readme),
      `${readme} is the service contract (#361's format) — a folder of sources without one is a directory, not a domain. Recipe: ${GUIDE}`,
    );
    const text = readmes.get(readme).toString("utf8");
    for (const section of CONTRACT_SECTIONS) {
      assert.ok(
        text.includes(section),
        `${readme} is missing the "${section}" section — the contract shape is five sections (what crosses the seam, the interface, the invariants, the error modes, the index; ADR-0031 added Interface between the seam and the invariants). Recipe: ${GUIDE}`,
      );
    }
    const positions = CONTRACT_SECTIONS.map((section) => text.indexOf(section));
    assert.ok(
      positions[0] < positions[1] && positions[1] < positions[2],
      `${readme} carries ${INTERFACE_SECTION} outside its ruled place between "## What crosses the seam" and "## Invariants" (ADR-0031: what the seam carries, then what the folder's code offers, then the invariants)`,
    );
    for (const sub of ["src", "test"]) {
      assert.ok(
        existing.has(`${folder}/${sub}`),
        `${folder}/${sub}/ is missing — every service folder separates its sources (src/) from its suites (test/) (ADR-0028). Recipe: ${GUIDE}`,
      );
    }
    const suites = suitesByFolder.get(folder);
    assert.ok(
      suites.length >= 1,
      `${folder}/test/ holds no tracked *.test.mjs — a service's suites move with its sources into test/ (ADR-0028); a suite that stays elsewhere is the navigation this whole pattern exists to remove`,
    );
  }
});

test("the relocation recipe is reachable from the guard that enforces it", () => {
  const guide = readFileSync(join(ROOT, GUIDE), "utf8");
  assert.match(guide, /ADR-0024/, "the guide names the decision it mechanizes");
  for (const step of ["shipmanifest_afk_source", "package.json", ".sandcastle", "README", "src/", "test/"]) {
    assert.ok(guide.includes(step), `${GUIDE} must mention ${step} — a guide that omits a step sends the next move back to re-deriving it from a closed ticket`);
  }
});
