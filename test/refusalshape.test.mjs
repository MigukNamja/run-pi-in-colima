// #166 — refusal-shape scanner (presence-only).
//
// Every refusal a launcher/module prints must offer its reader the recovery in
// the message. Two tiers (work order + decision record):
//
//   Tier 1 — one-line preflight refusals: verdict + inline next action (an
//     imperative naming a runnable command or provision step). Steps/evidence
//     are vacuous here — no banner forced onto one-liners.
//   Tier 2 — run-ending with preserved state or multi-step recovery: verdict →
//     steps (explicit empty allowed: "no known fix; report X") → evidence →
//     next action. Exemplar: afksync_guide (#162), asserted LIVE below.
//
// Families are data ({file, idioms, tier}); per-site overrides move simple
// one-liners to Tier 1 by the contract's own definition, keyed by message
// prefix (stable across line drift). The two launcher families are scanned
// in the COMMITTED RENDERED launchers (bin/tui.sh, bin/afk.sh — #170 §6: the
// shape contract's subject is user-visible bytes; render == committed is
// pinned by the goldens + the herdrrelease/providerkeys/keygate lockstep
// renders, and the template-side guarantee that the placeholders carry the
// pinned bytes lives in test/refusaltable.test.mjs assertions 1–2, which
// amended this note from #166's "template sites are scanned in TEMPLATE
// source"); module sites are scanned comment-stripped (the #154 pin
// pattern). Presence +
// resolution: target tracing is #168 (test/lib/doctrace.mjs) and rides the
// per-family loop below AFTER the shape assertion; exit codes were #167, home
// dedup is #170. GLOSSARY-pinned sentences and info/progress lines stay out
// of scope — except the 2 README-anchor info lines the #168 work order
// deliberately extends the trace to (doc-naming user-facing strings, same
// doc-trace duty).
//
// Red-first protocol (work order, mandatory): this scanner ran against the
// untouched tree BEFORE any message edit; the failure list is the PR body's
// remediation checklist. Remediation adds only the missing part — verdicts
// are not reworded.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { buildCtxFromRepo, glossaryHas, README_HEADING, TEETH, traceAll, traceSite } from "./lib/doctrace.mjs";

const R = (p) => resolve(import.meta.dirname, "..", p);

// #168 context, built once from the live tree (README, GLOSSARY, the
// installer's flag sets, the launcher/keygate assignment lines). Building
// eagerly is deliberate: if the pinned README section is renamed away, this
// throws at load — ONE loud failure naming the one constant to re-point, not
// scattered per-site reds.
const CTX = buildCtxFromRepo(resolve(import.meta.dirname, ".."), [
  "bin/lib/tpl/tui.sh.tpl",
  "bin/lib/tpl/afk.sh.tpl",
  "bin/lib/keygate.sh",
]);

const FAMILIES = [
  { name: "bin/tui.sh preflight ERROR", file: "bin/tui.sh", idioms: ["error"], tier: 1, min: 10 },
  { name: "bin/afk.sh preflight die", file: "bin/afk.sh", idioms: ["die"], tier: 1, min: 13 },
  { name: "keygate.sh die", file: "bin/lib/keygate.sh", idioms: ["die"], tier: 2, min: 7 },
  { name: "interactivebuild.sh die", file: "bin/lib/interactivebuild.sh", idioms: ["die"], tier: 2, min: 4 },
  { name: "clean.sh die", file: "bin/lib/clean.sh", idioms: ["die"], tier: 2, min: 2 },
  { name: "shipmanifest.sh die", file: "bin/lib/shipmanifest.sh", idioms: ["die"], tier: 1, min: 1 },
  { name: "launchers.sh die", file: "bin/lib/launchers.sh", idioms: ["die"], tier: 1, min: 2 },
  { name: "init-repo.sh gate refusals", file: "bin/init-repo.sh", idioms: ["die", "error"], tier: 1, min: 16 },
  { name: "afksync.sh preflight die", file: "bin/lib/afksync.sh", idioms: ["die"], tier: 1, min: 5 },
];

