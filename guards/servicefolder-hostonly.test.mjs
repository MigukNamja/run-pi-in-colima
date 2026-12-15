/**
 * Service-folder family — the host-only folder contracts.
 *
 * Host-only folders are present in the tree, carry the same five-section
 * README contract, hold tracked suites and ship nowhere: installer-private,
 * never also a shipped service folder, never a rendered twin.
 */

import { test } from "node:test";

import assert from "node:assert/strict";

import { readAllFiles } from "../harness/lib/readall.mjs";
import { existAll } from "../harness/lib/existprobe.mjs";
import { trackedCountsUnder } from "../harness/lib/repofiles.mjs";

import { ROOT, GUIDE, INTERFACE_SECTION, CONTRACT_SECTIONS, ship, modules, hostOnlyFolders,

  serviceFolders, moduleFolders, trackedSuites, srcEntries }

  from "./servicefolder-helpers.mjs";

import { stripTpl } from "./servicefolder-lexkit.mjs";

test("every host-only folder named by the ship manifest exists with the folder shape, and is never also a shipped service folder — present in the tree, one kind only (a directory-scale gate relocates to its own folder once the category exists)", () => {
  const folders = hostOnlyFolders();
  assert.ok(
    folders.length >= 1,
    "the host-only declaration is exercised — comment-gate/ is the folder the category exists for (#422)",
  );
  const svcFolders = serviceFolders();
  const existing = existAll(ROOT, folders.flatMap((f) => [f, `${f}/README.md`, `${f}/src`, `${f}/test`]));
  for (const folder of folders) {
    assert.ok(existing.has(folder), `${folder} is declared host-only but does not exist — the manifest and the tree disagree`);
    assert.ok(
      !svcFolders.includes(folder),
      `${folder} is declared host-only yet shipmanifest_service_source also maps shipped modules to it — a folder is one kind, never both`,
    );
    const readme = `${folder}/README.md`;
    assert.ok(
      existing.has(readme),
      `${readme} is the folder contract — a host-only folder is census-pinned to the same five-section shape. Recipe: ${GUIDE}`,
    );
    for (const sub of ["src", "test"]) {
      assert.ok(
        existing.has(`${folder}/${sub}`),
        `${folder}/${sub}/ is missing — the folder shape is src/ + test/ + README.md. Recipe: ${GUIDE}`,
      );
    }
  }
});

test("every host-only README carries the five ruled contract sections, in their ruled order", () => {
  const folders = hostOnlyFolders();
  const readmes = readAllFiles(ROOT, folders.map((f) => `${f}/README.md`));
  for (const folder of folders) {
    const readme = `${folder}/README.md`;
    const text = readmes.get(readme).toString("utf8");
    for (const section of CONTRACT_SECTIONS) {
      assert.ok(
        text.includes(section),
        `${readme} is missing the "${section}" section — the contract shape is five sections. Recipe: ${GUIDE}`,
      );
    }
    const positions = CONTRACT_SECTIONS.map((section) => text.indexOf(section));
    assert.ok(
      positions[0] < positions[1] && positions[1] < positions[2],
      `${readme} carries ${INTERFACE_SECTION} outside its ruled place between "## What crosses the seam" and "## Invariants"`,
    );
  }
});

test("every host-only Interface section names the gate's modes, flags and exit codes — the interface is the contract", () => {
  const folders = hostOnlyFolders();
  const readmes = readAllFiles(ROOT, folders.map((f) => `${f}/README.md`));
  for (const folder of folders) {
    const readme = `${folder}/README.md`;
    const text = readmes.get(readme).toString("utf8");
    const iface = text.slice(text.indexOf(INTERFACE_SECTION), text.indexOf("\n## ", text.indexOf(INTERFACE_SECTION) + 1));
    const demands = folder === "scanners"
      ? ["--fail", "--soft", "--gate", "--check", "--base", "--json", "--rebaseline", "0", "1", "2"]
      : ["check", "fix", "scope", "--staged", "--base", "--json", "--dry-run", "--all", "0", "1", "2"];
    for (const demand of demands) {
      assert.ok(
        iface.includes(demand),
        `${readme}'s ${INTERFACE_SECTION} section does not name "${demand}" — the gate's modes, flags and exit codes are the contract's interface`,
      );
    }
  }
});

test("every host-only folder holds tracked suites — the folder's suites move with its sources", () => {
  const folders = hostOnlyFolders();
  const suitesByFolder = trackedSuites(folders);
  for (const folder of folders) {
    const suites = suitesByFolder.get(folder);
    assert.ok(
      suites.length >= 1,
      `${folder}/test/ holds no tracked *.test.mjs — the folder's suites move with its sources; a suite that stays elsewhere is the navigation this whole pattern exists to remove`,
    );
  }
});

test("a host-only folder is installer-private and ships nowhere: the payload mapping never maps a module to it, and the ship list never names it", () => {
  const folders = hostOnlyFolders();
  const allEntries = ship("shipmanifest_entries");
  const mods = modules();
  const folderByModule = moduleFolders(mods);
  for (const folder of folders) {
    for (const module of mods) {
      assert.notEqual(
        folderByModule.get(module),
        folder,
        `${module} maps to ${folder} through shipmanifest_service_source, but the folder is declared host-only — ships-nowhere means the payload mapping never names it`,
      );
    }
    for (const entry of allEntries) {
      assert.ok(
        !entry.startsWith(`${folder}/`),
        `SHIPMANIFEST_ENTRIES names ${entry} inside host-only folder ${folder} — installer-private means the ship list never touches it`,
      );
    }
  }
});

test("host-only src modules share no module name with a shipped module, and the payload census carries no rendered twin of them", () => {
  const folders = hostOnlyFolders();
  const shippedNames = new Set(modules().map(stripTpl));
  const mods = modules();
  const srcByFolder = srcEntries(folders);
  const twinCounts = trackedCountsUnder(
    folders.flatMap((f) => srcByFolder.get(f).map((name) => `.sandcastle/${stripTpl(name)}`)),
    ROOT,
  );
  for (const folder of folders) {
    for (const f of srcByFolder.get(folder)) {
      const name = stripTpl(f);
      assert.ok(
        !shippedNames.has(name),
        `${folder}/src/${f} shares its module name with a shipped module (${name}) — the payload census would read it as a rendered twin`,
      );
      assert.equal(
        twinCounts.get(`.sandcastle/${name}`),
        0,
        `${folder}/src/${name} must have no .sandcastle/ rendered twin — host-only means the payload tree never carries it`,
      );
    }
  }
});
