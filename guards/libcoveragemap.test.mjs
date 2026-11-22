import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, existsSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { readAllFiles } from "../harness/lib/readall.mjs"; import { QUEUE_JS_ENTRIES } from "../harness/lib/queuejsmap.mjs";
import { repoFiles, unaccounted } from "../harness/lib/repofiles.mjs";
const ROOT = resolve(import.meta.dirname, "..");
const LIB = resolve(ROOT, "bin", "lib");
const BIN = resolve(ROOT, "bin");
const MAP = {
  "bin/lib/afklog.awk": { mode: "direct", owner: "afklog", note: "executes the awk parser over synthetic AFK logs" },
  "bin/lib/afkmark.mjs": { mode: "direct", owner: "afkmark", note: "#266: pipe-semantics tests of the byte-window marker re-chunker (incremental appends, no EOF-carried final record)" },
  "bin/lib/afklogrotate.sh": { mode: "direct", owner: "afklogrotate", note: "executes rotate/prune/run over fixture log dirs (stubbed date/mv/rm; a real tail -F for the held-tail check)" },
  "bin/lib/afkrunlog.sh": { mode: "direct", owner: "afkrunlog", note: "#287: composition tests of the decorated-run pipeline (child rc passthrough, tee-chain drain ordering, watcher lifecycle, tunables, cleanup)" },
  "bin/lib/afkreport.sh": { mode: "direct", owner: "afkreport", note: "executes the run-end report against fixture runs" }, "bin/lib/afkreportlib": { mode: "direct", owner: "afkreport", note: "#666: the run-end report owner's topic modules (banner, tracker, attribution, reconcile, staged) — the entry sources them from its own dir; every suite sources the repo entry, so the tracer scores them directly" },
  "bin/lib/afkslice.sh": { mode: "direct", owner: "afkslice", note: "executes phase_afk_slice with a faked sandcastle CLI + docker" }, "bin/lib/afkslicelib": { mode: "direct", owner: "afkslice", note: "#666: the AFK-scaffold owner's topic modules (wiring, shipgate, renderbuild, stageextras) behind the 25-line entry — every suite sources the repo entry, so the tracer scores the modules directly" },
  "bin/lib/afksync.sh": { mode: "direct", owner: "afksync", note: "executes the sync engine (apply/dry-run refusals) on fixture trees" },
  "bin/lib/clean.sh": { mode: "direct", owner: "clean-seams", note: "executes phase_clean against fixture repos; removal order pinned" },
  "bin/lib/dockerignore.sh": { mode: "direct", owner: "dockerignore", note: "executes ensure_dockerignore/clean_dockerignore merge logic" },
  "bin/lib/envcheck.sh": { mode: "direct", owner: "envcheck", note: "executes the validation matrix over fixture .env files" },
  "bin/lib/envchecklib": { mode: "direct", owner: "envcheck", note: "#666: the env-validation owner's topic modules (die, value, store, forward, proxygate, agreement) — the entry sources them from its own dir; every suite sources the repo files, so the tracer scores them directly" },
  "bin/lib/errtrap.sh": { mode: "direct", owner: "errtrap", note: "executes the ERR banner against failing commands" },
  "bin/lib/initrepolib": { mode: "direct", owner: "compatroundtrip", note: "#666: the installer's topic modules (payload, preflight, repodeps, context, donesummary) + usage.txt behind the 149-line entry — the roundtrip suite provisions through the real entry, so the tracer scores them directly" },
  "bin/lib/graphscan.py": { mode: "direct", owner: "complexity", note: "executes the scanner (python3) over the tree; rebaseline script is the escape hatch" }, "bin/lib/graphscanlib": { mode: "direct", owner: "complexity", note: "#666: the scanner's topic modules (lex, resolve, scc, edges, scan, churn, report, echelon, gate, tamper, growth, gitbase) behind the entry — the owner suite spawns the entry, so the package is covered through it byte-stably" },
  "bin/lib/ccnscan.py": { mode: "direct", owner: "ccnscan", note: "#622: executes the per-function census over a fixture corpus pinning each construct (regex, template, heredoc, substitution, case, [[ ]]) plus the whole tree; an uncloseable body refuses with exit 2" },
  "bin/lib/ccnscanlib": { mode: "direct", owner: "ccnscan", note: "the census's measurement modules (lexers, counters, ratchets) — the entry bin/lib/ccnscan.py resolves them from its own directory, and the owner suite exercises them through that entry" },
  "bin/lib/prefixscan.py": { mode: "direct", owner: "prefixscan", note: "#842: executes the prefix-grouping scanner over fixture trees pinning the 5-file boundary, longest prefix, clashes, exclusions and the shrink-only baseline" },
  "bin/lib/prefixscanlib": { mode: "direct", owner: "prefixscan", note: "the scanner's grouping, baseline and report modules — the entry bin/lib/prefixscan.py resolves them from its own directory, and the owner suite exercises them through that entry" },
  "bin/lib/herdrrelease.sh": { mode: "direct", owner: "herdr/test/herdrrelease", note: "executes the release-payload writers on fixture repos" },
  "bin/lib/humantmp.sh": { mode: "direct", owner: "humantmp", note: "executes ensure_human_tmp create/append/no-op states" },
  "bin/lib/imagebuild.sh": { mode: "direct", owner: "imagebuild", note: "executes build-if-needed policy with a faked docker CLI" }, "bin/lib/imagebuildlib": { mode: "direct", owner: "imagebuild", note: "#666: the build-if-needed owner's topic modules (build, smoke, pistate, frontend) — the entry sources them from its own dir; every suite sources the repo entry, so the tracer scores them directly" },
  "bin/lib/interactivebuild.sh": { mode: "direct", owner: "interactivebuild", note: "executes the build+smoke battery with faked docker" },
  "bin/lib/interactiveslice.sh": { mode: "direct", owner: "interactiveslice", note: "executes phase_interactive_scaffold with fixture host config" },
  "bin/lib/keygate.sh": { mode: "direct", owner: "keygatephase", note: "executes phase_key_gate with a fake HOME (keygatescope pins scoping)" },
  "bin/lib/launcherlib.sh": { mode: "direct", owner: "launcherlib", note: "#285: executes the shared launcher preamble (parse/stage/preflight/ensure) with a faked docker; the tpls' deltas stay pinned in the per-launcher suites" },
  "bin/lib/advisorstage.sh": { mode: "direct", owner: "launcherexit", note: "#597: the shipped advisor-pick promoter — launcherexit runs it on the launch path (clean pick promoted and staged and consumed, secret-shaped pick warned/removed/known-good kept, an unwritable stage warns and the runner still execs); interactiveslice's provisioning call reaches the same function" },
  "bin/lib/launchers.sh": { mode: "direct", owner: "launchersphase", note: "executes phase_launchers render+verify on fixture repos" },
  "bin/lib/modelsfile.sh": { mode: "direct", owner: "modelsfile", note: "executes phase_models_file write-or-discard on fixture models.json" },
  "bin/lib/platform.sh": { mode: "direct", owner: "safeinstall", note: "OS and binary-format primitives the install wrapper and the esbuild resolver share; the nodedeps suite builds real ELF and Mach-O headers against it" },
  "bin/lib/safeinstall.sh": { mode: "direct", owner: "safeinstall", note: "the install wrapper: refuses a wrong-OS npm run, clears a stale ESBUILD_BINARY_PATH, verifies the installed esbuild binary's format after the install" },
  "bin/lib/nodedeps.sh": { mode: "direct", owner: "nodedeps", note: "#564: executes the launch-path esbuild binary resolution: ESBUILD_BINARY_PATH exported per runtime (package binary when present and version-valid, else the version-keyed cache in .sandcastle/esbuild-cache), a missing platform fetched once with one lockfile-verified curl, npm retired from the launch path, a fetch failure dying without touching the tree or cache" },
  "bin/lib/parameterize.awk": { mode: "direct", owner: "parameterize", note: "executes the awk pass over stock main.mts fixtures" },
  "bin/lib/pimirror.sh": { mode: "direct", owner: "pimirror", note: "executes the mirror refresh with a faked docker CLI" },
  "bin/lib/pipatchrender.sh": { mode: "direct", owner: "interactiveslice", note: "#665: the pipatch assembly module — the interactive slice renders .sandcastle/pipatch.mjs by concatenating the split sources; the wiring test reads the sourcing line and the owner suite byte-pins the assembled twin" }, "bin/lib/pimirrorlib": { mode: "direct", owner: "pimirror", note: "#666: the pinned-render owner's topic modules (pkg, drift, refresh) — the entry sources them from its own dir; every suite sources the repo entry, so the tracer scores them directly" }, "bin/lib/interactiveslicelib": { mode: "direct", owner: "interactiveslice", note: "#666: the scaffold driver's topic modules (stage, provision, renderdocker, renderherdr) — the entry sources them from its own dir; every suite sources the repo entry, so the tracer scores them directly" },
  "bin/lib/providerkeys.sh": { mode: "direct", owner: "providerkeys", note: "executes pk_parse/pk_model_ref over fixture models.json" },
  "bin/lib/providerkeyslib": { mode: "direct", owner: "providerkeys", note: "#666: the parse owner's topic modules (refuse, parsewire, pkparse, translate, modelindex, modelref, stale, reportstate) — the entry sources them from its own dir; every suite sources the repo files, so the tracer scores them directly" },
  "bin/lib/render.sh": { mode: "direct", owner: "render", note: "executes render_template (placeholder wiring, surviving-placeholder exit 3)" },
  "bin/lib/seamcontract.sh": { mode: "direct", owner: "seamcontract", note: "#364: the container-boundary seam facts declare once (data emitters, per-template render values, AFK wiring values); the negative scan re-flags any converted consumer that re-declares a contract-owned literal" },
  "bin/lib/secretgate.sh": { mode: "direct", owner: "secretgate", note: "executes the key-shape matchers over fixture payloads" },
  "bin/lib/sentences.sh": { mode: "direct", owner: "sentences", note: "#194: direct unit tests of the module contract (was refusaltable-only, which is template-side lockstep)" },
  "bin/lib/shipmanifestlib": { mode: "direct", owner: "shipmanifest-topology", note: "#828: the shipped-set owner's generated-file module (topology, required, ship, verify) — the entry sources them from its own dir; shipmanifest-topology runs them over source-tree and consumer fixtures" },
  "bin/lib/shipmanifest.sh": { mode: "direct", owner: "shippedmanifest", note: "executes ship/verify/remove over fixture repos" },
  "bin/lib/statsize.sh": { mode: "direct", owner: "statsize", note: "executes the GNU-first size collection over fixture paths (#152)" },
  "bin/lib/storebootstrap.sh": { mode: "direct", owner: "storebootstrap", note: "#359: the interactive store bootstrap (hidden read -rs prompts under set +x, providers.json derived via proxylifecycle.mjs bootstrap from a pre-proxy models.json, forwards.env written through the FORWARDABLE_NAMES allowlist, never a provider key name); sourced via the bin/bootstrap-store.sh entrypoint — the lib source() seam is exercised directly for the forwards refusal" },
  "bin/lib/tsname.sh": { mode: "direct", owner: "tsname", note: "#242: differential sanitizer matrix (bash owner vs the entrypoint's sh floor), idempotency, the launcher --name refusal/acceptance contract, seam bytes" },
  "bin/lib/tuirender.sh": { mode: "direct", owner: "interactiveslice", note: "#665: the tui render module — the #128 suite reads the render line, drives the render through a fixture skeleton and byte-asserts the baked model/thinking/image values" },
  "bin/lib/gitleakspin.sh": { mode: "direct", owner: "gitleakspin", note: "#498: executes the notice/refresh/report over a seeded cache with stubbed gh/curl (TTL window, lock race, offline, stream containment, launcher probe arms, call-site wiring)" },
  "bin/lib/tpl": { mode: "direct", owner: "templategolden", note: "golden byte-compares of rendered template output; consumers lockstep in herdr*/envcheck/providerkeys/keygate/launchersphase suites" },
  "bin/afk.sh": { mode: "direct", owner: "afklive", note: "#319: end-to-end launcher contract (decorated log, run-end report, child rc passthrough); launcherexit also exercises the launcher-owned refusal path" },
  "bin/tui.sh": { mode: "direct", owner: "launcherexit", note: "#319: passthrough exec, --attach/-- verbatim forwarding, and the launcher-owned refusals" },
  "bin/init-repo.sh": { mode: "direct", owner: "init-repo-behavior", note: "#194: behavioral tests of the orchestrator (flags, refusal ordering, dispatch-before-docker); argparse/init-repo-static are the static supplements" },
  "bin/bootstrap-store.sh": { mode: "direct", owner: "storebootstrap", note: "#359: thin entrypoint (arg parsing + REPO_ROOT anchor) — the behavior lives in the lib module; the owner suite spawns it from a fixture repo while keeping the suite cwd, so the copy the tracer sees is the fixture's" },
  "bin/migrate-proxy-stage1.sh": { mode: "direct", owner: "credential-proxy/test/proxylifecycle/proxylifecycle", note: "#328: host-side migration to proxy mode (dry-run first, store outside the repo, models.json to llmproxy, .env trimmed); refusalshape holds the refusal-site re-freeze; #359: no .env + live store is a clean nothing-to-migrate, no .env + no store names bin/bootstrap-store.sh; owner moved to the service folder" },
  "bin/afk-doctor.sh": { mode: "direct", owner: "afkdoctor", tracerBlind: true, note: "#355: state-machine tests over stubbed launchctl/crontab/probe shims; the suite's spawns construct a fresh child env (the tracer's BASH_ENV never reaches them) and execute a byte-identical fixture copy of this module under a fixture-tree path, which the tracer's repo-only attribution (bin/* under the repo root) discards anyway — the copy is the substitute measurement, the same bytes executed; the opt-in E2E stanza on a scheduler host is the only direct execution of the repo file" },
  "bin/lib/afkdoctorlib": { mode: "direct", owner: "afkdoctor", note: "#355/#666: the doctor's topic modules (common, pin, launchd, cron, age+cache, resolve, probe, check, hook, wire) — the entry bin/afk-doctor.sh sources them from its own REPO_ROOT, and the owner suite copies the whole set into its fixture trees and executes the copies, so the tracer's repo-only attribution scores them like the entry (bin/afk-doctor.sh's tracerBlind note carries the why)" },
  "bin/report.sh": { mode: "direct", owner: "report", note: "#423: one run writes the code-health and tests+coverage reports; stubbed repowise/npm/bashcov pin the pass/fail/skip mapping, --only narrowing, the stamped output directory and its collision suffix" },
  "bin/side-worktree.sh": { mode: "direct", owner: "worktreelock", note: "#994: creates a side worktree under .scratch/ on work/<name>, locked so no prune can drop it; the real script runs against a throwaway repo and survives a prune" },
  "bin/lib/gitshim": { mode: "direct", owner: "worktreelock", note: "#999: the PATH shim that upgrades sandcastle's single-force worktree remove so a locked per-run worktree is still cleaned up; the real git runs against a throwaway repo" },
  "bin/worktree-rm.sh": { mode: "direct", owner: "worktreelock", note: "#999: the explicit unlock-and-remove of a locked worktree; run against a throwaway repo" },
  "bin/lib/reportlib": { mode: "direct", owner: "report", note: "#666: the report owner's topic modules (markers, repowise, health, coverage, hostrender, summary) — the entry sources them from its own dir; the report suite runs the repo entry, so the tracer scores them directly" }, "bin/lib/repowisepin.sh": { mode: "direct", owner: "repowisepin", note: "#690: the one extractor of the repowise pin from the image template — the owner suite sources it against the real template and fixtures with a missing, duplicated and malformed ARG line" },
  "bin/vito.sh": { mode: "direct", owner: "vitoscript", note: "#494: the launcher's two modes — the usage text, the exit-2 refusals, cockpit-by-implication and the root anchor run offline; the steward it starts is vito/back-end/test/server's subject, and the page is the host runbook's" }, "bin/lib/vitolib": { mode: "direct", owner: "vitoscript", note: "#666: the vito launcher's topic modules (fail, net, proc, servers, ui) — the entry sources them from its own dir; the owner suite executes the repo entry, so the tracer scores them directly" },
  "push.config.sh": { mode: "direct", owner: "pushconfig", note: "#194: assignments-only shape + no-side-effects test (was untested)" },
  "comment-gate/src/nocomments.mjs": { mode: "direct", owner: "comment-gate/test/nocomments", note: "#277: differential lexer fixtures against real bash/awk/node/python3 (hash word-boundary, regex literals, strings, heredocs, block scalars), staged/index scoping, fix fail-safes (#275 refusals); #422: relocated from bin/lib into the gate's own host-only folder" },
  "comment-gate/src/nocomments": { mode: "direct", owner: "comment-gate/test/nocomments", note: "#407: the gate's single-purpose modules (spans/lang/git/scanners/allowlist/findings/fix/commands) behind the thin entry; #422: the owner suite covers the package through the entry's differential fixtures and hook e2e, from comment-gate/test/" },
};
const relOf = ({ owner }) => (owner.includes("/") ? `${owner}.test.mjs` : [...["bin/lib/test", "bin/lib/tpl/test", "bin/lib/ccnscanlib/test", "bin/test", ".github/scripts/test", "guards", "payload"], "test"].map((d) => `${d}/${owner}.test.mjs`).find((p) => existsSync(resolve(ROOT, p))) ?? `test/${owner}.test.mjs`);
test("#194 the map covers exactly the module surface — no drift, no silence", () => {
  const libFiles = readdirSync(LIB)
    .filter((f) => f !== "tpl" && f !== "test" && !f.startsWith("."))
    .sort()
    .map((f) => `bin/lib/${f}`);
  const entrypoints = readdirSync(BIN)
    .filter((f) => f.endsWith(".sh"))
    .sort()
    .map((f) => `bin/${f}`);
  const expected = [...libFiles, "bin/lib/tpl", "comment-gate/src/nocomments.mjs", "comment-gate/src/nocomments", ...entrypoints, "push.config.sh"].sort();
  const mapped = Object.keys(MAP).sort();
  assert.deepEqual(
    mapped,
    expected,
    "the map must cover exactly bin/lib/* + bin/lib/tpl + the comment gate's host-only folder (#422) + every bin/*.sh entrypoint + push.config.sh",
  );
});

