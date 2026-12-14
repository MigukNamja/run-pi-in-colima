import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { writeStampValues } from "../harness/lib/stampvalues.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const INSTALLER = resolve(ROOT, "bin", "init-repo.sh");
const PHASE = resolve(ROOT, "bin", "lib", "launchers.sh");
const MODULE = resolve(import.meta.dirname, "..", "bin", "lib", "slice", "shipmanifest.sh");
const AFKSLICE = resolve(import.meta.dirname, "..", "bin", "lib", "slice", "afkslice.sh");
const AFK_SHIPGATE = resolve(import.meta.dirname, "..", "bin", "lib", "slice", "afkslicelib", "shipgate.sh");
const readAfksliceSources = () => [AFKSLICE, ...["wiring", "shipgate", "renderbuild", "stageextras"].map((n) => resolve(import.meta.dirname, "..", "bin", "lib", "slice", "afkslicelib", `${n}.sh`))].map((p) => readFileSync(p, "utf8")).join("\n");
const INTERACTIVE = resolve(import.meta.dirname, "..", "bin", "lib", "slice", "interactiveslice.sh");
const CLEAN = resolve(import.meta.dirname, "..", "bin", "lib", "clean.sh");
const README = resolve(import.meta.dirname, "..", "README.md");

const EXPECTED_SHIPPED = [
  "bin/afk.sh",
  "bin/tui.sh",
  "bin/lib/launcherlib.sh",
  "bin/lib/advisorstage.sh",
  "bin/lib/secretgate.sh", "bin/lib/verdicts.sh",
  "bin/lib/seamcontract.sh",
  "bin/lib/envcheck.sh",
  "bin/lib/envchecklib/die.sh", "bin/lib/envchecklib/providerdoc.sh",
  "bin/lib/envchecklib/value.sh",
  "bin/lib/envchecklib/store.sh",
  "bin/lib/envchecklib/forward.sh",
  "bin/lib/envchecklib/proxygate.sh",
  "bin/lib/envchecklib/agreement.sh",
  "bin/lib/herdrrelease.sh", "bin/lib/repowisepin.sh",
  "bin/lib/image/imagebuild.sh", "bin/lib/image/imagebuildlib/build.sh", "bin/lib/image/imagebuildlib/smoke.sh", "bin/lib/image/imagebuildlib/pistate.sh",
  "bin/lib/image/pimirror.sh", "bin/lib/image/pimirrorlib/stamp.sh", "bin/lib/image/pimirrorlib/pkg.sh", "bin/lib/image/pimirrorlib/drift.sh", "bin/lib/image/pimirrorlib/refresh.sh",
  "bin/lib/nodedeps.sh",
  "bin/lib/platform.sh",
  "bin/lib/safeinstall.sh",
  "bin/lib/tsname.sh",
  "bin/lib/boundedrun.sh", "bin/lib/gitleakspin.sh", "bin/lib/zanitynotice.sh",
  "bin/lib/afksync.sh",
  "bin/lib/afklog.awk",
  "bin/lib/afkmark.mjs",
  "bin/lib/afkreport.sh", "bin/lib/afkreportlib/banner.sh", "bin/lib/afkreportlib/tracker.sh", "bin/lib/afkreportlib/attribution.sh", "bin/lib/afkreportlib/reconcile.sh", "bin/lib/afkreportlib/staged.sh",
  "bin/lib/afklogrotate.sh",
  "bin/lib/afkrunlog.sh",
];

