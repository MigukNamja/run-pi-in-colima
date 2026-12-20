/**
 * Seam: guards/launcherregistrations.test.mjs — the launcher-side bin/lib
 * registrations, cross-checked (#2226). The source graph of bin/afk.sh and
 * bin/tui.sh derives the modules and lib trees a provisioned launcher sandbox
 * must carry (a `|| warn` source is optional and never joins the set); every
 * derived file must appear in all three registries — SHIPMANIFEST_ENTRIES in
 * shipmanifest.sh (with the count errtrap.test.mjs pins), the LIB_FILES and
 * LIB_TREES pair in launcherfixture.mjs, and the LAUNCHER_MODULES and tree
 * pair in gitleakspin-launchers.mjs. A new launcher module that misses one
 * registration fails here with the missing registration named, instead of
 * passing every gate until an unrelated suite trips.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const read = (p) => readFileSync(resolve(ROOT, p), "utf8");

function sourceEdges(file) {
  const lines = read(file).split("\n");
  const edges = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*source\s+(.*)$/.exec(lines[i]);
    if (!m) continue;
    let rest = m[1];
    let j = i;
    while (rest.trimEnd().endsWith("\\")) {
      j += 1;
      rest = rest.trimEnd().slice(0, -1) + " " + (lines[j] ?? "");
    }
    const tm = /^([^|]*?)(?:\s*\|\||\s+2>|$)/.exec(rest);
    const target = (tm ? tm[1] : "").trim();
    if (!target) continue;
    edges.push({ target, optional: rest.includes("|| warn") });
  }
  return edges;
}

function resolveTarget(file, raw) {
  if (raw.startsWith("bin/")) return raw;
  const segs = raw.replace(/["']/g, "").split("/").filter((s) => !/[$()*{}]/.test(s));
  if (segs.length === 0) return null;
  return normalize(join(dirname(file), ...segs));
}

function deriveLauncherSet() {
  const files = new Set();
  const modules = new Set();
  const trees = new Set();
  const queue = ["bin/afk.sh", "bin/tui.sh"];
  const seen = new Set(queue);
  while (queue.length > 0) {
    const file = queue.shift();
    for (const { target, optional } of sourceEdges(file)) {
      if (optional) continue;
      const resolved = resolveTarget(file, target);
      if (!resolved || !resolved.startsWith("bin/lib/")) continue;
      files.add(resolved);
      if (resolved.endsWith(".sh") && !seen.has(resolved)) {
        seen.add(resolved);
        queue.push(resolved);
      }
      const libRel = resolved.slice("bin/lib/".length);
      if (/^(image\/)?[^/]+\.sh$/.test(libRel)) {
        modules.add(libRel.replace(/\.sh$/, ""));
      } else {
        const parts = libRel.split("/");
        trees.add(parts[0] === "image" ? `image/${parts[1]}` : parts[0]);
      }
    }
  }
  return { files, modules, trees };
}

const quotedList = (text, re) => {
  const m = re.exec(text);
  assert.ok(m, `the registry pattern ${re} must match the file`);
  return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
};

const fixtureSrc = read("bin/lib/test/launcherfixture.mjs");
const gitleakspinSrc = read("bin/lib/test/gitleakspin-launchers.mjs");
const LIB_FILES = quotedList(fixtureSrc, /const LIB_FILES = \[([^\]]*)\]/);
const LIB_TREES = quotedList(fixtureSrc, /const LIB_TREES = \[([^\]]*)\]/);
const LAUNCHER_MODULES = quotedList(gitleakspinSrc, /const LAUNCHER_MODULES = \[([^\]]*)\]/);
const GITLEAKSPIN_TREES = quotedList(gitleakspinSrc, /for \(const lib of \[([^\]]*)\]\)/);
const MANIFEST = quotedList(read("bin/lib/slice/shipmanifest.sh"), /^SHIPMANIFEST_ENTRIES=\(([^]*?)^\)$/m);
const ERRTRAP_PINNED = Number(/assert\.equal\(entries\.length, (\d+)/.exec(read("bin/lib/test/errtrap.test.mjs"))[1]);

const { files: REQUIRED_FILES, modules: REQUIRED_MODULES, trees: REQUIRED_TREES } = deriveLauncherSet();

test("#2226 the derivation sees the launcher surface — a parser that found nothing would pass every subset claim vacuously", () => {
  assert.ok(REQUIRED_MODULES.size >= 15, `the launcher source graph must derive at least 15 modules, found ${REQUIRED_MODULES.size}: ${[...REQUIRED_MODULES].sort().join(", ")}`);
  assert.ok(REQUIRED_TREES.size >= 3, `the launcher source graph must derive at least 3 lib trees, found ${REQUIRED_TREES.size}: ${[...REQUIRED_TREES].sort().join(", ")}`);
  for (const anchor of ["verdicts", "launcherlib", "boundedrun", "platform"]) {
    assert.ok(REQUIRED_MODULES.has(anchor), `the derivation must see ${anchor} — it is sourced unconditionally somewhere in the launcher graph; a parser that drops it would pass the subset claims vacuously`);
  }
});

test("#2226 every module the launchers require is registered in the launcher fixture (LIB_FILES + LIB_TREES)", () => {
  const missingModules = [...REQUIRED_MODULES].filter((m) => !LIB_FILES.includes(m)).sort();
  const missingTrees = [...REQUIRED_TREES].filter((t) => !LIB_TREES.includes(t)).sort();
  assert.deepEqual(
    missingModules.concat(missingTrees),
    [],
    `missing from LIB_FILES/LIB_TREES in bin/lib/test/launcherfixture.mjs: ${missingModules.map((m) => m + " (LIB_FILES)").concat(missingTrees.map((t) => t + " (LIB_TREES)")).join(", ")} — the launcher sandbox would launch without a module the launchers hard-fail on`,
  );
});

test("#2226 every module the launchers require is registered in the gitleakspin launcher fixture (LAUNCHER_MODULES + trees)", () => {
  const missingModules = [...REQUIRED_MODULES].filter((m) => !LAUNCHER_MODULES.includes(m)).sort();
  const missingTrees = [...REQUIRED_TREES].filter((t) => !GITLEAKSPIN_TREES.includes(t)).sort();
  assert.deepEqual(
    missingModules.concat(missingTrees),
    [],
    `missing from LAUNCHER_MODULES/trees in bin/lib/test/gitleakspin-launchers.mjs: ${missingModules.map((m) => m + " (LAUNCHER_MODULES)").concat(missingTrees.map((t) => t + " (trees)")).join(", ")} — the launcher sandbox would launch without a module the launchers hard-fail on`,
  );
});

test("#2226 every file the launchers require is shipped — SHIPMANIFEST_ENTRIES carries it", () => {
  const missing = [...REQUIRED_FILES].filter((f) => !MANIFEST.includes(f)).sort();
  assert.deepEqual(
    missing,
    [],
    `missing from SHIPMANIFEST_ENTRIES in bin/lib/slice/shipmanifest.sh: ${missing.join(", ")} — the installer would never ship a module the launchers hard-fail on; after adding it, bump the pinned count in bin/lib/test/errtrap.test.mjs`,
  );
});

test("#2226 the shipped-set count pinned in errtrap.test.mjs equals the manifest's real length", () => {
  assert.equal(
    ERRTRAP_PINNED,
    MANIFEST.length,
    `errtrap.test.mjs pins ${ERRTRAP_PINNED} but SHIPMANIFEST_ENTRIES lists ${MANIFEST.length} — a manifest row added without bumping the pin (or vice versa) silently undercounts the shipped set`,
  );
});

test("#2226 no registered module is stale — every LIB_FILES/LAUNCHER_MODULES entry still exists on disk", () => {
  const stale = [
    ...LIB_FILES.filter((m) => !existsSync(resolve(ROOT, "bin", "lib", `${m}.sh`))),
    ...LAUNCHER_MODULES.filter((m) => !existsSync(resolve(ROOT, "bin", "lib", `${m}.sh`))),
  ].sort();
  assert.deepEqual(stale, [], `registered but absent from bin/lib: ${stale.join(", ")} — a rename must update the registration in the same change`);
});

test("#2248 both launchers source the launch prelude with the shipped guard and carry no notice block of their own", () => {
  const surfaces = ["bin/afk.sh", "bin/tui.sh", "bin/lib/slice/tpl/afk.sh.tpl", "bin/lib/slice/tpl/tui.sh.tpl"];
  for (const file of surfaces) {
    const src = read(file);
    assert.match(src, /source bin\/lib\/launcherprelude\.sh 2>\/dev\/null/, `${file} must source the shared launch prelude with the shipped guard`);
    const calls = src.match(/^launcher_notices (colored|plain)$/gm) || [];
    assert.equal(calls.length, 1, `${file} must call launcher_notices exactly once — the notices are one step, not a per-launcher block`);
    for (const sym of ["advisorstage_", "gitleakspin_notice", "gitleakspin_refresh", "zanitynotice"]) {
      assert.ok(!src.includes(sym), `${file} must not reference ${sym} directly — the notice block lives once in bin/lib/launcherprelude.sh`);
    }
  }
});