test("#194 every entry's owner test file exists and references the module", () => {
  const entries = Object.entries(MAP);
  for (const [mod, entry] of entries) {
    assert.ok(existsSync(resolve(ROOT, relOf(entry))), `${mod}: owner ${entry.owner}.test.mjs must exist`);
  }
  const texts = readAllFiles(ROOT, [...new Set(entries.map(([, e]) => relOf(e)))]);
  for (const [mod, entry] of entries) {
    const bytes = texts.get(relOf(entry)).toString("utf8");
    const needle = mod.startsWith("bin/") ? mod.split("/").pop() : mod;
    assert.ok(
      bytes.includes(needle),
      `${mod}: owner test/${entry.owner}.test.mjs must reference "${needle}" — a rename on either side must fail here`,
    );
  }
});

test("#317 the summary writer's tracer-blind copy is held in lockstep with the map's tracerBlind field", () => {
  const writer = readFileSync(resolve(ROOT, "harness", "lib", "bashcov.sh"), "utf8");
  const m = writer.match(/^TRACER_BLIND_FILES="(.*)"$/m);
  assert.ok(m, 'harness/lib/bashcov.sh must carry a machine-extractable TRACER_BLIND_FILES="..." line (the render-time copy)');
  const listed = m[1].trim().split(/\s+/).sort();
  const mapped = Object.keys(MAP).filter((mod) => MAP[mod].tracerBlind).sort();
  assert.deepEqual(
    listed,
    mapped,
    "the writer's render-time copy must equal the map's tracerBlind set exactly — add a module to both or neither",
  );
  for (const mod of mapped) {
    assert.match(MAP[mod].note, /tracer/, `${mod}: a tracerBlind entry's note must explain the distortion — the map is the per-module why`);
  }
});