const BROKER_MODULES = [
  "herdr-broker/herdr-broker.mjs",
  "herdr-broker/herdr-broker-auth.mjs",
  "herdr-broker/herdr-broker-connection.mjs",
  "herdr-broker/herdr-broker-context.mjs",
  "herdr-broker/herdr-broker-inspect.mjs",
  "herdr-broker/herdr-broker-listen.mjs",
  "herdr-broker/herdr-broker-pause.mjs",
  "herdr-broker/herdr-broker-report.mjs",
  "herdr-broker/herdr-broker-request.mjs",
  "herdr-broker/herdr-broker-resume.mjs",
  "herdr-broker/herdr-broker-session-meta.mjs",
  "herdr-broker/herdr-broker-upstream.mjs",
  "herdr-broker/herdr-broker-watchdog.mjs",
  "herdr-broker/herdr-broker-wire.mjs",
];
const LADDER_MODULES = ["herdr/herdr-ladder-channel.mjs", "herdr/herdr-ladder-tier.mjs", "herdr/herdr-ladder-wire.mjs"];
const RENDERED = [...BROKER_MODULES, ...LADDER_MODULES, "herdr/herdr-ladder.mjs", "herdr/herdr-signalpolicy.mjs", "herdr/herdr-working.mjs", "pipatch.mjs", "tui.mts", "tui-setup.mts", "tui-attachgate.mts", "tui-herdr.mts", "tui-launch.mts", "vmguard.mjs", "vmguard-docker.mjs"];

const PL_SIBLINGS = ["shared", "derive", "store", "config", "validate", "docker", "postmortem", "lifecycle", "migrate", "bootstrap", "smoke", "egress", "github", "npm", "ghrw", "obsidian", "egresslog", "egressproxy", "cli"].map((s) => `proxylifecycle/proxylifecycle-${s}.mjs`);
const EXPECTED_AFK_MODULES = ["afklock.mjs", "signalpolicy.mjs", "afksync.mjs", "afkqueue.mjs", "proxylifecycle/proxylifecycle.mjs", "proxylifecycle/proxylifecycle-signalpolicy.mjs", ...PL_SIBLINGS, "forwards.mjs", "vmguard.mjs", "vmguard-docker.mjs", "diffcov.mjs", "diffcovscope.mjs", "diffcovdiff.mjs", "diffcovjudge.mjs", "diffcovpass.mjs", "diffcovmoved.mjs", "diffcovremoved.mjs", "diffcovtrailers.mjs", "diffcovmovedscope.mjs", "diffcovrefuse.mjs", "freeids.mjs", "freeidsglobals.mjs", "freeidsparse.mjs", "freeidsscope.mjs", "humanonlymounts.mjs", "humanonlydenial.mjs", "sessionrecord.mjs", "watchdogcapture.mjs", "watchdog-sample.mjs", "watchdogproc.mjs", "watchdogtree.mjs", "watchdogevidence.mjs", "watchdogreport.mjs", "afkblame.mjs", "afkparked.mjs", "afkparked-lib.mjs", "afkred.mjs", "afkparkrelabel.mjs", "afkparkdecline.mjs", "afkparkflow.mjs", "afkepilogue.mjs", "afkgit.mjs", "afkbugbody.mjs", "afkmergebug.mjs", "afkoutcome.mjs", "afkpick.mjs", "afkdeepgate.mjs", "afksync/afksync-base.mjs", "afksync/afksync-bounded.mjs", "afksync/afksync-containerveto.mjs", "afksync/afksync-copytree.mjs", "afksync/afksync-gatelog.mjs", "afksync/afksync-capturefiles.mjs", "afksync/afksync-captureglobs.mjs", "afksync/afksync-capturerun.mjs", "afksync/afksync-coveragegate.mjs", "afksync/afksync-coveragerefusal.mjs", "afksync/afksync-deepgate.mjs", "afksync/afksync-deeprecord.mjs", "afksync/afksync-domains.mjs", "afksync/afksync-endofrun.mjs", "afksync/afksync-freeids.mjs", "afksync/afksync-freshness.mjs", "afksync/afksync-gates.mjs", "afksync/afksync-gatetree.mjs", "afksync/afksync-imageown.mjs", "afksync/afksync-landing.mjs", "afksync/afksync-merge.mjs", "afksync/afksync-mergedtree.mjs", "afksync/afksync-rebase.mjs", "afksync/afksync-reconcile.mjs", "afksync/afksync-refusal.mjs", "afksync/afksync-shape.mjs", "afksync/afksync-staging.mjs", "afksync/afksync-suitecfg.mjs", "afksync/afksync-suiterun.mjs", "afksync/afksync-wholetree.mjs", "afkq/afkq-actions.mjs", "afkq/afkq-banner.mjs", "afkq/afkq-baseline.mjs", "afkq/afkq-baselineparse.mjs", "afkq/afkq-baselinerange.mjs", "afkq/afkq-baselinerecord.mjs", "afkq/afkq-candidateartifact.mjs", "afkq/afkq-candidaterecord.mjs", "afkq/afkq-candidaterun.mjs", "afkq/afkq-candidateselect.mjs", "afkq/afkq-close.mjs", "afkq/afkq-closeticket.mjs", "afkq/afkq-constants.mjs", "afkq/afkq-containerprobe.mjs", "afkq/afkq-declaredred.mjs", "afkq/afkq-escalate.mjs", "afkq/afkq-earlyabsorb.mjs", "afkq/afkq-consoleline.mjs", "afkq/afkq-umbrella.mjs", "afkq/afkq-parents.mjs", "afkq/afkq-scopeguard.mjs", "afkq/afkq-exit.mjs", "afkq/afkq-exitlanding.mjs", "afkq/afkq-gh.mjs", "afkq/afkq-guards.mjs", "afkq/afkq-labels.mjs", "afkq/afkq-landingcandidate.mjs", "afkq/afkq-loop.mjs", "afkq/afkq-mainred-evidence.mjs", "afkq/afkq-mainred.mjs", "afkq/afkq-nightreport.mjs", "afkq/afkq-outcomes.mjs", "afkq/afkq-phases-baseline.mjs", "afkq/afkq-phases-candidate.mjs", "afkq/afkq-probeartifact.mjs", "afkq/afkq-probered-evidence.mjs", "afkq/afkq-probered.mjs", "afkq/afkq-proberefusal.mjs", "afkq/afkq-probeverdict.mjs", "afkq/afkq-prompt.mjs", "afkq/afkq-callinventory.mjs", "afkq/afkq-review.mjs", "afkq/afkq-reporttext.mjs", "afkq/afkq-runaction.mjs", "afkq/afkq-session.mjs", "afkq/afkq-settings.mjs", "afkq/afkq-setup.mjs", "afkq/afkq-startup.mjs", "afkq/afkq-summary.mjs", "afkq/afkq-sweep.mjs", "afkq/afkq-softlimit.mjs", "afkq/afkq-waivers.mjs"];

