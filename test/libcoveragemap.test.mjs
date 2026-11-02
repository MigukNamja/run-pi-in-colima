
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
  "bin/lib/afklogrotate.sh": { mode: "direct", owner: "afklogrotate", note: "executes rotate/prune/run over fixture log dirs (stubbed date/mv/rm; a real tail -F for the held-tail check)" },
  "bin/lib/afkrunlog.sh": { mode: "direct", owner: "afkrunlog", note: "#287: composition tests of the decorated-run pipeline (child rc passthrough, tee-chain drain ordering, watcher lifecycle, tunables, cleanup)" },
  "bin/lib/afkreport.sh": { mode: "direct", owner: "afkreport", note: "executes the run-end report against fixture runs" },
  "bin/lib/afkslice.sh": { mode: "direct", owner: "afkslice", note: "executes phase_afk_slice with a faked sandcastle CLI + docker" },
  "bin/lib/afksync.sh": { mode: "direct", owner: "afksync", note: "executes the sync engine (apply/dry-run refusals) on fixture trees" },
  "bin/lib/chief-proxy.mjs": { mode: "direct", owner: "chiefproxy", note: "#254: loops the real proxy against a faked herdr.sock — forwarding, DENY classes, feed caps, audit rotation, fail-closed, chiefProbe; the launcher cycle in chiefsh keeps both writers' audit continuity; #315: chiefcaps pins the two cap refusals (17th connection torn down pre-auth with no audit line; 129th frame draws cap_exceeded, closes, one frame:cap DENY) and chiefsoak (test/chiefsoak.mjs, outside the npm-test glob) drives the shipped proxy under a recycling 20000-frame load with audit-rotation invariants — manual-dispatch in chief-soak.yml, never gated" },
  "bin/lib/chief-mandate.mjs": { mode: "direct", owner: "chiefmandate", note: "#312: unit tests of the mandate module — status flips, path canonicalization (alias roots, escapes), prefix digest/check, pid+start discriminator matching, phase legs, ledger chain (truncated-tail/corrupt-line/seq-discontinuity/chain-break), nonce ordering, skew window" },
  "bin/lib/chief-rpc-driver.mjs": { mode: "direct", owner: "chiefdriver", note: "#294/§A1.8: loops the real driver against a scripted fake pi over the unix socket — framing (LF/CRLF/U+2028), mux + id correlation, client-death-≠-pi-EOF, the dialog SLA matrix, TERM teardown with EOF observation + exit-status propagation + SIGKILL backstop, parse defense, unattended sink, client/prompt verbs end-to-end; #312: mandate channel (pending poll → client offer → resolve), adoption SLA tiers, zero-client withdraw, marker convergence, refused-hello give-up" },
  "bin/lib/feed-capture.mjs": { mode: "direct", owner: "feedcapture", note: "loops the real capture client against a live-shaped fake proxy — happy path (census rows + tails verbatim), unauthorized-token rejection, missing portfile guidance, close-before-feed, degraded-census truthfulness" },
  "bin/lib/clean.sh": { mode: "direct", owner: "clean", note: "executes phase_clean against fixture repos; removal order pinned" },
  "bin/lib/dockerignore.sh": { mode: "direct", owner: "dockerignore", note: "executes ensure_dockerignore/clean_dockerignore merge logic" },
  "bin/lib/envcheck.sh": { mode: "direct", owner: "envcheck", note: "executes the validation matrix over fixture .env files" },
  "bin/lib/envexample.sh": { mode: "direct", owner: "envexample", note: "executes the canonical template + .env.example rewrite" },
  "bin/lib/errtrap.sh": { mode: "direct", owner: "errtrap", note: "executes the ERR banner against failing commands" },
  "bin/lib/graphscan.py": { mode: "direct", owner: "complexity", note: "executes the scanner (python3) over the tree; rebaseline script is the escape hatch" },
  "bin/lib/herdrrelease.sh": { mode: "direct", owner: "herdrrelease", note: "executes the release-payload writers on fixture repos" },
  "bin/lib/humantmp.sh": { mode: "direct", owner: "humantmp", note: "executes ensure_human_tmp create/append/no-op states (spawns real bash, so bashcov's tracer sees 0% — the tests are real)" },
  "bin/lib/imagebuild.sh": { mode: "direct", owner: "imagebuild", note: "executes build-if-needed policy with a faked docker CLI" },
  "bin/lib/interactivebuild.sh": { mode: "direct", owner: "interactivebuild", note: "executes the build+smoke battery with faked docker (spawns real bash — bashcov shows 0%)" },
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
  "bin/lib/secretgate.sh": { mode: "direct", owner: "secretgate", note: "executes the key-shape matchers over fixture payloads" },
  "bin/lib/sentences.sh": { mode: "direct", owner: "sentences", note: "#194: direct unit tests of the module contract (was refusaltable-only, which is template-side lockstep)" },
  "bin/lib/shipmanifest.sh": { mode: "direct", owner: "shippedmanifest", note: "executes ship/verify/remove over fixture repos" },
  "bin/lib/statsize.sh": { mode: "direct", owner: "statsize", note: "executes the GNU-first size collection over fixture paths (#152)" },
  "bin/lib/tsname.sh": { mode: "direct", owner: "tsname", note: "#242: differential sanitizer matrix (bash owner vs the entrypoint's sh floor), idempotency, the launcher --name refusal/acceptance contract, seam bytes" },
  "bin/lib/tpl": { mode: "direct", owner: "templategolden", note: "golden byte-compares of rendered template output; consumers lockstep in herdr*/envcheck/providerkeys/keygate/launchersphase suites" },
  "bin/afk.sh": { mode: "direct", owner: "afklive", note: "#319: end-to-end launcher contract (decorated log, run-end report, child rc passthrough); launcherexit also exercises the launcher-owned refusal path" },
  "bin/chief.sh": { mode: "direct", owner: "chiefsh", note: "#319: chief v2 verbs over faked docker/proxy (status probe, rpc/prompt surface, mandate gate, reconcile)" },
  "bin/tui.sh": { mode: "direct", owner: "launcherexit", note: "#319: passthrough exec, --attach/-- verbatim forwarding, and the launcher-owned refusals" },
  "bin/mux-capture.sh": { mode: "direct", owner: "muxcapture", note: "#319: the #310 frame sequence over a stubbed chief + faked client, plus the chief-not-UP refusal" },
  "bin/feed-capture.sh": { mode: "direct", owner: "feedcapture", note: "#319: the wrapper contract — --help usage block, and the chief-not-UP refusal naming 'bin/chief.sh start'" },
  "bin/init-repo.sh": { mode: "direct", owner: "init-repo-behavior", note: "#194: behavioral tests of the orchestrator (flags, refusal ordering, dispatch-before-docker); argparse/init-repo-static are the static supplements" },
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
    const owner = resolve(ROOT, "test", `${entry.owner}.test.mjs`);
    assert.ok(existsSync(owner), `${mod}: owner test/${entry.owner}.test.mjs must exist`);
    const bytes = readFileSync(owner, "utf8");
    const needle = mod.startsWith("bin/") ? mod.split("/").pop() : mod;
    assert.ok(
      bytes.includes(needle),
      `${mod}: owner test/${entry.owner}.test.mjs must reference "${needle}" — a rename on either side must fail here`,
    );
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
