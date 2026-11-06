
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const LIB = resolve(ROOT, "bin", "lib");
const BIN = resolve(ROOT, "bin");

const MAP = {
  "bin/lib/afklog.awk": { mode: "direct", owner: "afklog", note: "executes the awk parser over synthetic AFK logs" },
  "bin/lib/afkmark.mjs": { mode: "direct", owner: "afkmark", note: "#266: pipe-semantics tests of the byte-window marker re-chunker (incremental appends, no EOF-carried final record)" },
  "bin/lib/afklogrotate.sh": { mode: "direct", owner: "afklogrotate", tracerBlind: true, note: "executes rotate/prune/run over fixture log dirs (stubbed date/mv/rm; a real tail -F for the held-tail check; #317 tracer-blind: its tests spawn bash from fixture cwds — the tracer's BASH_ENV tracerc resolves relative to the coverage outdir, so those shells never source it on the default `npm run coverage` invocation; an absolute --out traces the same suite)" },
  "bin/lib/afkrunlog.sh": { mode: "direct", owner: "afkrunlog", tracerBlind: true, note: "#287: composition tests of the decorated-run pipeline (child rc passthrough, tee-chain drain ordering, watcher lifecycle, tunables, cleanup); #317 tracer-blind: its tests spawn bash from fixture-tree cwds — the tracer's BASH_ENV tracerc resolves relative to the coverage outdir, so those shells never source it on the default `npm run coverage` invocation; an absolute --out traces the same suite" },
  "bin/lib/afkreport.sh": { mode: "direct", owner: "afkreport", tracerBlind: true, note: "executes the run-end report against fixture runs (#317 tracer-blind: its tests spawn bash from fixture git-repo cwds — the tracer's BASH_ENV tracerc resolves relative to the coverage outdir, so those shells never source it on the default `npm run coverage` invocation; an absolute --out traces the same suite)" },
  "bin/lib/afkslice.sh": { mode: "direct", owner: "afkslice", note: "executes phase_afk_slice with a faked sandcastle CLI + docker" },
  "bin/lib/afksync.sh": { mode: "direct", owner: "afksync", note: "executes the sync engine (apply/dry-run refusals) on fixture trees" },
  "bin/lib/chief-proxy.mjs": { mode: "direct", owner: "chiefproxy", note: "#254: loops the real proxy against a faked herdr.sock — forwarding, DENY classes, feed caps, audit rotation, fail-closed, chiefProbe; the launcher cycle in chiefsh keeps both writers' audit continuity; #315: chiefcaps pins the two cap refusals (17th connection torn down pre-auth with no audit line; 129th frame draws cap_exceeded, closes, one frame:cap DENY) and chiefsoak (test/chiefsoak.mjs, outside the npm-test glob) drives the shipped proxy under a recycling 20000-frame load with audit-rotation invariants — manual-dispatch in chief-soak.yml, never gated" },
  "bin/lib/chief-mandate.mjs": { mode: "direct", owner: "chiefmandate", note: "#312: unit tests of the mandate module — status flips, path canonicalization (alias roots, escapes), prefix digest/check, pid+start discriminator matching, phase legs, ledger chain (truncated-tail/corrupt-line/seq-discontinuity/chain-break), nonce ordering, skew window" },
  "bin/lib/chief-rpc-driver.mjs": { mode: "direct", owner: "chiefdriver", note: "#294/§A1.8: loops the real driver against a scripted fake pi over the unix socket — framing (LF/CRLF/U+2028), mux + id correlation, client-death-≠-pi-EOF, the dialog SLA matrix, TERM teardown with EOF observation + exit-status propagation + SIGKILL backstop, parse defense, unattended sink, client/prompt verbs end-to-end; #312: mandate channel (pending poll → client offer → resolve), adoption SLA tiers, zero-client withdraw, marker convergence, refused-hello give-up" },
  "bin/lib/clean.sh": { mode: "direct", owner: "clean", note: "executes phase_clean against fixture repos; removal order pinned" },
  "bin/lib/dockerignore.sh": { mode: "direct", owner: "dockerignore", note: "executes ensure_dockerignore/clean_dockerignore merge logic" },
  "bin/lib/envcheck.sh": { mode: "direct", owner: "envcheck", note: "executes the validation matrix over fixture .env files" },
  "bin/lib/errtrap.sh": { mode: "direct", owner: "errtrap", note: "executes the ERR banner against failing commands" },
  "bin/lib/graphscan.py": { mode: "direct", owner: "complexity", note: "executes the scanner (python3) over the tree; rebaseline script is the escape hatch" },
  "bin/lib/herdrrelease.sh": { mode: "direct", owner: "herdrrelease", note: "executes the release-payload writers on fixture repos" },
  "bin/lib/humantmp.sh": { mode: "direct", owner: "humantmp", tracerBlind: true, note: "executes ensure_human_tmp create/append/no-op states (#317 tracer-blind: spawns real bash from a fixture cwd — the tracer's BASH_ENV tracerc resolves relative to the coverage outdir, so those shells never source it on the default `npm run coverage` invocation; an absolute --out traces the same suite; the tests are real)" },
  "bin/lib/imagebuild.sh": { mode: "direct", owner: "imagebuild", tracerBlind: true, note: "executes build-if-needed policy with a faked docker CLI (#317 tracer-blind: its stub dir shadows bash with a real-bash symlink, and its shells run from fixture cwds — the tracer's BASH_ENV tracerc resolves relative to the coverage outdir, so those shells never source it on the default `npm run coverage` invocation; an absolute --out traces the same suite)" },
  "bin/lib/interactivebuild.sh": { mode: "direct", owner: "interactivebuild", tracerBlind: true, note: "executes the build+smoke battery with faked docker (#317 tracer-blind: spawns real bash from a fixture-repo cwd — the tracer's BASH_ENV tracerc resolves relative to the coverage outdir, so those shells never source it on the default `npm run coverage` invocation; an absolute --out traces the same suite; the tests are real)" },
  "bin/lib/interactiveslice.sh": { mode: "direct", owner: "interactiveslice", note: "executes phase_interactive_scaffold with fixture host config" },
  "bin/lib/keygate.sh": { mode: "direct", owner: "keygatephase", note: "executes phase_key_gate with a fake HOME (keygatescope pins scoping)" },
  "bin/lib/launcherlib.sh": { mode: "direct", owner: "launcherlib", note: "#285: executes the shared launcher preamble (parse/stage/preflight/ensure) with a faked docker; the tpls' deltas stay pinned in the per-launcher suites" },
  "bin/lib/launchers.sh": { mode: "direct", owner: "launchersphase", note: "executes phase_launchers render+verify on fixture repos" },
  "bin/lib/modelsfile.sh": { mode: "direct", owner: "modelsfile", note: "executes phase_models_file write-or-discard on fixture models.json" },
  "bin/lib/nodedeps.sh": { mode: "direct", owner: "nodedeps", note: "executes nd_repair platform detection/repair" },
  "bin/lib/nocomments.mjs": { mode: "direct", owner: "nocomments", note: "#277: differential lexer fixtures against real bash/awk/node/python3 (hash word-boundary, regex literals, strings, heredocs, block scalars), staged/index scoping, fix fail-safes (#275 refusals)" },
  "bin/lib/parameterize.awk": { mode: "direct", owner: "parameterize", note: "executes the awk pass over stock main.mts fixtures" },
  "bin/lib/pimirror.sh": { mode: "direct", owner: "pimirror", note: "executes the mirror refresh with a faked docker CLI" },
  "bin/lib/providerkeys.sh": { mode: "direct", owner: "providerkeys", note: "executes pk_parse/pk_model_ref over fixture models.json" },
  "bin/lib/render.sh": { mode: "direct", owner: "render", note: "executes render_template (placeholder wiring, surviving-placeholder exit 3)" },
  "bin/lib/seamcontract.sh": { mode: "direct", owner: "seamcontract", note: "#364: the container-boundary seam facts declare once (data emitters, per-template render values, AFK wiring values, the chief docker-run arg vector pinned byte-for-byte); the negative scan re-flags any converted consumer that re-declares a contract-owned literal" },
  "bin/lib/secretgate.sh": { mode: "direct", owner: "secretgate", note: "executes the key-shape matchers over fixture payloads" },
  "bin/lib/sentences.sh": { mode: "direct", owner: "sentences", note: "#194: direct unit tests of the module contract (was refusaltable-only, which is template-side lockstep)" },
  "bin/lib/shipmanifest.sh": { mode: "direct", owner: "shippedmanifest", note: "executes ship/verify/remove over fixture repos" },
  "bin/lib/statsize.sh": { mode: "direct", owner: "statsize", note: "executes the GNU-first size collection over fixture paths (#152)" },
  "bin/lib/storebootstrap.sh": { mode: "direct", owner: "storebootstrap", note: "#359: the interactive store bootstrap (hidden read -rs prompts under set +x, providers.json derived via proxylifecycle.mjs bootstrap from a pre-proxy models.json, forwards.env written through the FORWARDABLE_NAMES allowlist, never a provider key name); sourced via the bin/bootstrap-store.sh entrypoint — the lib source() seam is exercised directly for the forwards refusal" },
  "bin/lib/tsname.sh": { mode: "direct", owner: "tsname", note: "#242: differential sanitizer matrix (bash owner vs the entrypoint's sh floor), idempotency, the launcher --name refusal/acceptance contract, seam bytes" },
  "bin/lib/tpl": { mode: "direct", owner: "templategolden", note: "golden byte-compares of rendered template output; consumers lockstep in herdr*/envcheck/providerkeys/keygate/launchersphase suites" },
  "bin/afk.sh": { mode: "direct", owner: "afklive", note: "#319: end-to-end launcher contract (decorated log, run-end report, child rc passthrough); launcherexit also exercises the launcher-owned refusal path" },
  "bin/chief.sh": { mode: "direct", owner: "chiefsh", note: "#319: chief v2 verbs over faked docker/proxy (status probe, rpc/prompt surface, mandate gate, reconcile)" },
  "bin/tui.sh": { mode: "direct", owner: "launcherexit", note: "#319: passthrough exec, --attach/-- verbatim forwarding, and the launcher-owned refusals" },
  "bin/init-repo.sh": { mode: "direct", owner: "init-repo-behavior", note: "#194: behavioral tests of the orchestrator (flags, refusal ordering, dispatch-before-docker); argparse/init-repo-static are the static supplements" },
  "bin/bootstrap-store.sh": { mode: "direct", owner: "storebootstrap", note: "#359: thin entrypoint (arg parsing + REPO_ROOT anchor) — the behavior lives in the lib module; the owner suite spawns it from a fixture repo while keeping the suite cwd, so the copy the tracer sees is the fixture's" },
  "bin/migrate-proxy-stage1.sh": { mode: "direct", owner: "credential-proxy/proxylifecycle", note: "#328: host-side migration to proxy mode (dry-run first, store outside the repo, models.json to llmproxy, .env trimmed); refusalshape holds the refusal-site re-freeze; #359: no .env + live store is a clean nothing-to-migrate, no .env + no store names bin/bootstrap-store.sh; owner moved to the service folder per ADR-0024" },
  "bin/afk-doctor.sh": { mode: "direct", owner: "afkdoctor", tracerBlind: true, note: "#355: state-machine tests over stubbed launchctl/crontab/probe shims (#317 tracer-blind: the tests spawn bash from fixture-tree cwds — the tracer's BASH_ENV tracerc resolves relative to the coverage outdir, so those shells never source it on the default `npm run coverage` invocation; an absolute --out traces the same suite)" },
  "push.config.sh": { mode: "direct", owner: "pushconfig", note: "#194: assignments-only shape + no-side-effects test (was untested)" },
};