// Per-site tier overrides: the family map's tier is the default; the contract
// defines tiers by message character, so simple one-line refusals inside a
// Tier-2 family are Tier 1 (steps/evidence would be banner noise). Keyed by
// message prefix — stable across line drift; anything NOT listed keeps the
// family tier (the multi-part sites: keygate's credential/model-ref refusals,
// interactivebuild's probe failures).
const T1_PREFIXES = {
  "bin/lib/keygate.sh": ["jq not found", "node not found", "Host pi config not found", "provider parse failed", "No providers in"],
  "bin/lib/clean.sh": ["cannot enter", "--clean without a TTY"],
  "bin/lib/interactivebuild.sh": ["image hash compute failed", "mktemp failed"],
};

// --- extraction ---------------------------------------------------------------
// Comment-strip: whole-line comments only (the #154 pin pattern). A die's own
// string is what we capture; trailing comments never hide a refusal.
const stripComments = (src) => src.replace(/^[ \t]*#.*$/gm, "");

// Close the shell double-quoted string starting at `start` (an opening ").
// Honors backslash escapes and $() / ${} nesting: a " inside a command or
// parameter substitution belongs to the inner command's context and does NOT
// close the outer string (keygate's removed-provider die embeds
// $(jq ... "$MODELS_SRC") mid-message). Multi-line strings are the norm for
// Tier-2 dies.
function closeQuote(src, start) {
  let depth = 0; // $( / ${ nesting
  for (let i = start + 1; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") { i++; continue; }
    if (depth > 0) {
      if (c === "(" || c === "{") depth++;
      else if (c === ")" || c === "}") depth--;
      continue; // quotes inside a substitution never close the outer string
    }
    if (c === "$" && (src[i + 1] === "(" || src[i + 1] === "{")) { depth++; i++; continue; }
    if (c === '"') return i;
  }
  return src.length; // unterminated — surfaces as a floors/shape failure
}

function extractSites(src, idioms) {
  const sites = [];
  if (idioms.includes("die")) {
    for (const m of src.matchAll(/\bdie\s+"/g)) {
      const q = m.index + m[0].length - 1;
      sites.push({ line: src.slice(0, m.index).split("\n").length, text: src.slice(q + 1, closeQuote(src, q)) });
    }
  }
  if (idioms.includes("error")) {
    // The `"ERROR:` anchor cannot match init-repo's die() definition (its
    // ERROR: sits inside ${RED}ERROR:${OFF}, not at a quote boundary).
    for (const m of src.matchAll(/"ERROR:\s?/g)) {
      sites.push({ line: src.slice(0, m.index).split("\n").length, text: src.slice(m.index + 1, closeQuote(src, m.index)) });
    }
  }
  return sites.sort((a, b) => a.line - b.line);
}

// --- tier-1 / tier-2 part detectors (presence-only) ---------------------------
// Next action: an imperative verb or a runnable command phrase. Deliberately
// strict — a path MENTION in the verdict ("template render failed: bin/tui.sh")
// is not a remedy, and a copula question ("is colima installed?") is not an
// action: the verb list excludes both, the command list requires subcommand
// shape, and "run" is guarded against the noun possessive ("the run's work").
// The known tui/afk docker-line drift stays detectable (teeth test below).
const VERB = /\b(?:re-?run|run(?!'s)|install|start|commit|stash|checkout|remove|rename|inspect|report|finish|create|restore|resolve|fix|delete|pull|clone|pass|add|export|check)\b/i;
const CMD = /(?:docker run|docker info|colima start|brew install|git (?:pull|clone|checkout|merge|add|commit|stash|branch|rev-parse)|npm (?:install|run|ci)|npx |\.\/bin\/|bin\/[a-z][\w.-]*\.sh\b|bin\/(?:init-repo|afk|tui|clean)\b|https?:\/\/)/i;
const hasAction = (t) => VERB.test(t) || CMD.test(t);

// Steps: labeled or numbered recovery, or the explicit-empty escape.
const hasSteps = (t) => /steps?:|step \d|^\s*\d+[.)]\s|no known fix/im.test(t);

// Evidence: where the diagnostic state lives (a pointer) or an inline quoted
// inspection result (`— $VAR` / `: $(cmd)` — the refusal quotes what it saw).
const EVID = /evidence|preserved|kept at|captured|saved (?:at|to)|paste\b|printed above|output above|see (?:the )?(?:output|error|log)|\.sandcastle|models\.json|settings\.json|\.env\b/i;
const INLINE_INSPECT = /—\s*\$|:\s*\$\(/;
const hasEvidence = (t) => EVID.test(t) || INLINE_INSPECT.test(t);

function tierFor(family, text) {
  for (const p of T1_PREFIXES[family.file] ?? []) {
    if (text.startsWith(p)) return 1;
  }
  return family.tier;
}

function violationsFor(family) {
  const src = stripComments(readFileSync(R(family.file), "utf8"));
  const sites = extractSites(src, family.idioms);
  const bad = [];
  for (const s of sites) {
    const missing = [];
    if (!hasAction(s.text)) missing.push("next action");
    if (tierFor(family, s.text) === 2) {
      if (!hasSteps(s.text)) missing.push("steps");
      if (!hasEvidence(s.text)) missing.push("evidence");
    }
    if (missing.length) bad.push(`${family.file}:${s.line} — missing ${missing.join(" + ")}: ${s.text.slice(0, 90).replace(/\n/g, " ⏎ ")}…`);
  }
  return { sites, bad };
}

// --- the scanner ---------------------------------------------------------------
for (const family of FAMILIES) {
  test(`#166+#168 ${family.name}: every refusal carries its tier's recovery shape and every named target resolves`, () => {
    const { sites, bad } = violationsFor(family);
    assert.ok(sites.length >= family.min, `under-extraction guard: ${family.file} yielded ${sites.length} sites, floor is ${family.min} — fix the extractor, do not lower the floor`);
    assert.deepEqual(bad, [], `tier violations (remediation adds only the missing part — verdicts are not reworded):\n  ${bad.join("\n  ")}`);
    // #168 doc-trace, after the shape assertion: every pointer the refusal
    // names must resolve (existence only — wording stays free).
    const dangling = sites.flatMap((s) =>
      traceSite(s.text, CTX).targets.filter((t) => !t.ok).map((t) => `${family.file}:${s.line} — ${t.kind} '${t.token}': ${t.how}`),
    );
    assert.deepEqual(dangling, [], `#168 dangling doc pointers in ${family.file} (re-point the refusal or waive on the ticket — never mint a doc section):\n  ${dangling.join("\n  ")}`);
  });
}

test("#166 detector teeth: the known tui/afk docker-line drift is detectable", () => {
  // The exact pre-remediation tui.sh.tpl:71 text: a verdict with NO action.
  assert.equal(hasAction("docker CLI not found — is colima installed?"), false, "a bare question is not a next action — if this passes, the verb/command lists have gone blind");
  assert.equal(hasAction("docker CLI not found — is colima installed? (brew install colima docker && colima start)"), true, "the afk twin's text is the conformant shape");
});

test("#166 known residual (tracked, not silenced): a bare path mention reads as an action", () => {
  // The launchers.sh:71/84 class — "template render failed: bin/tui.sh (tpl
  // missing or corrupt?)" — was self-caught during detector design, NOT caught
  // by the scanner: a path-shaped token in the verdict satisfies CMD. The
  // sites are remediated, but the detector still under-approximates this
  // class. This fixture pins the residual so it is regression-checked: if a
  // future detector tightening flips the first assert, audit every
  // render/gate site that names an artifact, then flip it in the same commit.
  assert.equal(hasAction("template render failed: bin/tui.sh (tpl missing or corrupt?)"), true, "KNOWN RESIDUAL — the detector admits this blind class; see the PR #176 record and launchers.sh:71");
});

test("#166 tier data guard: overrides narrow to Tier 1, never widen a one-liner out of a Tier-2 family's stricter sites", () => {
  // Families-as-data must not be able to reclassify a multi-part site as T1
  // by prefix accident. The credential-violations prefix is NOT in the T1
  // override list, so it keeps keygate's family tier (2) regardless of what
  // text follows; a listed prefix DOES demote its site.
  const keygate = FAMILIES.find((f) => f.file === "bin/lib/keygate.sh");
  assert.equal(tierFor(keygate, "models.json credential violations — anything"), 2, "unlisted prefixes keep the family tier");
  assert.equal(tierFor(keygate, "node not found — anything"), 1, "listed prefixes demote to Tier 1");
  for (const p of T1_PREFIXES["bin/lib/keygate.sh"]) {
    assert.ok(!/^models\.json credential|^Model reference|^Extension smoke|^Entrypoint|^pi config dir/.test(p), `override prefix '${p}' must never shadow a Tier-2 site`);
  }
});

test("#166 exemplar control: afksync_guide's live output carries all four Tier-2 parts (#263: in the LOG — the console keeps the 1-line header)", () => {
  const lib = R("bin/lib/afksync.sh");
  const logf = join(mkdtempSync(join(tmpdir(), "refusalshape-")), "afk.log");
  const r = spawnSync("bash", ["-c", 'die() { exit 9; }; source "$1"; afksync_guide "sandcastle/20261021-120510-f63f43" 0 "$2"', "bash", lib, logf], { encoding: "utf8" });
  assert.equal(r.status, 0);
  // the console keeps only the header 1-liner (#263); the full guide — the
  // Tier-2 parts' home — appends to the human log
  assert.match(r.stderr, /The AFK run's automatic sync back onto main failed — your work is safe on the preserved branch/);
  assert.ok(!r.stderr.includes("Preserved branch:"), "the guide body is log-only under #263");
  const out = readFileSync(logf, "utf8");
  assert.ok(hasSteps(out), `no steps in:\n${out}`);
  assert.ok(hasEvidence(out), `no evidence in:\n${out}`);
  assert.ok(hasAction(out), `no next action in:\n${out}`);
});

// --- #168 doc-trace (target resolution) ---------------------------------------
// Population: the #166 extraction (floors unchanged) plus the 2 README-anchor
// info lines the #168 work order deliberately extends the trace to. Red-first
// protocol: the trace ran GREEN against the untouched tree (all 13 repo
// paths exist, all 6 repo flags ∈ accepted ∪ removed, both anchors live, all
// shape-captured tools whitelisted) — the red proof lives in the teeth below.

const ANCHOR_SCAN_FILES = [
  ...FAMILIES.map((f) => f.file),
  "bin/lib/modelsfile.sh", // not a refusal family; its info line names a README section
];

function anchorInfoSites() {
  const sites = [];
  for (const file of ANCHOR_SCAN_FILES) {
    const src = stripComments(readFileSync(R(file), "utf8"));
    for (const m of src.matchAll(/\binfo\s+"/g)) {
      const q = m.index + m[0].length - 1;
      const text = src.slice(q + 1, closeQuote(src, q));
      if (/README(?:'s|,)\s/.test(text)) {
        sites.push({ file, line: src.slice(0, m.index).split("\n").length, text });
      }
    }
  }
  return sites;
}

function tracePopulation() {
  const refusal = FAMILIES.flatMap((family) =>
    violationsFor(family).sites.map((s) => ({ file: family.file, line: s.line, text: s.text })),
  );
  return [...refusal, ...anchorInfoSites()];
}

test("#168 trace population: 70 refusal sites + 2 README-anchor info lines, and every target resolves", () => {
  const population = tracePopulation();
  assert.equal(population.length, 84, "population frozen at 70 + 2 + 1 + 1 + 1 + 1 + 1 + 7 (work order; #181 re-freeze adds the afkreport.sh preflight die, #189 re-freeze adds the afksync.sh CLI usage die, #218 re-freeze adds the afk.sh runtime-module die, #219 re-freeze adds the interactivebuild tailscale-smoke die, #225 re-freeze adds the interactivebuild stop-path die, #233 re-freeze adds the afklogrotate.sh source-guard die; #242 re-freeze adds the --name contract: the value refusal and the tsname.sh source guard at BOTH launchers, the empty-label refusal at BOTH launchers, and the tui-only --attach-vs---name refusal) — drift here means a conscious re-freeze and a skip-tally update, never a silent skip");
  const r = traceAll(population, CTX);
  assert.deepEqual(
    r.failures,
    [],
    `dangling doc pointers (re-point the refusal or waive on the ticket — never mint a doc section to satisfy a pointer):\n  ${r.failures.map((f) => `${f.file}:${f.line} — ${f.kind} '${f.token}': ${f.detail}`).join("\n  ")}`,
  );
});

test("#168 target census: resolvable targets, exactly as counted at the freeze", () => {
  const { tallies } = traceAll(tracePopulation(), CTX);
  const flat = (kind) => Object.fromEntries([...(tallies.get(kind) ?? new Map()).entries()].sort());
  assert.deepEqual(flat("repo-path"), {
    "bin/afk.sh": 2, "bin/init-repo.sh": 54, "bin/lib/afklog.awk": 1, "bin/lib/afklogrotate.sh": 1, "bin/lib/afkreport.sh": 1, "bin/lib/afksync.sh": 2, "bin/lib/envcheck.sh": 2,
    "bin/lib/herdrrelease.sh": 1, "bin/lib/imagebuild.sh": 2, "bin/lib/nodedeps.sh": 2, "bin/lib/tsname.sh": 2,
    "bin/lib/pimirror.sh": 2, "bin/lib/tpl/SETUP_ISSUE_TRACKER.md.tpl": 1, "bin/lib/tpl/afk.sh.tpl": 1,
    "bin/lib/tpl/tui.sh.tpl": 1, "bin/tui.sh": 2, "docs/specs/install-refactor.md": 1,
  }, "17 distinct repo-relative paths, 77 mentions (#181 re-freeze: the #181 afkreport.sh die names init-repo.sh and bin/lib/afkreport.sh; #189 re-freeze: the afksync.sh CLI usage die names bin/lib/afksync.sh; #218 re-freeze: the afk.sh runtime-module die names init-repo.sh; #219 re-freeze: the tailscale-smoke die names init-repo.sh; #225 re-freeze: the stop-path die names init-repo.sh; #242 re-freeze: the tsname.sh source guards name bin/lib/tsname.sh and bin/init-repo.sh; #233 re-freeze: the afklogrotate.sh source-guard die names init-repo.sh and bin/lib/afklogrotate.sh) — all exist on disk (existence-only rule)");
  assert.deepEqual(flat("flag"), { "--afk": 1, "--attach": 2, "--clean": 2, "--help": 3, "--model": 3, "--name": 10, "--preflight": 1, "--thinking": 2, "--yes": 1 },
    "9 distinct repo flags (incl. removed-of-record --afk, the #189 module-CLI --preflight, and the #242 launcher-only --name/--attach — grounded mechanically from the launcher parse arms) (accepted now also spans the module CLI surfaces — parseModuleCliFlags)");
  assert.deepEqual(flat("var"), { "$DF": 7, "$ENV_FILE": 1, "$EPI": 2, "$MAIN": 2, "$MODELS": 2, "$MODELS_SRC": 4, "$TUI": 2 },
    "7 resolvable vars via the assignment map (launcher input lines + keygate chain)");
  assert.deepEqual(flat("host-path"), { "~/.pi/agent/models.json": 3 },
    "host paths ground via the README Host prerequisites mention — never disk-checked (CI has no such file)");
  assert.deepEqual(flat("tool"), { brew: 5, colima: 6, docker: 7, git: 8, jq: 1, node: 1 },
    "6 distinct tools, every mention documented in the whitelist section (#219 re-freeze: the tailscale-smoke die's docker inspect-with head; #225 re-freeze: the stop-path die's docker inspect-with head)");
  assert.deepEqual(flat("readme-anchor"), { "Host prerequisites": 2 }, "both anchors name the pinned section");
});

test("#168 skip tallies are exact equalities — a new silent skip must red", () => {
  const { tallies } = traceAll(tracePopulation(), CTX);
  const flat = (kind) => Object.fromEntries([...(tallies.get(kind) ?? new Map()).entries()].sort());
  assert.deepEqual(flat("flag-external"), { "--abort": 1, "--entrypoint": 4, "--rm": 4, "-A3": 1, "-c": 3, "-d": 1, "-la": 2, "-n": 1, "-r": 1 },
    "external tool surface (docker/git probes; -r is keygate's embedded jq -r; -n is the #219 tailscale-smoke die's tail -n 40; -A3 and -d are the #225 stop-path die's grep -A3 and docker run -d)");
  assert.deepEqual(flat("var-skip"), {
    "$HASH_INPUTS": 1, "$IMAGE": 4, "$IMG": 2, "$NAME_RAW": 2, "$PK_MODEL_ERR": 2, "$PK_REFUSAL_TEXT": 1,
    "$PREV_MODEL_REF": 1, "$PREV_PROVIDER": 1, "$P_TR": 1, "$REPO": 4, "$SCRIPT_DIR": 2,
    "$SETUP_DOC": 1, "$THINKING": 1,
  }, "13 named vars quote runtime state, not targets (work-order list + the ${HASH_INPUTS[*]} census delta + #242's $NAME_RAW — the raw --name value the user passed, echoed verbatim in the refusal)");
  assert.deepEqual(flat("var-shell"), { "$1": 3, "$cid": 2, "$f": 1, "$lock": 1 }, "positionals/lowercase locals quote state ($cid ×2 is the #225 stop-path die's inspect-with recipe)");
  assert.deepEqual(flat("path-absolute"), {
    "/home/agent/.pi": 1, "/home/agent/.pi/agent": 1, "/home/agent/.pi/agent/extensions": 1,
    "/home/agent/.pi/agent/npm/node_modules": 1, "/usr/local/bin/sandcastle-entrypoint.sh": 1,
    "/home/agent/.tailscale/tailscaled.log": 1,
  }, "container namespace — never resolved repo-relative (work order table listed the entrypoint class; the interactivebuild probe paths are the same class; #219 re-freeze adds the tailscaled.log pointer)");
  assert.deepEqual(flat("namespace"), { ".sandcastle/": 1, ".sandcastle/.env": 1, ".sandcastle/afklock.mjs": 1, ".sandcastle/afksync.mjs": 1 }, "provisioning products / git-managed — grounded, not skipped silently (#218 re-freeze adds the shipped runtime modules)");
  assert.deepEqual(flat("url"), { "https://nodejs.org": 1 }, "network — out of scope by construction");
  assert.deepEqual(flat("issue-ref"), { "#158": 1, "#24": 1 }, "issue refs need the API — counted skips; a plausible later ticket covers them");
});

test("#168 the shared HEADING constant matches a live README heading and locates the whitelist section", () => {
  const line = readFileSync(R("README.md"), "utf8").split("\n").find((l) => l.startsWith("#") && l.includes(README_HEADING));
  assert.ok(line, `no README heading carries "${README_HEADING}" — renamed away? Re-point the ONE constant in test/lib/doctrace.mjs (the anchor class AND the tool whitelist consume it); never mint a section to satisfy a pointer`);
  assert.ok(CTX.prereqText.includes("~/.pi/agent/models.json"), "the section grounds the host-path class");
  assert.ok(["brew", "colima", "docker", "git", "jq", "node"].every((t) => CTX.prereqText.includes(t)), "the section is the tool whitelist");
});

test("#168 the namespace exemption is grounded: GLOSSARY's scaffold entry exists and names .sandcastle/", () => {
  const para = CTX.glossaryText.split(/\n\n/).find((p) => p.startsWith("**scaffold**"));
  assert.ok(para, "the .sandcastle/** skip class rests on the scaffold entry");
  assert.ok(para.includes(".sandcastle/"), "the entry must name the exempted namespace");
  assert.ok(glossaryHas("scaffold", CTX.glossaryText), "glossaryHas agrees with the paragraph scan");
});

test("#168 teeth: flags bite both ways", () => {
  const unknown = traceSite(TEETH.unknownFlag, CTX);
  assert.equal(unknown.ok, false, "--clen must red: neither accepted, removed-of-record, nor external surface");
  assert.deepEqual(unknown.targets.filter((t) => !t.ok).map((t) => `${t.kind}:${t.token}`), ["flag:--clen"]);
  const removed = traceSite(TEETH.removedFlagPasses, CTX);
  assert.equal(removed.ok, true, "a removed-of-record mention is grounding, not presence");
});

test("#168 teeth: paths and vars bite both ways", () => {
  const dangling = traceSite(TEETH.danglingPath, CTX);
  assert.equal(dangling.ok, false, "a repo path not on disk must red");
  assert.deepEqual(dangling.targets.filter((t) => !t.ok).map((t) => `${t.kind}:${t.token}`), ["repo-path:bin/lib/nosuchmodule.sh"]);
  assert.equal(traceSite(TEETH.livePathPasses, CTX).ok, true);
  const unknownVar = traceSite(TEETH.unknownVar, CTX);
  assert.equal(unknownVar.ok, false, "a named var outside the assignment map and the skip inventory must red");
  assert.deepEqual(unknownVar.targets.filter((t) => !t.ok).map((t) => `${t.kind}:${t.token}`), ["var:$NOSUCHVAR"]);
  assert.equal(traceSite(TEETH.skipVarPasses, CTX).ok, true, "runtime-state vars skip, counted");
});

test("#168 teeth: tools, GLOSSARY and anchors bite both ways", () => {
  const fake = traceSite(TEETH.fakeTool, CTX);
  assert.equal(fake.ok, false, "foobarnotreal not found must red: absent from the README whitelist section");
  assert.deepEqual(fake.targets.filter((t) => !t.ok).map((t) => `${t.kind}:${t.token}`), ["tool:foobarnotreal"]);
  assert.equal(traceSite(TEETH.liveToolPasses, CTX).ok, true);
  const term = traceSite(TEETH.danglingGlossary, CTX);
  assert.equal(term.ok, false, "a dangling **term** must red (0 live refs today; the class is load-bearing the day one appears)");
  assert.deepEqual(term.targets.filter((t) => !t.ok).map((t) => `${t.kind}:${t.token}`), ["glossary:nosuchterm"]);
  assert.equal(traceSite(TEETH.liveGlossaryPasses, CTX).ok, true);
  const renamed = traceSite(TEETH.renamedAnchor, CTX);
  assert.equal(renamed.ok, false, "an anchor phrase no live heading carries must red");
  assert.deepEqual(renamed.targets.filter((t) => !t.ok).map((t) => `${t.kind}:${t.token}`), ["readme-anchor:Host prerequisites expanded"]);
  assert.equal(traceSite(TEETH.liveAnchorPasses, CTX).ok, true);
});
