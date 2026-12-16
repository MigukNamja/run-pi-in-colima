/**
 * Service-folder family — the README Interface section vs the derived
 * surface.
 *
 * The Interface section is the contract: it must name every module file the
 * folder ships, every symbol an outside consumer imports and every
 * case-token subcommand and usage-line flag of a shipped CLI, and the
 * derived surface must never come back empty.
 */

import { test } from "node:test";

import assert from "node:assert/strict";

import { sectionUnder } from "../harness/lib/docnorm.mjs";
import { readAllFiles } from "../harness/lib/readall.mjs";

import { ROOT, GUIDE, INTERFACE_SECTION, modules } from "./servicefolder-helpers.mjs";

import {
  serviceSurfaces,
  assertInterfaceCovers,
  SYMBOL_DEMAND_RATIONALE,
  CLI_DEMAND_RATIONALE,
} from "./servicefolder-surfacekit.mjs";

test("the Interface section names every module file under src/ — the inventory spine covers rendered templates too, because the glob is src/* and never src/*.mjs (tui-run's only source is the rendered tui.mts.tpl)", () => {
  const surfaces = serviceSurfaces();
  const readmes = readAllFiles(ROOT, [...surfaces.keys()].map((f) => `${f}/README.md`));
  for (const surface of surfaces.values()) {
    const section = sectionUnder(readmes.get(`${surface.name}/README.md`).toString("utf8"), INTERFACE_SECTION, `${surface.name}/README.md`);
    for (const srcFile of surface.srcFiles) {
      assert.ok(
        section.includes(srcFile),
        `${surface.name}/README.md's ${INTERFACE_SECTION} section does not name ${surface.name}/src/${srcFile} — the section is the folder's inventory spine: every module file the folder ships is named, whatever its extension (a src/*.mjs glob would have missed the rendered template). Recipe: ${GUIDE}`,
      );
    }
  }
});

test("every public entry point the mechanical derivation finds is named in the Interface section — the derivation reads static imports in tracked .mts/.ts/.mjs sources and .tpl render templates, import lines a render script prints as heredoc text, and bash dynamic-import property reads where the importing file names exactly one shipped module; it attributes a re-exported symbol to the module that declares it and fails loudly on a consumer reference it cannot classify", () => {
  const surfaces = serviceSurfaces();
  const readmes = readAllFiles(ROOT, [...surfaces.keys()].map((f) => `${f}/README.md`));
  for (const surface of surfaces.values()) {
    const section = sectionUnder(readmes.get(`${surface.name}/README.md`).toString("utf8"), INTERFACE_SECTION, `${surface.name}/README.md`);
    const demands = [...surface.symbolDemands].map(([name, d]) => ({ name, module: d.module, via: `imported by ${[...d.via].sort().join(", ")}` }));
    assertInterfaceCovers(surface.name, section, demands, SYMBOL_DEMAND_RATIONALE);
  }
});

test("every case-token subcommand and usage-line flag of a shipped CLI module is named in the Interface section", () => {
  const surfaces = serviceSurfaces();
  const readmes = readAllFiles(ROOT, [...surfaces.keys()].map((f) => `${f}/README.md`));
  for (const surface of surfaces.values()) {
    const section = sectionUnder(readmes.get(`${surface.name}/README.md`).toString("utf8"), INTERFACE_SECTION, `${surface.name}/README.md`);
    assertInterfaceCovers(surface.name, section, surface.cliDemands, CLI_DEMAND_RATIONALE);
  }
});

test("the derived interface surface is non-empty for every folder — zero consumed modules, zero derived symbols and no shipped CLI is exactly what a renamed-away source looks like, and the guard must refuse it instead of passing green", () => {
  for (const surface of serviceSurfaces().values()) {
    assert.ok(
      surface.srcFiles.length >= 1,
      `${surface.name}/src/ matches zero files — the inventory glob is src/*, never src/*.mjs, and a folder whose sources the glob cannot see is a vacuous contract`,
    );
    const derived = new Set([...surface.consumedModules, ...surface.symbolDemands.keys(), ...surface.cliDemands.map((c) => c.name)]);
    assert.ok(
      derived.size >= 1,
      `${surface.name}'s derived interface surface is empty — no file outside ${surface.name}/ consumes any of its modules, nothing imports its symbols, and no module dispatches a CLI; a folder with nothing to name either lost its sources to a rename or never had a reason to be a folder`,
    );
  }
});
