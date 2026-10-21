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
// prefix (stable across line drift). Template sites are scanned in TEMPLATE
// source (render-equality is guarded by the golden lockstep tests); module
// sites are scanned comment-stripped (the #154 pin pattern). Presence only:
// target-existence tracing is #168, exit codes #167, home dedup #170;
// GLOSSARY-pinned sentences and info/progress lines are out of scope.
//
// Red-first protocol (work order, mandatory): this scanner ran against the
// untouched tree BEFORE any message edit; the failure list is the PR body's
// remediation checklist. Remediation adds only the missing part — verdicts
// are not reworded.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const R = (p) => resolve(import.meta.dirname, "..", p);

const FAMILIES = [
  { name: "tui.sh.tpl preflight ERROR", file: "bin/lib/tpl/tui.sh.tpl", idioms: ["error"], tier: 1, min: 10 },
  { name: "afk.sh.tpl preflight die", file: "bin/lib/tpl/afk.sh.tpl", idioms: ["die"], tier: 1, min: 13 },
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
  test(`#166 ${family.name}: every refusal carries its tier's recovery shape`, () => {
    const { sites, bad } = violationsFor(family);
    assert.ok(sites.length >= family.min, `under-extraction guard: ${family.file} yielded ${sites.length} sites, floor is ${family.min} — fix the extractor, do not lower the floor`);
    assert.deepEqual(bad, [], `tier violations (remediation adds only the missing part — verdicts are not reworded):\n  ${bad.join("\n  ")}`);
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

test("#166 exemplar control: afksync_guide's live output carries all four Tier-2 parts", () => {
  const lib = R("bin/lib/afksync.sh");
  const r = spawnSync("bash", ["-c", 'die() { exit 9; }; source "$1"; afksync_guide "sandcastle/20261021-120510-f63f43" 0', "bash", lib], { encoding: "utf8" });
  assert.equal(r.status, 0);
  const out = r.stderr;
  assert.ok(hasSteps(out), `no steps in:\n${out}`);
  assert.ok(hasEvidence(out), `no evidence in:\n${out}`);
  assert.ok(hasAction(out), `no next action in:\n${out}`);
});
