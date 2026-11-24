import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { buildFixture, deriveOwner, runAfkSlicePhase, stockInit } from "./regenfixture.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const SC_CLI = join(ROOT, "node_modules", "@ai-hero", "sandcastle", "dist", "main.js");
const MODELS_SRC = join(ROOT, "harness", "fixtures", "models.json");
const TUI_GOLDEN = join(ROOT, "harness", "fixtures", "templates", "tui.mts.golden");

let memo = null;

function renderMain(dir) {
  const fixtureDir = mkdtempSync(join(tmpdir(), "entry-main-"));
  const fixture = buildFixture(fixtureDir);
  const initSc = stockInit({ initDir: fixture.initDir, scCli: SC_CLI, template: "blank", tracker: "github-issues", model: "glm-5.3-flash", env: fixture.env });
  const owner = deriveOwner({ providerKeys: join(ROOT, "bin", "lib", "providerkeys.sh"), modelsSrc: MODELS_SRC, model: "glm-5.3-flash" });
  runAfkSlicePhase({
    repo: fixture.repo, initSc, initDir: fixture.initDir, slicePath: join(ROOT, "bin", "lib", "slice", "afkslice.sh"), scriptDir: join(ROOT, "bin"),
    model: "glm-5.3-flash", thinking: "medium", imageAfk: "sandcastle:run-pi-in-colima-afk", tracker: "github-issues",
    env: fixture.env, modelRef: owner.modelRef, keys: owner.keys,
  });
  copyFileSync(join(fixture.repo, ".sandcastle", "main.mts"), join(dir, ".sandcastle", "main.mts"));
}

export function renderedEntryRoot() {
  if (memo) return memo;
  const root = mkdtempSync(join(tmpdir(), "rendered-entry-"));
  const sc = join(root, ".sandcastle");
  mkdirSync(sc, { recursive: true });
  const tracked = spawnSync("git", ["ls-files", "-z", "--", ".sandcastle"], { cwd: ROOT, encoding: "utf8" }).stdout.split("\0").filter(Boolean);
  for (const rel of tracked) {
    if (/^\.sandcastle\/\.env/.test(rel) || /^\.sandcastle\/(main|tui)\.mts$/.test(rel)) continue;
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    copyFileSync(join(ROOT, rel), join(root, rel));
  }
  writeFileSync(join(sc, "tui.mts"), readFileSync(TUI_GOLDEN));
  renderMain(root);
  memo = root;
  return memo;
}

export function renderedEntryPath(name) {
  return join(renderedEntryRoot(), ".sandcastle", name);
}

export function renderedEntryText(name) {
  return readFileSync(renderedEntryPath(name), "utf8");
}