test("#363: the shipped AFK module list has one definition — shipmanifest.sh, not afkslice.sh", () => {
  const src = readFileSync(MODULE, "utf8");
  const defs = [...src.matchAll(/^AFK_MODULES_SHIPPED=\(/gm)];
  assert.equal(defs.length, 1, "the shipped AFK module set must be defined exactly once, in bin/lib/slice/shipmanifest.sh");
  assert.ok(!/^AFK_MODULES_SHIPPED=\(/m.test(readAfksliceSources()), "afkslice.sh (entry or afkslicelib module) must not define the AFK module list — it consumes the authority");
  const m = src.match(/^AFK_MODULES_SHIPPED=\(([\s\S]*?)^\)/m);
  assert.ok(m, "AFK_MODULES_SHIPPED array must be closed by a lone ) at column 0");
  const entries = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  assert.deepEqual([...entries].sort(), [...EXPECTED_AFK_MODULES].sort(), "AFK module list drifted from the shipped set");
  assert.equal(new Set(entries).size, entries.length, "AFK module list must not contain duplicate entries");
  for (const e of entries) {
    assert.ok(!e.includes("/") || /^((afksync\/afksync|afkq\/afkq)-[a-z-]+|proxylifecycle\/proxylifecycle(-[a-z]+)?)\.mjs$/.test(e), `the AFK module list names bare module filenames, or afksync/, afkq/ and proxylifecycle/ folder entries, shipped into .sandcastle/ — found ${e}`);
  }
});

test("#363: shipmanifest_afk_entries prints exactly the shipped AFK module set", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipmanifest-afk-"));
  try {
    const r = runModule({ cwd: dir, call: "shipmanifest_afk_entries" });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.trim().split("\n"), EXPECTED_AFK_MODULES);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#384/#386: the rendered-slice module set has one definition in shipmanifest.sh and carries the herdr modules", () => {
  const src = readFileSync(MODULE, "utf8");
  const defs = [...src.matchAll(/^RENDERED_SERVICE_MODULES=/gm)];
  assert.equal(defs.length, 1, "the rendered-slice module set must be defined exactly once, in bin/lib/slice/shipmanifest.sh");
  assert.ok(!/^RENDERED_SERVICE_MODULES=/m.test(readAfksliceSources()), "afkslice.sh (entry or afkslicelib module) must not define the rendered set — it consumes the authority");
  assert.ok(!/^RENDERED_SERVICE_MODULES=/m.test(readFileSync(INTERACTIVE, "utf8")), "interactiveslice.sh must not define the rendered set — it consumes the authority");
  for (const f of ["slice/interactiveslicelib/renderherdr.sh", "slice/tuirender.sh", "slice/pipatchrender.sh"]) assert.ok(!/\b(?:local\s+)?-a\s+\w+=\(|^\s*\w+=\(\s*$/m.test(readFileSync(resolve(import.meta.dirname, "..", "bin", "lib", f), "utf8")), `${f} must not declare a module name array — it selects from shipmanifest_rendered_entries`);
  const block = src.match(/^RENDERED_SERVICE_MODULES=\(([\s\S]*?)^\)$/m);
  assert.ok(block, "the rendered set must be a single closed array — a parser follows the same shape the manifest does");
  const names = block[1].split("\n").map((l) => l.trim()).filter(Boolean).map((l) => l.replace(/"/g, ""));
  assert.deepEqual(names, RENDERED, "#386's herdr move + #390's tui-run move populate the rendered set with exactly their modules, and #409's broker split adds one name per module");
  assert.equal(new Set(names).size, names.length, "no duplicate rendered names");
  for (const n of names) assert.ok(/^([^/]+|herdr\/[^/]+|herdr-broker\/[^/]+)$/.test(n), `${n}: rendered-set entries are module names, or one grouped herdr folder deep`);
});

test("#384/#386: shipmanifest_rendered_entries prints exactly the rendered set", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipmanifest-rendered-"));
  try {
    const r = runModule({ cwd: dir, call: "shipmanifest_rendered_entries" });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(
      r.stdout.trim().split("\n"),
      RENDERED,
      "the rendered set answers its names in authority order — servicefolder derives the folders from exactly this",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#384: shipmanifest_service_entries is the union — the AFK five plus the rendered set, appended in authority order", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipmanifest-union-"));
  try {
    const r = runModule({ cwd: dir, call: "shipmanifest_service_entries" });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(
      r.stdout.trim().split("\n"),
      [...EXPECTED_AFK_MODULES, ...RENDERED],
      "the union appends the rendered set after the AFK set — one authority per family, no second enumeration (vmguard.mjs rides both families: shipped to the AFK slice, rendered by the interactive slice — same source bytes)",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#384: shipmanifest_service_source names each module's source root for either shipping mode", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipmanifest-svcsrc-"));
  try {
    const r = runModule({
      cwd: dir,
      call: `for m in ${EXPECTED_AFK_MODULES.join(" ")} ${RENDERED.join(" ")} main.mts; do printf '%s %s\\n' "$m" "$(shipmanifest_service_source "$m")"; done`,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(
      r.stdout,
      [
        ...EXPECTED_AFK_MODULES.map((m, i) => `${m} ${["afk-run", "afk-run", "afk-run", "afk-run", ...Array(22).fill("credential-proxy"), "vmguard", "vmguard", ...Array(EXPECTED_AFK_MODULES.length - 28).fill("afk-run")][i]}`),
        ...BROKER_MODULES.map((m) => `${m} herdr`),
        ...LADDER_MODULES.map((m) => `${m} herdr`),
        "herdr/herdr-ladder.mjs herdr",
        "herdr/herdr-signalpolicy.mjs herdr",
        "herdr/herdr-working.mjs herdr",
        "pipatch.mjs tui-run", "tui.mts tui-run", "tui-setup.mts tui-run", "tui-attachgate.mts tui-run", "tui-herdr.mts tui-run", "tui-launch.mts tui-run", "vmguard.mjs vmguard", "vmguard-docker.mjs vmguard",
        "main.mts .sandcastle",
      ].join("\n") + "\n",
      "the AFK modules keep their answers through the general function; the rendered herdr modules answer their folder; the runner answers tui-run; a plain scaffold module answers .sandcastle",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#363: the two shipped families stay disjoint — one authority, two roots", () => {
  const src = readFileSync(MODULE, "utf8");
  const binBlock = src.match(/^SHIPMANIFEST_ENTRIES=\(([\s\S]*?)^\)/m)[1];
  const afkBlock = src.match(/^AFK_MODULES_SHIPPED=\(([\s\S]*?)^\)/m)[1];
  const binNames = [...binBlock.matchAll(/"([^"]+)"/g)].map((x) => x[1].split("/").pop());
  const afkNames = [...afkBlock.matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  const overlap = afkNames.filter((n) => binNames.includes(n));
  assert.deepEqual(overlap, [], "bin/ shipped set and .sandcastle/ AFK module set must stay disjoint — two roots, one authority");
});

test("#363: the ship loop's #218 die text and -ef/cp semantics stay pinned in the ship step", () => {
  const asrc = readFileSync(AFK_SHIPGATE, "utf8");
  assert.match(asrc, /the installer checkout has no AFK runtime module to provision/, "the missing-source die keeps its wording");
  assert.match(asrc, /#218/, "the die keeps its issue anchor");
  assert.match(asrc, /ERR_MODULE_NOT_FOUND before pi even starts/, "the die keeps its consequence line");
  assert.match(
    asrc,
    /\[\[ "\$src" -ef "\.sandcastle\/\$mod" \]\] \|\| cp "\$src" "\.sandcastle\/\$mod"/,
    "same-file self-provision stays a no-op; cross-root sources copy — the -ef/cp semantics are pinned",
  );
});

test("#363: the ship mapping names each module's source root — service folders render into .sandcastle/", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipmanifest-src-"));
  try {
    const r = runModule({
      cwd: dir,
      call: "for m in afklock.mjs afksync.mjs afkqueue.mjs proxylifecycle/proxylifecycle.mjs proxylifecycle/proxylifecycle-shared.mjs proxylifecycle/proxylifecycle-cli.mjs forwards.mjs vmguard.mjs diffcov.mjs; do printf '%s %s\\n' \"$m\" \"$(shipmanifest_afk_source \"$m\")\"; done",
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(
      r.stdout,
      "afklock.mjs afk-run\nafksync.mjs afk-run\nafkqueue.mjs afk-run\nproxylifecycle/proxylifecycle.mjs credential-proxy\nproxylifecycle/proxylifecycle-shared.mjs credential-proxy\nproxylifecycle/proxylifecycle-cli.mjs credential-proxy\nforwards.mjs credential-proxy\nvmguard.mjs vmguard\ndiffcov.mjs afk-run\n",
      "the proxy family ships from credential-proxy, the three runner modules from afk-run and the guard from vmguard; the remaining modules keep the .sandcastle source root",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("manifest is defined exactly once and matches the shipped set (#59, #152 C1)", () => {
  const src = readFileSync(MODULE, "utf8");
  const defs = [...src.matchAll(/^SHIPMANIFEST_ENTRIES=\(/gm)];
  assert.equal(defs.length, 1, "the shipped set must be defined exactly once, in bin/lib/slice/shipmanifest.sh");
  const m = src.match(/^SHIPMANIFEST_ENTRIES=\(([\s\S]*?)^\)/m);
  assert.ok(m, "SHIPMANIFEST_ENTRIES array must be closed by a lone ) at column 0");
  const entries = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  assert.deepEqual([...entries].sort(), [...EXPECTED_SHIPPED].sort(), "manifest entries drifted from the shipped set");
  assert.equal(new Set(entries).size, entries.length, "manifest must not contain duplicate entries");
  for (const e of entries) {
    assert.ok(!e.startsWith(".sandcastle/"), `manifest is for files OUTSIDE .sandcastle/ — found ${e}`);
  }
});

test("#152 C1 the writer IS the manifest — the launchers are written by the phase as copied shipped files (#1405)", () => {
  const src = readFileSync(PHASE, "utf8");
  for (const f of EXPECTED_SHIPPED) {
    if (f.startsWith("bin/lib/")) continue;
    assert.ok(
      new RegExp(`cp [^\n]*${f.replace(/\./g, "\\.")}\\b`).test(src),
      `${f} is in the manifest but no phase writes it`,
    );
  }
});

test("#597 every lib the launcher templates source, transitively, is shipped to a provisioned repo", () => {
  const entries = new Set([...readFileSync(MODULE, "utf8").match(/^SHIPMANIFEST_ENTRIES=\(([\s\S]*?)^\)/m)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]));
  const depsOf = (file) => {
    const src = readFileSync(join(ROOT, file), "utf8");
    const deps = [];
    for (const m of src.matchAll(/source\s+"?\$(?:[A-Z_]+_DIR|SCRIPT_DIR\/lib)\/([\w.-]+\.sh)"?/g)) deps.push(`bin/lib/${m[1]}`);
    for (const m of src.matchAll(/source\s+(bin\/lib\/[\w.-]+\.sh)/g)) deps.push(m[1]);
    return deps;
  };
  const seen = new Set();
  const queue = ["bin/lib/slice/tpl/tui.sh.tpl", "bin/lib/slice/tpl/afk.sh.tpl"];
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const dep of depsOf(file)) {
      assert.ok(existsSync(join(ROOT, dep)), `${file} sources ${dep}, which does not exist — the launcher would exit on a missing-lib guard`);
      assert.ok(
        entries.has(dep),
        `${file} sources ${dep}, which is not in SHIPMANIFEST_ENTRIES — a provisioned repo never receives it, so every launch there dies at the source guard (#597)`,
      );
      queue.push(dep);
    }
  }
  assert.ok(seen.has("bin/lib/advisorstage.sh"), "the closure walk must reach the shipped advisor promotion module — a scanner that matches no source idiom proves nothing");
});

function runModule({ cwd, call }) {
  return spawnSync(
    "bash",
    [
      "-c",
      `set -euo pipefail\n` +
        `die() { printf '%s\\n' "ERROR: $*" >&2; exit 1; }\n` +
        `info() { printf '%s\\n' "$*"; }\n` +
        `SCRIPT_DIR="${resolve(MODULE, "..", "..", "..")}"; source "${MODULE}"\n` +
        `${call}`,
    ],
    { encoding: "utf8", cwd },
  );
}

test("shipmanifest_entries prints exactly the shipped set", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipmanifest-entries-"));
  try {
    const r = runModule({ cwd: dir, call: "shipmanifest_entries" });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.trim().split("\n"), EXPECTED_SHIPPED);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shipmanifest_ship copies every lib entry byte-identical, skips the rendered launchers, and no-ops on a re-run", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipmanifest-ship-"));
  try {
    const SRC = resolve(import.meta.dirname, "..", "bin");
    const r = runModule({ cwd: dir, call: `shipmanifest_ship "${SRC}"` });
    assert.equal(r.status, 0, r.stderr);
    for (const f of EXPECTED_SHIPPED) {
      if (!f.startsWith("bin/lib/")) continue;
      assert.ok(existsSync(join(dir, f)), `${f} must be written by the ship step`);
      assert.equal(
        readFileSync(join(dir, f), "utf8"),
        readFileSync(join(SRC, f.slice("bin/".length)), "utf8"),
        `${f} must be copied byte-identical`,
      );
    }
    for (const f of ["bin/afk.sh", "bin/tui.sh"]) {
      assert.ok(!existsSync(join(dir, f)), `${f} is rendered by the launchers phase — the ship step must not copy it`);
    }
    const r2 = runModule({ cwd: dir, call: `shipmanifest_ship "${join(dir, "bin")}"` });
    assert.equal(r2.status, 0, `re-run must be a same-file no-op: ${r2.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shipmanifest_ship dies hard when a manifest entry has no source file", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipmanifest-missing-"));
  try {
    const r = runModule({ cwd: dir, call: `shipmanifest_ship "${dir}"` });
    assert.notEqual(r.status, 0, "a manifest entry with no source must fail the run, not silently skip");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shipmanifest_present: rc 1 on nothing, rc 0 on any one entry", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipmanifest-present-"));
  try {
    assert.notEqual(runModule({ cwd: dir, call: "shipmanifest_present" }).status, 0, "empty repo: present must be rc 1");
    mkdirSync(join(dir, "bin", "lib"), { recursive: true });
    writeFileSync(join(dir, "bin", "lib", "envcheck.sh"), "#!/usr/bin/env bash\n");
    assert.equal(runModule({ cwd: dir, call: "shipmanifest_present" }).status, 0, "one present entry: present must be rc 0");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shipmanifest_verify: silent on complete, pinned wording on any missing entry", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipmanifest-verify-"));
  try {
    mkdirSync(join(dir, "bin", "lib"), { recursive: true });
    for (const lib of ["envchecklib", "image/pimirrorlib", "afkreportlib", "image/imagebuildlib"]) mkdirSync(join(dir, "bin", "lib", lib), { recursive: true });
    for (const f of EXPECTED_SHIPPED) writeFileSync(join(dir, f), "#!/usr/bin/env bash\n");
    writeStampValues(join(dir, "bin", "lib", "image", "pimirrorlib"));
    const ok = runModule({ cwd: dir, call: "shipmanifest_verify" });
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stdout, "", "verify must be silent on success — the run continues to the done banner");
    rmSync(join(dir, "bin", "lib", "nodedeps.sh"));
    const bad = runModule({ cwd: dir, call: "shipmanifest_verify" });
    assert.notEqual(bad.status, 0);
    assert.equal(
      bad.stderr,
      "ERROR: provisioning incomplete: bin/lib/nodedeps.sh missing after the run (bug in bin/init-repo.sh — please report).\n",
      "the refusal wording is pinned byte-exact",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shipmanifest_remove: removes every present entry with pinned reporting, empties bin/lib", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipmanifest-remove-"));
  try {
    mkdirSync(join(dir, "bin", "lib"), { recursive: true });
    for (const lib of ["envchecklib", "image/pimirrorlib", "afkreportlib", "image/imagebuildlib"]) mkdirSync(join(dir, "bin", "lib", lib), { recursive: true });
    for (const f of EXPECTED_SHIPPED) writeFileSync(join(dir, f), "#!/usr/bin/env bash\n");
    const r = runModule({ cwd: dir, call: "shipmanifest_remove" });
    assert.equal(r.status, 0, r.stderr);
    for (const f of EXPECTED_SHIPPED) {
      assert.ok(!existsSync(join(dir, f)), `${f} must be removed`);
    }
    assert.ok(!existsSync(join(dir, "bin", "lib")), "emptied bin/lib must not linger");
    assert.match(r.stdout, /removed bin\/afk\.sh \(launcher — bin\/init-repo\.sh itself is kept\)/);
    assert.match(r.stdout, /removed bin\/lib\/nodedeps\.sh \(launcher helper shipped by the installer\)/);
    const r2 = runModule({ cwd: dir, call: "shipmanifest_remove" });
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(r2.stdout, "", "second removal must be a silent no-op");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("the shipped set has one definition; the clean leg consumes the module (#152 C1)", () => {
  const src = readFileSync(INSTALLER, "utf8");
  assert.ok(!/^SHIPPED_FILES=\(/m.test(src), "init-repo must not define the shipped set — one owner: bin/lib/slice/shipmanifest.sh");
  assert.ok(
    /^source "\$SCRIPT_DIR\/lib\/slice\/shipmanifest\.sh" \|\| \{ printf '%s\\n' "ERROR: missing/m.test(src),
    "init-repo must source shipmanifest.sh with the hard-exit guard (the clean leg's safety depends on it)",
  );
  const csrc = readFileSync(CLEAN, "utf8");
  assert.ok(csrc.includes("shipmanifest_present"), "the --clean confirm gate must consume the module");
  assert.ok(csrc.includes("shipmanifest_remove"), "the --clean removal leg must consume the module");
});

test("all three consumers read the one owner, not hand-copied lists (#59, #152 C1)", () => {
  const lsrc = readFileSync(PHASE, "utf8");
  const asrc = readFileSync(AFK_SHIPGATE, "utf8");
  const csrc = readFileSync(CLEAN, "utf8");
  assert.ok(lsrc.includes("shipmanifest_verify"), "the launchers phase's verify loop must call shipmanifest_verify");
  assert.ok(asrc.includes("shipmanifest_ship"), "the AFK slice's ship step must call shipmanifest_ship");
  assert.ok(
    csrc.includes("shipmanifest_present") && csrc.includes("shipmanifest_remove"),
    "the clean leg (gate + removal) must consume the module — no hand-copied shipped list",
  );
  const loops = lsrc + asrc + csrc + readFileSync(INSTALLER, "utf8");
  assert.ok(
    !/for f in \$\{SHIPPED_FILES\[@\]/.test(loops),
    "the manifest array loops must be gone — the module owns iteration",
  );
  assert.ok(!/for L in bin\/afk\.sh bin\/tui\.sh/.test(loops), "the hand-copied launcher removal list must stay gone (manifest is the removal list)");
  assert.ok(!/rm -f bin\/lib\/envcheck\.sh/.test(loops), "the hand-copied envcheck removal must stay gone (manifest is the removal list)");
});

test("the docs defer to the module as the single owner — stale enumerations gone (#152 C1)", () => {
  const lsrc = readFileSync(PHASE, "utf8");
  const readme = readFileSync(README, "utf8");
  assert.ok(lsrc.includes("shipmanifest.sh"), "launchers.sh's header must point at shipmanifest.sh as the shipped-set owner");
  assert.ok(
    !/envcheck\/herdrrelease\/imagebuild/.test(lsrc),
    "the stale 3-of-6 enumeration in launchers.sh's header must be gone (a subset list is exactly the drift class)",
  );
  assert.ok(readme.includes("shipmanifest.sh"), "README must point at shipmanifest.sh as the authoritative shipped set");
  assert.ok(
    !/envcheck\.sh, herdrrelease\.sh/.test(readme),
    "the stale 2-of-6 enumeration in README must be gone (a subset list is exactly the drift class)",
  );
});


function makeFixture({ withHerdrrelease = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "shipped-fixture-"));
  try {
    assert.equal(spawnSync("git", ["init", "-q"], { cwd: dir }).status, 0, "the fixture must be a git repo");
    for (const d of ["bin/lib", "bin/lib/envchecklib", "bin/lib/image/pimirrorlib", "bin/lib/afkreportlib", "bin/lib/image/imagebuildlib"]) mkdirSync(join(dir, d), { recursive: true });
    for (const f of EXPECTED_SHIPPED.filter((p) => withHerdrrelease || p !== "bin/lib/herdrrelease.sh")) writeFileSync(join(dir, f), "#!/usr/bin/env bash\n");
    return dir;
  } catch (err) { rmSync(dir, { recursive: true, force: true }); throw err; }
}

function runClean(dir, args = ["--yes"]) {
  return spawnSync("bash", [INSTALLER, "--clean", ...args, dir], {
    encoding: "utf8",
    cwd: dir,
  });
}

test("--clean removes every shipped file — including herdrrelease.sh, which the pre-#59 list missed", () => {
  const dir = makeFixture();
  try {
    const r = runClean(dir);
    assert.equal(r.status, 0, `--clean failed: ${r.stderr}`);
    for (const f of EXPECTED_SHIPPED) {
      assert.ok(!existsSync(join(dir, f)), `${f} must be removed (shipped-files manifest)`);
    }
    assert.ok(!existsSync(join(dir, "bin", "lib")), "emptied bin/lib must not linger");
    assert.match(r.stdout, /bin\/lib\/herdrrelease\.sh/, "removal of the launcher helper must be reported");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("any present shipped file triggers the --clean confirm (non-TTY without --yes aborts)", () => {
  const dir = makeFixture({ withHerdrrelease: false });
  try {
    const r = runClean(dir, []);
    assert.notEqual(r.status, 0, "non-TTY --clean without --yes must abort when shipped files exist");
    assert.match(r.stderr, /--yes/, "abort message must point at --yes");
    assert.ok(existsSync(join(dir, "bin", "afk.sh")), "abort must remove nothing");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("nothing shipped and no scaffold: --clean proceeds without --yes (nothing to confirm)", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipped-empty-"));
  try {
    assert.equal(spawnSync("git", ["init", "-q"], { cwd: dir }).status, 0, "the empty-repo fixture must be a git repo");
    const r = runClean(dir, []);
    assert.equal(r.status, 0, `--clean on a fresh repo must not demand --yes: ${r.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