test("#399 the navigator doc names exactly the mapped surface — every MAP key, no module the map does not know", () => {
  const doc = readFileSync(resolve(ROOT, "docs", "architecture", "host-tree.md"), "utf8");
  const named = new Set(
    [...doc.matchAll(/`([^`\n]+)`/g)]
      .map((m) => m[1])
      .filter((span) => !/\/test\/\S+\.test\.mjs$/.test(span))
      .filter((span) => /^bin\/\S+$/.test(span) || /^comment-gate\/\S+$/.test(span) || span === "push.config.sh")
      .map((span) => (span.startsWith("bin/lib/tpl/") ? "bin/lib/tpl" : span)),
  );
  assert.deepEqual(
    [...named].sort(),
    Object.keys(MAP).sort(),
    "docs/architecture/host-tree.md must name every MAP key (one row per module, full path in backticks) and no bin/ or comment-gate/ path that is not a MAP key — the navigator doc and the coverage census are one registry; add the row and the MAP entry in the same change",
  );
});

test("#194 no silent gaps: a non-direct entry must say why, and what would change it", () => {
  for (const [mod, entry] of Object.entries(MAP)) {
    if (entry.mode !== "direct") {
      assert.ok(
        typeof entry.note === "string" && entry.note.length >= 12,
        `${mod}: mode "${entry.mode}" requires a substantive note`,
      );
    }
    assert.ok(["direct", "indirect"].includes(entry.mode), `${mod}: unknown mode "${entry.mode}"`);
  }
});

test("#480 envcheck pairing: the owner suite drives the module — it sources the module and executes its gate functions, and the module answers a behaviour probe (not a name mention)", () => {
  const family = ["envcheck.test.mjs", "envcheck-helpers.mjs", ...readdirSync(join(ROOT, "bin", "lib", "test")).filter((f) => /^envcheck-.+\.test\.mjs$/.test(f)).sort()];
  const owner = family.map((f) => readFileSync(resolve(ROOT, "bin", "lib", "test", f), "utf8")).join("\n");
  assert.match(owner, /source "\$LIB" \|\| exit 9/, "the envcheck suite family must source the module under test — that execution channel is what the pairing claims (#667 split it into the entry + topic siblings over envcheck-helpers.mjs)");
  for (const fn of [
    "env_secret_problem",
    "env_check_forward_names",
    "env_refuse_proxy_provider_env_entries",
    "env_refuse_proxy_provider_forward_entries",
    "env_refuse_proxy_valued_nonprovider_entries",
    "env_assert_key_agreement",
    "normalize_env_value",
  ]) {
    assert.ok(owner.includes(fn), `the envcheck suite family must exercise ${fn} — a name mention alone does not pair the owner to the module`);
  }
  const dir = mkdtempSync(join(tmpdir(), "libcoveragemap-envcheck-"));
  const envf = join(dir, ".env");
  writeFileSync(envf, 'GH_TOKEN="va"l"\n');
  try {
    const probe = spawnSync(
      "bash",
      ["-c", 'source "$1" || exit 9\nprintf "%s\\n" "$(env_secret_problem "$2" MISSING_NAME)"\nprintf "%s\\n" "$(env_secret_problem "$2" GH_TOKEN)"\nnormalize_env_value \'  "quoted val"  \'', "probe", resolve(ROOT, "bin", "lib", "envcheck.sh"), envf],
      { encoding: "utf8" },
    );
    assert.equal(probe.status, 0, probe.stderr);
    assert.deepEqual(
      probe.stdout.trim().split("\n"),
      ["missing", "quoted", "quoted val"],
      "sourcing bin/lib/envcheck.sh must yield observable behaviour (a classification verdict and a normalized value), not just a clean source",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const PROXY_SPLIT = ["proxylifecycle/proxylifecycle-shared.mjs", "proxylifecycle/proxylifecycle-derive.mjs", "proxylifecycle/proxylifecycle-store.mjs", "proxylifecycle/proxylifecycle-config.mjs", "proxylifecycle/proxylifecycle-validate.mjs", "proxylifecycle/proxylifecycle-docker.mjs", "proxylifecycle/proxylifecycle-postmortem.mjs", "proxylifecycle/proxylifecycle-lifecycle.mjs", "proxylifecycle/proxylifecycle-migrate.mjs", "proxylifecycle/proxylifecycle-bootstrap.mjs", "proxylifecycle/proxylifecycle-smoke.mjs", "proxylifecycle/proxylifecycle-cli.mjs", "proxylifecycle/proxylifecycle-egress.mjs"];
const BROKER_SPLIT = [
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
const MOVED_MODULES = ["diffcovmoved.mjs", "diffcovremoved.mjs", "diffcovtrailers.mjs", "diffcovmovedscope.mjs"]; const FREEIDS_MODULES = ["freeids.mjs", "freeidsglobals.mjs", "freeidsparse.mjs", "freeidsscope.mjs"]; const SYNC_SPLIT = ["afksync/afksync-base.mjs", "afksync/afksync-bounded.mjs", "afksync/afksync-containerveto.mjs", "afksync/afksync-gatelog.mjs", "afksync/afksync-capturefiles.mjs", "afksync/afksync-capturerun.mjs", "afksync/afksync-coveragegate.mjs", "afksync/afksync-coveragerefusal.mjs", "afksync/afksync-deepgate.mjs", "afksync/afksync-deeprecord.mjs", "afksync/afksync-domains.mjs", "afksync/afksync-egress.mjs", "afksync/afksync-endofrun.mjs", "afksync/afksync-freeids.mjs", "afksync/afksync-freshness.mjs", "afksync/afksync-gates.mjs", "afksync/afksync-gatetree.mjs", "afksync/afksync-imageown.mjs", "afksync/afksync-landing.mjs", "afksync/afksync-merge.mjs", "afksync/afksync-mergedtree.mjs", "afksync/afksync-rebase.mjs", "afksync/afksync-reconcile.mjs", "afksync/afksync-refusal.mjs", "afksync/afksync-runpath.mjs", "afksync/afksync-shape.mjs", "afksync/afksync-staging.mjs", "afksync/afksync-suitecfg.mjs", "afksync/afksync-suiterun.mjs", "afksync/afksync-wholetree.mjs"]; const LADDER_SPLIT = ["herdr/herdr-ladder-channel.mjs", "herdr/herdr-ladder-tier.mjs", "herdr/herdr-ladder-wire.mjs"];
const ADVISOR_MODULES = ["commands.ts", "context.ts", "index.ts", "model.ts", "outcomes.ts", "session.ts"];

const SUBAGENT_MODULES = [
  "agents.ts",
  "chain.ts",
  "concurrency.ts",
  "details.ts",
  "execute.ts",
  "format-tool-call.ts",
  "format.ts",
  "gate.ts",
  "index.ts",
  "limits.ts",
  "output.ts",
  "parallel.ts",
  "render-call.ts",
  "render-chain.ts",
  "render-parallel.ts",
  "render-result.ts",
  "render-shared.ts",
  "render-single.ts",
  "runner.ts",
  "schemas.ts",
  "single.ts",
  "spawn.ts",
  "temp-prompt.ts",
  "tool.ts",
  "types.ts",
];

const JS_MAP = {
  "afk-run/src/afklock.mjs": { mode: "direct", owner: "afk-run/test/afklock", note: "imports the lock module; advisory-lock contention and staleness paths run in-process" },
  "afk-run/src/afkqueue.mjs": { mode: "direct", owner: "afk-run/test/afksyncrunner/afksyncrunner-funnel", note: "imports pickNext/staging helpers in-process (#476: also spawned as a child in the sync path — V8 coverage follows both)" }, "afk-run/src/diffcovscope.mjs": { mode: "direct", owner: "afk-run/test/diffcov", via: "diffcov.mjs", note: "#735: split from diffcov.mjs, exercised through the scorer suite" }, "afk-run/src/diffcovdiff.mjs": { mode: "direct", owner: "afk-run/test/diffcov", via: "diffcov.mjs", note: "#735: split from diffcov.mjs, exercised through the scorer suite" }, "afk-run/src/diffcovjudge.mjs": { mode: "direct", owner: "afk-run/test/diffcov", via: "diffcov.mjs", note: "#735: split from diffcov.mjs, exercised through the scorer suite" }, "afk-run/src/diffcovpass.mjs": { mode: "direct", owner: "afk-run/test/diffcov", via: "diffcov.mjs", note: "#735: split from diffcov.mjs, exercised through the scorer suite" }, "afk-run/src/diffcovrefuse.mjs": { mode: "direct", owner: "afk-run/test/diffcov", via: "diffcov.mjs", note: "#735: split from diffcov.mjs, exercised through the scorer suite" }, ...Object.fromEntries(MOVED_MODULES.map((m) => [`afk-run/src/${m}`, { mode: "direct", owner: "afk-run/test/diffcovmoved", via: "diffcov.mjs", note: "#875: the moved-line exemption of the changed-line scorer, exercised in-process and through the scorer over fixture git repos with Moved-from trailers" }])), ...Object.fromEntries(FREEIDS_MODULES.map((m) => [`afk-run/src/${m}`, { mode: "direct", owner: "afk-run/test/freeids", via: "freeids.mjs", note: "#874: the free-identifier checker runs as a child of the owner suite (node --expose-internals) over fixture git repos and the repo's own judged set; V8 coverage follows the child" }])),
  "afk-run/src/afksync.mjs": { mode: "direct", owner: "afk-run/test/afksyncrunner/afksyncrunner-landing", note: "imports endOfRunSync/classifyMergeFailure in-process; the afkqueue suite's fixture module pins the STAGING_BRANCH constant against it" },
  "afk-run/src/diffcov.mjs": { mode: "direct", owner: "afk-run/test/diffcov", note: "imports the changed-line scorer in-process over fixture git repos with real V8 captures and hand-written lcov — the four pinned verdicts (#654) plus scope/remap pins" },
  "afk-run/src/humanonlymounts.mjs": { mode: "direct", owner: "afk-run/test/humanonlymounts", note: "#698: derives the read-only mount set from the human-only path set (surface, directory canonicalization, fail-closed shapes) and classifies a transcript's write denial; the real-docker arm of the same suite proves the four mutations are refused" },
  "afk-run/src/humanonlydenial.mjs": { mode: "direct", owner: "afk-run/test/humanonlymounts-denial", note: "#698: humanOnlyDenial — the transcript evidence that the read-only lock refused a write (call/result correlation, mount-denial token, write intent, the four mutations and the negatives that stay ordinary failures)" },
  "afk-run/src/sessionrecord.mjs": { mode: "direct", owner: "afk-run/test/sessionrecord", note: "#698: sessionrecord — the host session's own record: the final turn's error, the transcripts the human-only denial is derived from, and the observed tool calls (attempts) kept only for a silent session's rejection" },
  "afk-run/src/watchdogcapture.mjs": { mode: "direct", owner: "afk-run/test/watchdogcapture", note: "#700: the silent-session capture seam — the stream line that resets the runner's watchdog, the last tool call, the abnormal-close sample, the observation-only reading, the JSON artifact and the durable note (redaction included)" },
  "afk-run/src/watchdog-sample.mjs": { mode: "direct", owner: "afk-run/test/watchdog-sample", note: "#700: the in-container sampler — /proc stat parsing (parenthesised comm), the agent tree, a two-read CPU/write delta, fd targets and recent files; the CLI arm runs against a fake proc root so no docker is needed" },
  "afk-run/src/watchdogproc.mjs": { mode: "indirect", owner: "afk-run/test/watchdog-sample", note: "#700: the /proc reader — parenthesised stat parsing, io counters, cmdline/cwd/fd targets, bounded command text and a byte-capped tail; exercised through the sampler's fake proc root" },
  "afk-run/src/watchdogtree.mjs": { mode: "indirect", owner: "afk-run/test/watchdog-sample", note: "#700: the tree walker — process census, agent detection (`pi -p --mode json`), descendant closure, recent-file scan and the tick/byte delta; exercised through the sampler's fake proc root" },
  "afk-run/src/watchdogevidence.mjs": { mode: "indirect", owner: "afk-run/test/watchdogcapture", note: "#700: the capture record — watchdog matcher, stream clock, observation-only reading, honest idle baseline, floor context, artifact path and write; exercised through the capture seam" },
  "afk-run/src/watchdogreport.mjs": { mode: "indirect", owner: "afk-run/test/watchdogartifact", note: "#700: the durable copy — secret redaction, process/file rows, provenance note, outbox append and the night-report line; exercised by the artifact/outbox test" },
  "afk-run/src/afkq/afkq-earlyabsorb.mjs": { mode: "direct", owner: "test/afkearlyabsorb", note: "#854: early absorb at the ticket boundary, exercised on real git fixtures" }, "afk-run/src/afkgit.mjs": { mode: "direct", owner: "afk-run/test/afkqueue", via: "afkqueue.mjs", note: "#819: extracted from afkqueue.mjs, exercised through the queue suites" }, "afk-run/src/afkgatemount.mjs": { mode: "direct", owner: "afk-run/test/afkgatemount", via: "afkgatemount.mjs", note: "#838: the whole-tree gate's mounted-tree check" }, "afk-run/src/afkbugbody.mjs": { mode: "direct", owner: "afk-run/test/afkqueue", via: "afkqueue.mjs", note: "#819: extracted from afkqueue.mjs, exercised through the queue suites" }, "afk-run/src/afkmergebug.mjs": { mode: "direct", owner: "afk-run/test/afkqueue", via: "afkqueue.mjs", note: "#819: extracted from afkqueue.mjs, exercised through the queue suites" }, "afk-run/src/afkoutcome.mjs": { mode: "direct", owner: "afk-run/test/afkqueue", via: "afkqueue.mjs", note: "#819: extracted from afkqueue.mjs, exercised through the queue suites" }, "afk-run/src/scopenotice.mjs": { mode: "direct", owner: "afk-run/test/scopenotice", note: "#676: imports the declared-scope parser and classifier in-process over fixture bodies and a stubbed spawn; the CLI arm is spawned by bin/lib/afksync.sh --preflight, which V8 coverage follows into the same file" }, "afk-run/src/afkblame.mjs": { mode: "direct", owner: "afk-run/test/afkqueue-attribution", note: "#710: refusalBlame — the own/inherited/unattributed verdict a refusal is judged by, extracted from afkqueue.mjs" }, "afk-run/src/afkparked.mjs": { mode: "direct", owner: "afk-run/test/afkqueue-parked", note: "#710: the park ref move, its journal and its reconcile, and the parked landing through endOfRunSync" }, "afk-run/src/afkparked-lib.mjs": { mode: "direct", owner: "afk-run/test/afkparked-entry", via: "afkparked.mjs", note: "#911: the parked-branch library, split from the land entry so the queue cluster imports no module that imports afkqueue" }, "afk-run/src/afkred.mjs": { mode: "direct", owner: "afk-run/test/afkred", note: "#820: classifyRed — a session is red only when it fails on the tip and a rerun and passes on the base, all against one pinned main" }, "afk-run/src/afkparkdecline.mjs": { mode: "direct", owner: "afk-run/test/afkqueue-strandbase", note: "#878: the declined-park line and the #879 stop for a spent-budget refusal that cannot park" }, "afk-run/src/afkq/afkq-banner.mjs": { mode: "direct", owner: "afk-run/test/afkqueue-banners", note: "#885: the launcher-owned start and terminal ISSUE lines and their pairing at every exit path" }, "afk-run/src/afkq/afkq-scopeguard.mjs": { mode: "direct", owner: "afk-run/test/afkq/afkq-scopeguard", note: "#865: the pick-time refusal of a declared scope that meets the human-only lock" }, "afk-run/src/afkq/afkq-umbrella.mjs": { mode: "direct", owner: "afk-run/test/afkqueue-umbrella", note: "#876: the pick-time umbrella check" }, "afk-run/src/afkparkrelabel.mjs": { mode: "direct", owner: "afk-run/test/afkparkrelabel", note: "#821: startup relabel of a ready-for-agent ticket whose parked basket is unlanded" }, "afk-run/src/afkepilogue.mjs": { mode: "direct", owner: "afk-run/test/afkepilogue", note: "#693: the ready-for-human handoff, exit stash and refusal marker, run from the exit funnel" }, "afk-run/src/afkpick.mjs": { mode: "direct", owner: "afk-run/test/afkqueue-stagedpick", note: "#822: the staged set and the parked blockers pickNext judges a ticket by" }, "afk-run/src/afkparkflow.mjs": { mode: "direct", owner: "afk-run/test/afkqueue-parked", note: "#710: the queue-facing park flow — classify, park, file the parked bug, relabel the ticket, reconcile at startup" }, "afk-run/src/afkdeepgate.mjs": { mode: "direct", owner: "afk-run/test/afksyncrunner/afksyncrunner-landing", via: "afksync.mjs", note: "#853: deep-gate refusal text and network signature, split from afksync.mjs, exercised through the deep-gate suite" },
  "credential-proxy/src/forwards.mjs": { mode: "direct", owner: "credential-proxy/test/forwards", note: "imports the forwardable-names allowlist; every refusal shape is in-process" },
  "credential-proxy/src/proxylifecycle/proxylifecycle.mjs": { mode: "direct", owner: "credential-proxy/test/proxylifecycle/proxylifecycle", note: "the entry re-exports the split siblings; the entry suite byte-pins the .sandcastle twin and the stage-1 wiring" },
  ...Object.fromEntries(SYNC_SPLIT.map((m) => [`afk-run/src/${m}`, { mode: "direct", owner: "afk-run/test/afksyncrunner/afksyncrunner-landing", via: "afksync.mjs", note: "#727: split out of afksync.mjs by responsibility, reached through the barrel the runner suites import" }])), ...Object.fromEntries(PROXY_SPLIT.map((m) => [`credential-proxy/src/${m}`, { mode: "direct", owner: "credential-proxy/test/proxylifecycle/proxylifecycle", via: "proxylifecycle.mjs", note: "each topic suite imports its sibling directly, so a rename fails the suite's own import; the shared fixture kit (test/proxylifecycle-fixture.mjs) carries the docker/config fakes" }])), ...QUEUE_JS_ENTRIES,
  "herdr/src/herdr-broker/herdr-broker.mjs": { mode: "direct", owner: "herdr/test/herdrbroker/herdrbroker", note: "imported by path — the entry resolves its siblings from its own directory, the same file set src/ ships, so a broken sibling fails the suite's own import; herdrrestore byte-pins the live twin (#590: the tmpdir copies are gone, so the runner's coverage report keys the execution here)" },
  ...Object.fromEntries(BROKER_SPLIT.map((m) => [`herdr/src/${m}`, { mode: "direct", owner: "herdr/test/herdrbroker/herdrbroker", via: "herdr-broker/herdr-broker.mjs", note: "reached through the entry's relative imports — the suite imports herdr/src/herdr-broker/herdr-broker.mjs directly, so a sibling rename fails the suite's own import; the runner's coverage report keys the execution at herdr/src (#590) and shippedmanifest pins the shipped set" }])),
  "herdr/src/herdr/herdr-ladder.mjs": { mode: "direct", owner: "herdr/test/herdrladder", note: "imports the ladder in-process; callerhandles re-pins the handle table; #662's cleave keeps the export surface on the entry and the suite pins the entry + siblings byte-identical to their .sandcastle twins" },
  ...Object.fromEntries(LADDER_SPLIT.map((m) => [`herdr/src/${m}`, { mode: "direct", owner: "herdr/test/herdrladder", via: "herdr/herdr-ladder.mjs", note: "reached through the entry's relative imports — the suite imports herdr/src/herdr/herdr-ladder.mjs directly, so a sibling rename fails the suite's own import; templategolden freezes the rendered bytes and shippedmanifest pins the shipped set" }])),
  "herdr/src/herdr/herdr-working.mjs": { mode: "direct", owner: "herdr/test/herdrworking", note: "imported in-process (#590); the M12 child-process fixture still executes a byte-identical tmpdir copy — the module must resolve its own dir — which v8tolcov attributes back by content hash or unique basename (#476)" },
  "tui-run/src/pipatch-cli.mjs": { mode: "direct", owner: "tui-run/test/pipatch", note: "spawns node on the source per case and exercises the re-exported verify/VERIFY_CHECKS in-process; the suite byte-pins the assembled twin against the split sources (#665 split; the entry renamed off the payload basename so the orphan twin's diff lines stay out of scope, #476)" },
  "tui-run/src/pipatch-shared.mjs": { mode: "direct", owner: "tui-run/test/pipatch", via: "pipatch.mjs", note: "reached through the entry's relative import — the suite imports the entry directly, so a sibling rename fails the suite's own import; the assembled payload carries the same helpers (#665 split)" },
  "tui-run/src/pipatch-verify.mjs": { mode: "direct", owner: "tui-run/test/pipatch", via: "pipatch.mjs", note: "reached through the entry's re-export — pipatch-verify.test.mjs drives the checks in-process and the rendered payload's verify run exercises them again inside the image build (#665 split)" },
  "tui-run/src/tui-setup.mts.tpl": { mode: "direct", owner: "herdr/test/herdrrestore/herdrrestore", note: "the piSyncHooks module (session dir, onSandboxReady id publish, extension re-sync); herdrrestore pins the id hook per surface and templategolden freezes the render" },
  "tui-run/src/tui.mts.tpl": { mode: "direct", owner: "templategolden", note: "golden byte-compares the rendered output; herdrbroker and herdrrestore carry the twin-side pins" },
  "tui-run/src/tui-attachgate.mts.tpl": { mode: "direct", owner: "tui-run/test/attachgate", note: "the --attach exec module (attachAndExit); the attachgate suite pins the argv and teardown shape, and templategolden freezes the render" },
  "tui-run/src/tui-herdr.mts.tpl": { mode: "direct", owner: "herdr/test/herdrbroker/herdrbroker-tui", note: "the herdr channel (broker start + HERDR_* delivery); herdrbroker-tui pins the gate, the env contract and BROKER_LOG resolution, templategolden the render" },
  "tui-run/src/tui-launch.mts": { mode: "direct", owner: "herdr/test/herdrbroker/herdrbroker-tui", note: "runSession (container, tmux wrap, env merge, teardown); herdrbroker-tui pins the ordering + env merge, interactiveslice the image bake, templategolden the render" },
  "tui-run/src/tui-tailscale.mts": { mode: "direct", owner: "tui-run/test/tailscalepoll", note: "the placeholder-free tailscale poller in byte-identity mode; the suite extracts and reruns the block with expired deadlines" },
  "vmguard/src/vmguard.mjs": { mode: "direct", owner: "vmguard/test/vmguard", note: "imports the guard in-process; the container-side entry is the rendered twin" },
  "vmguard/src/vmguard-docker.mjs": { mode: "direct", owner: "vmguard/test/vmguard-sampling", note: "the docker seam (defaultRun spawn, result wrapper, STATS_FORMAT + parseStatsLines); the sampling suite imports the parser directly and pins the entry re-export" },
  "vito/orchestrator/spawn-one.mjs": { mode: "direct", owner: "vito/orchestrator/test/spawn-one", via: "spawn-one.mjs", note: "the entry re-exports the split spawner; the suite imports the shared default and drives full runs through the re-exported runSpawn (macOS-only provider gap is #479, not coverage)" },
  "vito/orchestrator/src/spawn-args.mjs": { mode: "direct", owner: "vito/orchestrator/test/spawn-one-args", note: "the spawn argv parser, usage refusals and container-name safety run in-process (#663 split of spawn-one.mjs)" },
  "vito/orchestrator/src/run-queue.mjs": { mode: "direct", owner: "vito/back-end/test/supervisor", note: "the slot cap, queue order, queued-record writer and restart reconcile run in-process through the supervisor suite against a temp runs dir" },
  "vito/orchestrator/src/spawn-cancel.mjs": { mode: "direct", owner: "vito/orchestrator/test/cancel", note: "the abort state machine and signal-handler install/drop run in-process against real listeners (#663 split of spawn-one.mjs)" },
  "vito/orchestrator/src/spawn-pi.mjs": { mode: "direct", owner: "vito/orchestrator/test/spawn-one-args", note: "the pi command builder's quoting and the session-id extraction are pinned in-process (#663 split of spawn-one.mjs)" },
  "vito/orchestrator/src/spawn-git.mjs": { mode: "direct", owner: "vito/orchestrator/test/spawn-one-git", note: "runGit, base-branch resolution, branch refusals and session capture run against a temp git repo (#663 split of spawn-one.mjs)" },
  "vito/orchestrator/src/spawn-runagent.mjs": { mode: "direct", owner: "vito/orchestrator/test/spawn-one", via: "spawn-one.mjs", note: "the agent run state machine drives a fake sandbox handle end-to-end through the re-exported runSpawn (#663 split of spawn-one.mjs)" },
  "vito/orchestrator/src/spawn-run.mjs": { mode: "direct", owner: "vito/orchestrator/test/spawn-one", via: "spawn-one.mjs", note: "runSpawn lands records, events and worktrees against fake sandbox handles, driven through the re-exported surface (#663 split of spawn-one.mjs)" },
  "vito/orchestrator/src/spawn-cli.mjs": { mode: "direct", owner: "vito/orchestrator/test/spawn-one-attachments", note: "makeProviderFactory's docker argv, mounts and attachment volumes are exercised in-process; the proxy suite drives its proxy start over real sockets (#663 split of spawn-one.mjs)" },
  "vito/orchestrator/src/spawn-main.mjs": { mode: "direct", owner: "vito/orchestrator/test/spawn-one-cli", note: "main's CLI path runs in-process over temp repos, plus the exec'd entry child against real argv (#663 split of spawn-one.mjs)" },
  "vito/orchestrator/src/attachments.mjs": { mode: "direct", owner: "vito/orchestrator/test/attachments", note: "#519: imports the attachment staging/mount/preamble surface in-process" },
  "vito/orchestrator/src/events.mjs": { mode: "direct", owner: "vito/orchestrator/test/events", note: "imports the event envelope in-process" },
  "vito/orchestrator/src/default-model.mjs": { mode: "direct", owner: "vito/orchestrator/test/spawn-one", note: "#518: the one hand-maintained model default; spawn-one's entry suite pins the re-export lockstep and the bare-id shape" },
  "vito/orchestrator/src/provider.mjs": { mode: "direct", owner: "vito/orchestrator/test/provider", note: "imports the provider registry in-process — the entry re-exports the split siblings (#663 split into mounts/args/shutdown/docker/exec/create)" },
  "vito/orchestrator/src/provider-mounts.mjs": { mode: "direct", owner: "vito/orchestrator/test/provider", via: "provider.mjs", note: "mount-path resolution (sandbox home/repo dirs, user and file-mount parents) runs in-process through the provider suite's argv and mount cases (#663 split of provider.mjs)" },
  "vito/orchestrator/src/provider-args.mjs": { mode: "direct", owner: "vito/orchestrator/test/provider", via: "provider.mjs", note: "docker run argv composition is pinned in-process through the provider suite (#663 split of provider.mjs)" },
  "vito/orchestrator/src/provider-shutdown.mjs": { mode: "direct", owner: "vito/orchestrator/test/provider", via: "provider.mjs", note: "the signal-handler shutdown registration runs in-process through the provider suite's lifecycle cases (#663 split of provider.mjs)" },
  "vito/orchestrator/src/provider-docker.mjs": { mode: "direct", owner: "vito/orchestrator/test/provider", via: "provider.mjs", note: "dockerExec and the image uid probe are exercised through the provider suite's faked docker (#663 split of provider.mjs)" },
  "vito/orchestrator/src/provider-exec.mjs": { mode: "direct", owner: "vito/orchestrator/test/provider", via: "provider.mjs", note: "the exec-handle surface (makeHandle and its helpers) is driven through the provider suite's fake sandbox handles (#663 split of provider.mjs)" },
  "vito/orchestrator/src/provider-create.mjs": { mode: "direct", owner: "vito/orchestrator/test/provider", via: "provider.mjs", note: "createVitoContainer's label set and create flow run through the provider suite over the faked docker (#663 split of provider.mjs)" },
  "vito/orchestrator/src/proxy.mjs": { mode: "direct", owner: "vito/orchestrator/test/proxy", note: "imports the proxy surface in-process" },
  "vito/orchestrator/src/run-record.mjs": { mode: "direct", owner: "vito/orchestrator/test/run-record", note: "imports the run-record writer in-process" },
  "vito/back-end/src/events.mjs": { mode: "direct", owner: "vito/back-end/test/events", note: "imports the replay/tail helpers and drives them over a temp NDJSON log, including the torn-last-line case" },
  "vito/back-end/src/models.mjs": { mode: "direct", owner: "vito/back-end/test/models", note: "#518: the host store projection — order, labels, descriptions, embedded-slash ids, missing/malformed stores and the per-request reread in-process, the /api/v1/models route over real HTTP" },
  "vito/back-end/src/cockpit.mjs": { mode: "direct", owner: "vito/back-end/test/cockpit", note: "listens on an ephemeral port and freezes the route table: allowlisted fixtures byte-identical, the SSE stream set reaped on close, live health/config against the captured bodies (#663 split into corpus/http/live/project/runs-post/runs-read/ws siblings)" },
  "vito/back-end/src/cockpit-corpus.mjs": { mode: "direct", owner: "vito/back-end/test/cockpit-corpus", note: "the fixture-table loader and its corpus errors run in-process against the real captured corpus (#663 split of cockpit.mjs)" },
  "vito/back-end/src/cockpit-attachrules.mjs": { mode: "direct", owner: "vito/back-end/test/cockpit", via: "cockpit.mjs", note: "attachment shape rules are reached through the route table the cockpit suites drive; the 400 refusal ladder runs over real HTTP in the runs-post and runs-create suites (#663 split of cockpit.mjs)" },
  "vito/back-end/src/cockpit-attachstage.mjs": { mode: "direct", owner: "vito/back-end/test/cockpit", via: "cockpit.mjs", note: "attachment staging on the runs POST path is reached through the route table; staged bytes land under the run folder per the runs-create suite over real HTTP (#663 split of cockpit.mjs)" },
  "vito/back-end/src/cockpit-live.mjs": { mode: "direct", owner: "vito/back-end/test/cockpit", via: "cockpit.mjs", note: "live health/config/providers-status answer over real HTTP against captured bodies in the cockpit-live suite, including the injected live-route failure (#663 split of cockpit.mjs)" },
  "vito/back-end/src/cockpit-project.mjs": { mode: "direct", owner: "vito/back-end/test/cockpit", via: "cockpit.mjs", note: "run projection answered over real HTTP for open, scoped and failed runs in the cockpit-project and cockpit-runs-read suites (#663 split of cockpit.mjs)" },
  "vito/back-end/src/cockpit-http.mjs": { mode: "direct", owner: "vito/back-end/test/cockpit", via: "cockpit.mjs", note: "the 404/501 fallback and unmatched log are hit by routes the table does not own, over real HTTP in the cockpit-http suite (#663 split of cockpit.mjs)" },
  "vito/back-end/src/cockpit-runs-post.mjs": { mode: "direct", owner: "vito/back-end/test/cockpit", via: "cockpit.mjs", note: "the runs POST dispatch, its 400 refusal ladder and the cross-origin guard run over real HTTP in the cockpit-runs-post suite (#663 split of cockpit.mjs)" },
  "vito/back-end/src/cockpit-routes.mjs": { mode: "direct", owner: "vito/back-end/test/cockpit", via: "cockpit.mjs", note: "the one route table dispatches every cockpit request the suite family makes; the entry suite imports createCockpit in-process for the shared stream set (#663 split of cockpit.mjs)" },
  "vito/back-end/src/cockpit-ws.mjs": { mode: "direct", owner: "vito/back-end/test/cockpit", via: "cockpit.mjs", note: "the /api/v1/ws upgrade handshake runs against a real socket and refuses every other path in the cockpit-ws suite (#663 split of cockpit.mjs)" },
  "vito/back-end/src/wsframes-codec.mjs": { mode: "direct", owner: "vito/back-end/test/wsframes", via: "wsframes.mjs", note: "the RFC 6455 codec — framing, masks, fragmentation and length forms — runs in-process (#663 split of wsframes.mjs)" },
  "vito/back-end/src/wsframes.mjs": { mode: "direct", owner: "vito/back-end/test/wsframes", note: "the run-frame vocabulary (topics, run-status projection, event/error frames) in-process; the encoder contract stays pinned in the entry suite and re-exports the codec sibling; ws-tail drives the upgrade end-to-end over a real socket (#663 split into codec)" },
  "vito/back-end/src/runs.mjs": { mode: "direct", owner: "vito/back-end/test/runs", note: "imports the projection and event-count helpers in-process over seeded run directories" },
  "vito/back-end/src/server.mjs": { mode: "direct", owner: "vito/back-end/test/server", note: "listens on an ephemeral port and drives the routes over real HTTP, including SSE replay and shutdown — the entry re-exports the split siblings (#663 split into config/replies/start/api/sse)" },
  "vito/back-end/src/server-config.mjs": { mode: "direct", owner: "vito/back-end/test/server", via: "server.mjs", note: "the loopback config derivation is pinned through the entry suite's config test (#663 split of server.mjs)" },
  "vito/back-end/src/server-replies.mjs": { mode: "direct", owner: "vito/back-end/test/server", via: "server.mjs", note: "the JSON/error/403 reply shapes are hit by every route the server suites drive over real HTTP (#663 split of server.mjs)" },
  "vito/back-end/src/server-start.mjs": { mode: "direct", owner: "vito/back-end/test/server", via: "server.mjs", note: "the runs POST handler and its 400/413 refusal ladder run over real HTTP in the server-errors and server-runs suites (#663 split of server.mjs)" },
  "vito/back-end/src/server-api.mjs": { mode: "direct", owner: "vito/back-end/test/server", via: "server.mjs", note: "the per-run API dispatch (cancel/events/record) is hit by the server suites' route ladder over real HTTP (#663 split of server.mjs)" },
  "vito/back-end/src/server-sse.mjs": { mode: "direct", owner: "vito/back-end/test/server", via: "server.mjs", note: "SSE replay, resume, heartbeat and terminal close run over real sockets in the server-sse suite (#663 split of server.mjs)" },
  "vito/back-end/src/supervisor-errors.mjs": { mode: "direct", owner: "vito/back-end/test/supervisor", via: "supervisor.mjs", note: "StewardHttpError, the stderr tail cap and the orchestrator preflight refusals run in-process (#663 split of supervisor.mjs)" },
  "vito/back-end/src/supervisor-child.mjs": { mode: "direct", owner: "vito/back-end/test/supervisor", via: "supervisor.mjs", note: "live-state wiring, group signalling and the exit reaper run in-process against the fake child's real pid (#663 split of supervisor.mjs)" },
  "vito/back-end/src/supervisor-disk.mjs": { mode: "direct", owner: "vito/back-end/test/supervisor", via: "supervisor.mjs", note: "the free-disk floor on spawn, run in-process with an injected volume reader (#965)" },
  "vito/back-end/src/supervisor.mjs": { mode: "direct", owner: "vito/back-end/test/supervisor", note: "the Supervisor class spawns a fake orchestrator child (node -e fixture) and exercises start/cancel/reap against its real pid; failures/cancel suites split the rest (#663 split)" },
  ".sandcastle/afklock.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/afklock.mjs; executes container-side — host lockstep is the manifest's module-to-source authority, the bytes are pinned identical" },
  ".sandcastle/afkqueue.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/afkqueue.mjs (container-side execution)" }, ".sandcastle/diffcovscope.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/diffcovscope.mjs" }, ".sandcastle/diffcovdiff.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/diffcovdiff.mjs" }, ".sandcastle/diffcovjudge.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/diffcovjudge.mjs" }, ".sandcastle/diffcovpass.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/diffcovpass.mjs" }, ".sandcastle/diffcovrefuse.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/diffcovrefuse.mjs" }, ...Object.fromEntries(MOVED_MODULES.map((m) => [`.sandcastle/${m}`, { mode: "indirect", owner: "shippedmanifest", note: `rendered twin of afk-run/src/${m} (container-side execution; manifest pins the bytes)` }])), ...Object.fromEntries(FREEIDS_MODULES.map((m) => [`.sandcastle/${m}`, { mode: "indirect", owner: "shippedmanifest", note: `rendered twin of afk-run/src/${m} (container-side execution; manifest pins the bytes)` }])),
  ".sandcastle/afksync.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/afksync.mjs (container-side execution)" },
  ".sandcastle/diffcov.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/diffcov.mjs (container-side execution; the coverage gate inside the image scores through it)" },
  ".sandcastle/humanonlymounts.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/humanonlymounts.mjs (container-side execution; the wrapper builds the provider the runner mounts through)" },
  ".sandcastle/humanonlydenial.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/humanonlydenial.mjs (container-side execution; the queue reads a session's transcript through it)" },
  ".sandcastle/sessionrecord.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/sessionrecord.mjs (container-side execution; the queue reads a session's record through it)" },
  ".sandcastle/watchdogcapture.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/watchdogcapture.mjs (container-side execution; the queue wraps the provider and writes the capture through it)" },
  ".sandcastle/watchdog-sample.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/watchdog-sample.mjs (container-side execution; the wrapper runs it inside the sandbox before close)" },
  ".sandcastle/watchdogproc.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/watchdogproc.mjs (container-side execution; the sampler reads /proc through it)" },
  ".sandcastle/watchdogtree.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/watchdogtree.mjs (container-side execution; the sampler walks the process tree through it)" },
  ".sandcastle/watchdogevidence.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/watchdogevidence.mjs (container-side execution; the queue builds the capture record through it)" },
  ".sandcastle/afkq/afkq-earlyabsorb.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/afkq/afkq-earlyabsorb.mjs" }, ".sandcastle/afkgit.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/afkgit.mjs" }, ".sandcastle/afkgatemount.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/afkgatemount.mjs" }, ".sandcastle/afkbugbody.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/afkbugbody.mjs" }, ".sandcastle/afkmergebug.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/afkmergebug.mjs" }, ".sandcastle/afkoutcome.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/afkoutcome.mjs" }, ".sandcastle/watchdogreport.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/watchdogreport.mjs (container-side execution; the queue renders the durable note through it)" }, ".sandcastle/afkblame.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/afkblame.mjs" }, ".sandcastle/afkparked.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/afkparked.mjs" }, ".sandcastle/afkparked-lib.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/afkparked-lib.mjs" }, ".sandcastle/afkred.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/afkred.mjs" }, ".sandcastle/afkparkdecline.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/afkparkdecline.mjs" }, ".sandcastle/afkq/afkq-banner.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/afkq/afkq-banner.mjs" }, ".sandcastle/afkq/afkq-scopeguard.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/afkq/afkq-scopeguard.mjs" }, ".sandcastle/afkq/afkq-umbrella.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/afkq/afkq-umbrella.mjs" }, ".sandcastle/afkparkrelabel.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/afkparkrelabel.mjs" }, ".sandcastle/afkepilogue.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/afkepilogue.mjs" }, ".sandcastle/afkpick.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/afkpick.mjs" }, ".sandcastle/afkparkflow.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/afkparkflow.mjs" }, ".sandcastle/afkdeepgate.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of afk-run/src/afkdeepgate.mjs" },
  ".sandcastle/forwards.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of credential-proxy/src/forwards.mjs (container-side execution)" },
  ".sandcastle/proxylifecycle/proxylifecycle.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of credential-proxy/src/proxylifecycle/proxylifecycle.mjs (container-side execution)" },
  ...Object.fromEntries(SYNC_SPLIT.map((m) => [`.sandcastle/${m}`, { mode: "indirect", owner: "shippedmanifest", note: `rendered twin of afk-run/src/${m} (container-side execution; manifest pins the set)` }])), ...Object.fromEntries(PROXY_SPLIT.map((m) => [`.sandcastle/${m}`, { mode: "indirect", owner: "shippedmanifest", via: "proxylifecycle.mjs", note: `rendered twin of credential-proxy/src/${m} (container-side execution; manifest pins the set)` }])),
  ".sandcastle/vmguard.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of vmguard/src/vmguard.mjs (container-side execution)" },
  ".sandcastle/vmguard-docker.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of vmguard/src/vmguard-docker.mjs (container-side execution; manifest pins the set)" },
  ".sandcastle/herdr-broker/herdr-broker.mjs": { mode: "indirect", owner: "herdr/test/herdrrestore/herdrrestore", note: "byte-identity twin of herdr/src/herdr-broker/herdr-broker.mjs — the restore suite convicts any drift" },
  ...Object.fromEntries(BROKER_SPLIT.map((m) => [`.sandcastle/${m}`, { mode: "indirect", owner: "shippedmanifest", note: `rendered twin of herdr/src/${m} (container-side execution; manifest pins the set)` }])),
  ".sandcastle/herdr/herdr-ladder.mjs": { mode: "indirect", owner: "herdr/test/herdrladder", note: "byte-identity twin of herdr/src/herdr/herdr-ladder.mjs — the ladder suite convicts any drift, and templategolden freezes the render" },
  ...Object.fromEntries(LADDER_SPLIT.map((m) => [`.sandcastle/${m}`, { mode: "indirect", owner: "shippedmanifest", note: `rendered twin of herdr/src/${m} (container-side execution; manifest pins the set)` }])),
  ".sandcastle/herdr/herdr-working.mjs": { mode: "indirect", owner: "shippedmanifest", note: "rendered twin of herdr/src/herdr/herdr-working.mjs (container-side execution)" },
  ".sandcastle/pipatch.mjs": { mode: "indirect", owner: "tui-run/test/pipatch", note: "byte-identity render of the tui-run/src/pipatch trio — the owner suite pins twin against source; the payload basename deliberately matches no source file, so its diff lines are out of scope (#476's orphan-twin ruling)" },
  ".sandcastle/.pi/extensions/copy-code.ts": { mode: "direct", owner: "copycode", note: "runs under tsx via harness/fixtures/copycode-child.mjs with NODE_PATH stubs — node's type stripping is why the V8 tracer cannot see it (#476)" },
  ".sandcastle/.pi/extensions/ask-user-question.ts": { mode: "direct", owner: "askuserquestion", note: "typebox-stub import of a byte-for-byte copy — registration, schema bounds, reserved labels, no-UI isError, answer/cancel envelopes, reconciler (#556)" },
  ".sandcastle/.pi/extensions/herdr-agent-state.ts": { mode: "direct", owner: "herdr/test/herdrbroker/herdrbroker", note: "the container-side fork is pinned and its logic re-tested against the herdr source it forked from" },
  ".sandcastle/.pi/extensions/prompt-history.ts": { mode: "indirect", owner: "bin/lib/test/interactiveslice/interactiveslice-pairs", note: "provision/clobber/drift lockstep (#374); the extension itself runs inside the container pi, beyond host tracers" },
  ".sandcastle/.pi/extensions/skill-tool.ts": { mode: "direct", owner: "skilltool", note: "tsx-exercised shim plus the LOOSE_EXTENSIONS exclusion pins; node type stripping keeps it outside V8's view (#476)" },
  ...Object.fromEntries(
    ADVISOR_MODULES.map((m) => [
      `.sandcastle/.pi/extensions/advisor/${m}`,
      { mode: "direct", owner: "advisortool", via: "advisor", note: "advisortool copies the whole folder and imports its index under stubbed pi packages and a stubbed @earendil-works/pi-ai/compat; file-list drift is convicted by scaffoldjs/scaffold-payload.md (#557)" },
    ]),
  ),
  ...Object.fromEntries(
    SUBAGENT_MODULES.map((m) => [
      `.sandcastle/.pi/extensions/subagent/${m}`,
      { mode: "direct", owner: "subagenttool", via: "subagent", note: "subagenttool copies the whole package and imports its index under stubbed pi packages (skipped on node without native type stripping — the run's skip count, not a gap); file-list drift is convicted by scaffoldjs/scaffold-payload.md" },
    ]),
  ),
};

test("#476 the JS map covers exactly the JS surface — service sources, rendered twins, extension payload; a module with no owner fails here, staged or not (#679)", () => {
  const surface = repoFiles(
    [
      "afk-run/src/*.mjs",
      "credential-proxy/src/*.mjs", "credential-proxy/src/proxylifecycle/*.mjs",
      "herdr/src/*.mjs",
      "tui-run/src/*.mjs",
      "tui-run/src/*.tpl",
      "vmguard/src/*.mjs",
      "vito/orchestrator/src/*.mjs",
      "vito/orchestrator/spawn-one.mjs",
      "vito/back-end/src/*.mjs",
      ".sandcastle/*.mjs",
      "tui-run/src/tui-tailscale.mts", "tui-run/src/tui-launch.mts",
      ".sandcastle/.pi/extensions/*.ts",
      ".sandcastle/.pi/extensions/subagent/*.ts",
      ".sandcastle/.pi/extensions/advisor/*.ts",
    ],
    ROOT,
  );
  assert.deepEqual(
    Object.keys(JS_MAP).sort(),
    surface,
    `every .mjs/.mts/.ts production file needs a JS_MAP row — add the row (with its owner and how it is exercised) in the same change that adds the module; vito/front-end/** is vendored and excluded by design${unaccounted(surface.filter((p) => !(p in JS_MAP)))}`,
  );
});

test("#476 every JS entry's owner test exists and references the module (or its via name), and no entry is silent about how it is exercised", () => {
  const entries = Object.entries(JS_MAP);
  for (const [mod, entry] of entries) {
    assert.ok(existsSync(resolve(ROOT, relOf(entry))), `${mod}: owner ${entry.owner}.test.mjs must exist`);
  }
  const texts = readAllFiles(ROOT, [...new Set(entries.map(([, e]) => relOf(e)))]);
  for (const [mod, entry] of entries) {
    const bytes = texts.get(relOf(entry)).toString("utf8");
    const needle = entry.via ?? mod.split("/").pop();
    assert.ok(
      bytes.includes(needle),
      `${mod}: owner ${entry.owner}.test.mjs must reference "${needle}" — the via name is the package-level lockstep the suite actually carries`,
    );
    assert.ok(
      typeof entry.note === "string" && entry.note.length >= 12,
      `${mod}: the note must say how the module is exercised — the census is the per-module why behind the coverage estimate`,
    );
    assert.ok(["direct", "indirect"].includes(entry.mode), `${mod}: unknown mode "${entry.mode}"`);
  }
});

test("#590 the tmpdir-copy→origin mapping is pinned: v8tolcov attributes deleted herdrbroker/herdrladder-mod copies to their herdr/src originals and merges duplicate copies by union of executed lines", () => {
  const inspect = join(ROOT, "herdr", "src", "herdr-broker/herdr-broker-inspect.mjs");
  const ladder = join(ROOT, "herdr", "src", "herdr/herdr-ladder.mjs");
  for (const f of [inspect, ladder]) {
    assert.ok(existsSync(f), `${f} must exist — renaming it detaches the tmpdir-copy mapping and this pin fails loudly instead of the module silently returning to unmeasured`);
  }
  const offsetAfterLine = (file, lineNo) => {
    const lines = readFileSync(file, "utf8").split("\n");
    let off = 0;
    for (let i = 0; i < lineNo; i++) off += lines[i].length + 1;
    return off;
  };
  const fn = (url, ranges) => ({ url, functions: [{ functionName: "", ranges, isBlockCoverage: true }] });
  const v8dir = mkdtempSync(join(tmpdir(), "v8copypin-"));
  const outdir = mkdtempSync(join(tmpdir(), "v8copypin-out-"));
  try {
    const stillHere = join(v8dir, "renamed-copy.mjs");
    writeFileSync(stillHere, readFileSync(inspect));
    const inspectText = readFileSync(inspect, "utf8");
    const capture = {
      result: [
        fn("file:///tmp/herdrbroker-pinfix-aaa/herdr-broker-inspect.mjs", [{ startOffset: 0, endOffset: offsetAfterLine(inspect, 10), count: 1 }]),
        fn("file:///tmp/herdrbroker-pinfix-bbb/herdr-broker-inspect.mjs", [{ startOffset: offsetAfterLine(inspect, 20), endOffset: inspectText.length, count: 1 }]),
        fn(`file://${stillHere}`, [{ startOffset: offsetAfterLine(inspect, 10), endOffset: offsetAfterLine(inspect, 20), count: 1 }]),
        fn("file:///tmp/herdrladder-mod-pinfix-ccc/herdr-ladder.mjs", [{ startOffset: 0, endOffset: readFileSync(ladder, "utf8").length, count: 1 }]),
        fn("file:///tmp/herdrbroker-pinfix-ddd/herdr-broker-renamed-away.mjs", [{ startOffset: 0, endOffset: 50, count: 1 }]),
      ],
    };
    writeFileSync(join(v8dir, "v8-capture.json"), JSON.stringify(capture));
    const r = spawnSync(process.execPath, [join(ROOT, "harness", "lib", "v8tolcov.mjs"), "--v8", v8dir, "--out", outdir], { encoding: "utf8" });
    assert.equal(r.status, 0, `v8tolcov failed: ${r.stderr}`);
    const summary = readFileSync(join(outdir, "js-summary.txt"), "utf8");
    const inspectRows = summary.split("\n").filter((l) => l.includes("herdr-broker-inspect"));
    assert.equal(inspectRows.length, 1, `exactly one merged row for the origin, not one per copy (got ${inspectRows.length}: ${JSON.stringify(inspectRows)})`);
    const contentLines = inspectText.replace(/\n$/, "").split("\n").length;
    assert.match(
      inspectRows[0],
      new RegExp(`^herdr/src/herdr-broker/herdr-broker-inspect\\.mj\\s+${contentLines}/${contentLines}\\s`),
      `the merged row is the union of the three copies' executed lines (lines 1-10 from the deleted aaa copy, 11-19 from the hash-attributed still-existing copy, 20-${contentLines} from the deleted bbb copy) — no single copy covers it all`,
    );
    const ladderRows = summary.split("\n").filter((l) => l.includes("herdr-ladder"));
    assert.equal(ladderRows.length, 1, `the deleted herdrladder-mod copy attributes to its original (got ${ladderRows.length} rows)`);
    assert.match(ladderRows[0], /^herdr\/src\/herdr\/herdr-ladder\.mjs\s+(\d+)\/\1\s/, `the ladder row is fully covered and keyed at the original (got: ${ladderRows[0]})`);
    assert.ok(!summary.includes("tmp/herdr"), "no tmp/herdr* rows may appear — the copies are attributed, not reported as separate files");
    assert.ok(!summary.includes("renamed-away"), "a copy whose basename matches no tracked original is dropped, never guessed onto some file");
    assert.match(summary, /unattributed scripts dropped: 1/, "exactly the basename-miss copy is dropped");
  } finally {
    rmSync(v8dir, { recursive: true, force: true });
    rmSync(outdir, { recursive: true, force: true });
  }
});

const COCKPIT_SEAM_TESTS = [
  "vito/front-end/test/api-client-seam.test.ts",
  "vito/front-end/test/domain-build.test.ts",
  "vito/front-end/test/pi-model-pill.test.tsx",
  "vito/front-end/test/proxy.test.ts",
  "vito/front-end/test/run-live.test.tsx",
  "vito/front-end/test/stub.test.ts",
  "vito/front-end/test/task-facts.test.tsx",
  "vito/front-end/test/vendor-integrity.test.ts",
];

test("#591 the cockpit's seam tests are a census group — the file set is exact, none of it is gone, none of it skips itself silent", () => {
  const tracked = repoFiles(["vito/front-end/test/*.test.ts", "vito/front-end/test/*.test.tsx"], ROOT);
  assert.deepEqual(
    tracked,
    [...COCKPIT_SEAM_TESTS].sort(),
    "vito/front-end/test is the cockpit's only owned coverage — it is excluded from the JS_MAP by design (the vendored src tests never run here) and no coverage provider measures it, so this census is the floor: a new seam test joins the list in the same change, and a removed one shrinks it deliberately",
  );
  for (const file of COCKPIT_SEAM_TESTS) {
    assert.ok(existsSync(resolve(ROOT, file)), `${file} is gone — restore it or shrink the census in the same change; the seam tests' disappearance must be a red run`);
    const text = readFileSync(resolve(ROOT, file), "utf8");
    assert.doesNotMatch(
      text,
      /\b(xit|xdescribe)\b|\b(describe|it|test)\.(skip|todo)\b/,
      `${file} carries a skip marker — a skipped seam test is a disappearance in place: the vitest run stays green while the coverage is gone`,
    );
  }
});
