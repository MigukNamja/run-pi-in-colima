import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { buildFixture, deriveOwner, runAfkSlicePhase, stockInit } from "./regenfixture.mjs";
import { MODEL } from "./afkslicemain.mjs";
import { syntheticCatalog } from "./modelcatalog.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const SC_CLI = join(ROOT, "node_modules", "@ai-hero", "sandcastle", "dist", "main.js");
const TUI_GOLDEN = join(ROOT, "harness", "fixtures", "templates", "tui.mts.golden");

let memo = null;

function renderMain(dir) {
  assert(typeof dir === "string" && dir.length > 0, `renderMain rendered the slice phase's main.mts into ${JSON.stringify(dir)}, and the copy targets that directory's .sandcastle — an empty value writes the entry into the harness working directory and every assertion about the rendered entry then reads this tree's own file`);
  const fixtureDir = mkdtempSync(join(tmpdir(), "entry-main-"));
  const fixture = buildFixture(fixtureDir);
  const modelsSrc = join(fixtureDir, "models.json");
  writeFileSync(modelsSrc, JSON.stringify(syntheticCatalog(), null, 2) + "\n");
  const initSc = stockInit({ initDir: fixture.initDir, scCli: SC_CLI, template: "blank", tracker: "github-issues", model: MODEL, env: fixture.env });
  const owner = deriveOwner({ providerKeys: join(ROOT, "bin", "lib", "providerkeys.sh"), modelsSrc, model: MODEL });
  runAfkSlicePhase({
    repo: fixture.repo, initSc, initDir: fixture.initDir, slicePath: join(ROOT, "bin", "lib", "slice", "afkslice.sh"), scriptDir: join(ROOT, "bin"),
    model: MODEL, thinking: "medium", imageAfk: "sandcastle:run-pi-in-colima-afk", tracker: "github-issues",
    env: fixture.env, modelRef: owner.modelRef, keys: owner.keys,
  });
  copyFileSync(join(fixture.repo, ".sandcastle", "main.mts"), join(dir, ".sandcastle", "main.mts"));
  assert(existsSync(join(dir, ".sandcastle", "main.mts")), `renderMain copied the phase's main.mts into ${JSON.stringify(join(dir, ".sandcastle", "main.mts"))} and it is not there, and every suite reads the rendered entry from that path — a missing file makes each of them fail on the read rather than on the entry's contents`);
}

export function renderedEntryRoot() {
  assert(memo === null || typeof memo === "string", `renderedEntryRoot memoised ${JSON.stringify(memo)} from an earlier call, and every suite reads its rendered entry out of that directory — a cache holding anything but a path or nothing skips the render and reads a tree that was never built`);
  if (memo) return memo;
  const root = mkdtempSync(join(tmpdir(), "rendered-entry-"));
  const sc = join(root, ".sandcastle");
  mkdirSync(sc, { recursive: true });
  const tracked = spawnSync("git", ["ls-files", "-z", "--", ".sandcastle"], { cwd: ROOT, encoding: "utf8" }).stdout.split("\0").filter(Boolean);
  assert(tracked.length > 0, `renderedEntryRoot copied ${JSON.stringify(tracked.length)} tracked .sandcastle files into ${JSON.stringify(root)}, and a repository that tracks none leaves a rendered tree holding only the golden tui.mts — the suites would read an entry rendered without the configuration the phase reads`);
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
  assert(name?.length > 0, `renderedEntryPath resolved ${JSON.stringify(name)} inside the rendered .sandcastle directory, and join() with an empty name returns the directory itself — a caller reading it gets a directory listing where it expected an entry`);
  const path = join(renderedEntryRoot(), ".sandcastle", name);
  assert(existsSync(path), `renderedEntryPath resolved ${JSON.stringify(name)} to ${JSON.stringify(path)}, which is not there — the suites read the rendered entry from this path, so a missing file fails each of them on the read instead of on the entry's contents`);
  return path;
}

export function renderedEntryText(name) {
  assert(name?.length > 0, `renderedEntryText read ${JSON.stringify(name)} out of the rendered .sandcastle directory, and an empty name reads the directory itself — readFileSync throws EISDIR and the suite reports a read failure rather than the entry's text`);
  const text = readFileSync(renderedEntryPath(name), "utf8");
  assert(text.length > 0, `renderedEntryText read ${JSON.stringify(text.length)} bytes of ${JSON.stringify(name)} from the rendered entry, and an empty read satisfies every assertion a suite makes about what the entry does not contain — the run would pass a rendered entry that is not there`);
  return text;
}