test("#194 the map covers exactly the module surface — no drift, no silence", () => {
  const libFiles = readdirSync(LIB)
    .filter((f) => f !== "tpl" && !f.startsWith("."))
    .sort()
    .map((f) => `bin/lib/${f}`);
  const entrypoints = readdirSync(BIN)
    .filter((f) => f.endsWith(".sh"))
    .sort()
    .map((f) => `bin/${f}`);
  const expected = [...libFiles, "bin/lib/tpl", ...entrypoints, "push.config.sh"].sort();
  const mapped = Object.keys(MAP).sort();
  assert.deepEqual(
    mapped,
    expected,
    "the map must cover exactly bin/lib/* + bin/lib/tpl + every bin/*.sh entrypoint + push.config.sh",
  );
});

test("#194 every entry's owner test file exists and references the module", () => {
  for (const [mod, entry] of Object.entries(MAP)) {
    const owner = entry.owner.includes("/")
      ? resolve(ROOT, `${entry.owner}.test.mjs`)
      : resolve(ROOT, "test", `${entry.owner}.test.mjs`);
    assert.ok(existsSync(owner), `${mod}: owner ${entry.owner}.test.mjs must exist`);
    const bytes = readFileSync(owner, "utf8");
    const needle = mod.startsWith("bin/") ? mod.split("/").pop() : mod;
    assert.ok(
      bytes.includes(needle),
      `${mod}: owner test/${entry.owner}.test.mjs must reference "${needle}" — a rename on either side must fail here`,
    );
  }
});

test("#317 the summary writer's tracer-blind copy is held in lockstep with the map's tracerBlind field", () => {
  const writer = readFileSync(resolve(ROOT, "test", "lib", "bashcov.sh"), "utf8");
  const m = writer.match(/^TRACER_BLIND_FILES="(.*)"$/m);
  assert.ok(m, 'test/lib/bashcov.sh must carry a machine-extractable TRACER_BLIND_FILES="..." line (the render-time copy)');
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
