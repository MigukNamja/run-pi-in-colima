import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ROOT, SHIPMANIFEST } from "../../harness/lib/afkslicefixture.mjs";
import { EXPECTED_MAIN } from "../../harness/lib/afkslicemain.mjs";

const MODULE = resolve(ROOT, "bin", "lib", "slice", "afkslice.sh");

function moduleShipHarness(repoDir, tail = []) {
  const script = [
    "set -euo pipefail",
    `cd ${JSON.stringify(repoDir)}`,
    'die() { printf "%s\\n" "ERROR: $*" >&2; exit 9; }',
    'info() { :; }',
    `SCRIPT_DIR=${JSON.stringify(resolve(ROOT, "bin"))}`,
    `source ${JSON.stringify(MODULE)}`,
    "printf '%s\\n' 'import { startupGuard } from \"./afklock.mjs\";' 'import { runQueue } from \"./afkqueue.mjs\";' > .sandcastle/main.mts",
    ...tail,
  ].join("\n");
  return spawnSync("bash", ["-c", script], { encoding: "utf8" });
}

test("#218 T1: destination closure — the ship step lands the shipped modules from their authority-named sources and the verify passes; a missing module dies naming it (T3)", () => {
  const repo = mkdtempSync(join(tmpdir(), "afkslice-ship-"));
  try {
    mkdirSync(join(repo, ".sandcastle"), { recursive: true });
    const r = moduleShipHarness(repo, ["afkslice_ship_modules", "afkslice_verify_main_imports"]);
    assert.equal(r.status, 0, `ship + verify must pass on a fresh-provision shape: ${r.stderr}`);
    const SOURCE_ROOT = { "afklock.mjs": "afk-run/src", "afksync.mjs": "afk-run/src", "afkqueue.mjs": "afk-run/src", "humanonlymounts.mjs": "afk-run/src", "humanonlydenial.mjs": "afk-run/src", "sessionrecord.mjs": "afk-run/src", "watchdogcapture.mjs": "afk-run/src", "watchdog-sample.mjs": "afk-run/src", "watchdogproc.mjs": "afk-run/src", "watchdogtree.mjs": "afk-run/src", "watchdogevidence.mjs": "afk-run/src", "watchdogreport.mjs": "afk-run/src", "proxylifecycle/proxylifecycle.mjs": "credential-proxy/src", "forwards.mjs": "credential-proxy/src" };
    for (const mod of ["afklock.mjs", "afksync.mjs", "afkqueue.mjs", "proxylifecycle/proxylifecycle.mjs", "forwards.mjs"]) {
      assert.ok(
        readFileSync(join(repo, ".sandcastle", mod)).equals(readFileSync(resolve(ROOT, SOURCE_ROOT[mod] ?? ".sandcastle", mod))),
        `the ship step must land .sandcastle/${mod} as the installer checkout's source bytes`,
      );
    }
    rmSync(join(repo, ".sandcastle", "afkqueue.mjs"));
    const r2 = moduleShipHarness(repo, ["afkslice_verify_main_imports"]);
    assert.equal(r2.status, 9, "the verify must die on an unresolvable import");
    assert.match(r2.stderr, /\.sandcastle\/afkqueue\.mjs is missing/, "the refusal names the missing file");
    assert.match(r2.stderr, /re-run bin\/init-repo\.sh/, "the refusal names the repair");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#2173 the ship step lands the one definition and forwards it at every service-folder seam", () => {
  const repo = mkdtempSync(join(tmpdir(), "afkslice-shared-"));
  try {
    mkdirSync(join(repo, ".sandcastle"), { recursive: true });
    const r = moduleShipHarness(repo, ["afkslice_ship_modules"]);
    assert.equal(r.status, 0, `the ship step must pass on a fresh-provision shape: ${r.stderr}`);
    const shared = readFileSync(resolve(ROOT, "afk-run", "src", "signalpolicy.mjs"));
    assert.ok(
      readFileSync(join(repo, ".sandcastle", "signalpolicy.mjs")).equals(shared),
      ".sandcastle/signalpolicy.mjs must land as afk-run/src/signalpolicy.mjs's bytes — it is the one definition",
    );
    assert.equal(
      readFileSync(join(repo, ".sandcastle", "proxylifecycle", "proxylifecycle-signalpolicy.mjs"), "utf8"),
      `export * from "../signalpolicy.mjs";\n`,
      ".sandcastle/proxylifecycle/proxylifecycle-signalpolicy.mjs must land as a re-export of the shipped definition, never a second copy of it",
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#218 T2: the golden main.mts's relative-import set ⊆ the ship step's source list", () => {
  const rows = readFileSync(resolve(SHIPMANIFEST, "..", "shipmanifest-routes.tsv"), "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => line.split("\t"));
  assert.ok(rows.length > 0, "the ship manifest's owner table (bin/lib/slice/shipmanifest-routes.tsv — module, service root, family, group — per #2286/#2290) must carry rows — the ship step's source list is empty without them");
  const shipped = rows.filter((row) => row[2].includes("a")).map((row) => row[0]);
  const importLines = EXPECTED_MAIN.split("\n").filter((l) => /^\s*(import|export)\s/.test(l) || /from\s+["']/.test(l));
  const imports = [...importLines.join("\n").matchAll(/["'](\.\.?\/[^"']+)['"]/g)].map((m) => m[1].replace(/^\.\//, ""));
  assert.ok(imports.length > 0, "the golden main.mts must carry relative imports (the wiring's) — otherwise this test is vacuous");
  for (const imp of imports) {
    assert.ok(
      shipped.includes(imp),
      `the wiring imports ./${imp} but the ship step's source list lacks it — add its row to the routes table bin/lib/slice/shipmanifest-routes.tsv (the #218 class: an import with no writer reaches a run)`,
    );
  }
});

test("#218 T5: the tracked modules export the symbols the wiring imports (wiring ↔ module lockstep)", () => {
  const slice = readFileSync(resolve(ROOT, "bin", "lib", "slice", "afkslicelib", "wiring.sh"), "utf8");
  const cases = [
    { mod: "afklock.mjs", src: readFileSync(resolve(ROOT, "afk-run", "src", "afklock.mjs"), "utf8"), symbols: ["startupGuard"] },
    { mod: "afkqueue.mjs", src: readFileSync(resolve(ROOT, "afk-run", "src", "afkqueue.mjs"), "utf8"), symbols: ["runQueue"] },
    { mod: "humanonlymounts.mjs", src: readFileSync(resolve(ROOT, "afk-run", "src", "humanonlymounts.mjs"), "utf8"), symbols: ["humanOnlySandbox"] },
    { mod: "sessionrecord.mjs", src: readFileSync(resolve(ROOT, "afk-run", "src", "sessionrecord.mjs"), "utf8"), symbols: ["humanOnlyDenialFor", "blockedLine"], wiredThrough: "afkqueue.mjs" },
    { mod: "humanonlydenial.mjs", src: readFileSync(resolve(ROOT, "afk-run", "src", "humanonlydenial.mjs"), "utf8"), symbols: ["humanOnlyDenial"], wiredThrough: "afkqueue.mjs" },
    { mod: "afksync.mjs", src: ["afksync/afksync-base.mjs", "afksync/afksync-endofrun.mjs"].map((f) => readFileSync(resolve(ROOT, "afk-run", "src", f), "utf8")).join("\n"), symbols: ["endOfRunSync", "STAGING_BRANCH"], wiredThrough: "afkqueue.mjs" },
    { mod: "vmguard.mjs", src: readFileSync(resolve(ROOT, "vmguard", "src", "vmguard.mjs"), "utf8"), symbols: ["startVmGuard"] },
  ];
  for (const { mod, src, symbols, wiredThrough } of cases) {
    if (!wiredThrough) {
      assert.match(
        slice,
        new RegExp(`^imp_\\w+\timport \\{ ${symbols.join(", ")} \\} from "\\./${mod}";$`, "m"),
        `the wiring must emit: import { ${symbols.join(", ")} } from ./${mod}`,
      );
    }
    for (const sym of symbols) {
      assert.match(src, new RegExp(`export (?:async )?(?:function|const) ${sym}\\b`), `./${mod} must export ${sym} — the wiring imports it`);
    }
  }
  const wanted = ["candidateHostGatePrecheck", "defaultDeepGate", "defaultShapeGate", "defaultSuiteGate", "deepGateRequired", "endOfRunSync", "gateStagingFromEnv", "hostToolGap", "sessionBoundary", "runBounded", "runCandidateHostGate", "STAGING_BRANCH", "writeDeepRequired"];
  const srcDir = resolve(ROOT, "afk-run", "src"); const imported = new Set(["afkqueue.mjs", ...readdirSync(resolve(srcDir, "afkq")).map((f) => `afkq/${f}`)].flatMap((f) => [...readFileSync(resolve(srcDir, f), "utf8").matchAll(/import \{([^}]*)\} from "\.\.?\/afksync\.mjs";/g)].flatMap((m) => m[1].split(",").map((s) => s.trim()))));
  assert.deepEqual(wanted.filter((n) => !imported.has(n)), [], "the queue modules must import the sync names the loop reuses from ./afksync.mjs (#601 runBounded, #570 hostToolGap, #604 the candidate host run, #607 the floor's gate bounds)");
});

