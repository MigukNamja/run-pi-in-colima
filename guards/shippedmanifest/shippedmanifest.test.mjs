import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AFK_SHIPGATE, MODULE, runModule } from "./shippedmanifest-helpers.mjs";

const AFKSLICE = resolve(import.meta.dirname, "..", "..", "bin", "lib", "slice", "afkslice.sh");
const readAfksliceSources = () => [AFKSLICE, ...["wiring", "shipgate", "renderbuild", "stageextras"].map((n) => resolve(import.meta.dirname, "..", "..", "bin", "lib", "slice", "afkslicelib", `${n}.sh`))].map((p) => readFileSync(p, "utf8")).join("\n");
const INTERACTIVE = resolve(import.meta.dirname, "..", "..", "bin", "lib", "slice", "interactiveslice.sh");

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
  for (const f of ["slice/interactiveslicelib/renderherdr.sh", "slice/tuirender.sh", "slice/pipatchrender.sh"]) assert.ok(!/\b(?:local\s+)?-a\s+\w+=\(|^\s*\w+=\(\s*$/m.test(readFileSync(resolve(import.meta.dirname, "..", "..", "bin", "lib", f), "utf8")), `${f} must not declare a module name array — it selects from shipmanifest_rendered_entries`);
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
