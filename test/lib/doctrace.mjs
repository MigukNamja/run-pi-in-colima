// #168 — doc-trace resolver for refusal next-action targets (test-side, pure).
//
// The #156 UX contract (contract 3) extends the herdrdocs doc-trace pattern to
// refusal recovery pointers: a pointer must resolve to ground truth — a README
// section that exists, a flag the installer actually accepts, a var the
// launchers actually assign, a repo path on disk, a tool the README documents,
// a GLOSSARY entry. Work order: #168 (population frozen: 68 refusal sites via
// the #166 extractor + 2 README-anchor info lines; the taxonomy table below is
// its dry-run inventory, re-censused at this tree's base — one delta:
// interactivebuild's `${HASH_INPUTS[*]}` joined the var-skip list).
//
// Boundaries (work order): existence only — wording stays free (#151/#166);
// no `command -v` (CI is offline by construction); no network (URLs and issue
// refs are counted skips — the #158 ref is a plausible later ticket); no
// refusal reworded; no README/GLOSSARY section minted to satisfy a pointer.
// `traceSite` never mutates state; context builders only read the repo.
import { existsSync } from "node:fs";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// --- the one shared heading constant -----------------------------------------
// Single owner: the README section the tool whitelist resolves against AND the
// live-heading check in refusalshape.test.mjs both consume this constant. If
// the section is renamed away, one dedicated test reds (the negative control).
export const README_HEADING = "Host prerequisites";

// --- frozen inventories (work order + census at this base) -------------------
// Named $VARs whose sites quote runtime state, not a target. A NEW named var
// in any traced site reds until it is consciously added here or made
// resolvable via the assignment map (the skip tallies are equalities too).
export const SKIP_VARS = new Set([
  "IMAGE", "IMG", "PK_MODEL_ERR", "PK_REFUSAL_TEXT", "PREV_MODEL_REF",
  "PREV_PROVIDER", "P_TR", "REPO", "SCRIPT_DIR", "SETUP_DOC", "THINKING",
  "HASH_INPUTS", // census delta vs the work order's list: `${HASH_INPUTS[*]}` (interactivebuild)
  "NAME_RAW", // #242: the raw --name value the user passed — runtime state, not a target
]);

// Long flags that are EXTERNAL tool surface (docker/git probes), not ours.
// Every long flag outside the installer's accepted ∪ removed set AND outside
// this list reds — a new silent skip must red (work order).
export const EXTERNAL_LONG_FLAGS = new Set(["rm", "entrypoint", "abort"]);

// $VARs the assignment map must resolve (work order: the launcher input lines
// tui.sh.tpl/afk.sh.tpl, keygate.sh's ENV_FILE chain and MODELS_SRC). Resolved
// values must classify as repo-path-or-exemption (host paths ground via the
// README's Host prerequisites mention).
export const RESOLVABLE_VARS = ["TUI", "MAIN", "DF", "EPI", "MODELS", "MODELS_SRC", "ENV_FILE"];

// Verbs that make a preceding token a tool invocation head. Shape-coupled and
// command-context-gated (see TOOL_HEAD) so prose like "sync merge refuses" or
// "commit or stash" never extracts; observed heads: brew install, colima
// start, docker run, git <sub>.
const HEAD_VERBS = ["install", "start", "run", "pull", "clone", "checkout", "merge", "add", "commit"];

// --- shapes -------------------------------------------------------------------
// One line per class; boundaries use lookbehind so path fragments inside
// larger tokens ($SCRIPT_DIR/lib/... , re-run, host.docker.internal) never
// split into false targets.
const URL = /https?:\/\/[^\s"'`)]+/g;
const ISSUE_REF = /#\d+\b/g;
const VAR_BRACED = /\$\{([A-Z][A-Z0-9_]*)(?:\[\*+\])?\}/g;
const VAR_NAMED = /\$([A-Z][A-Z0-9_]*)/g;
const VAR_SHELL = /\$([a-z][a-z0-9_]*|\d+)\b/g;
const HOST_PATH = /(?<![A-Za-z0-9_.\/-])(~\/[\w.][\w.\/-]*)/g; // leading dot allowed: ~/.pi/...
const NAMESPACE = /(?<![A-Za-z0-9_.\/-])(\.(?:sandcastle|git)(?:\/[\w.-]+)*\/?)/g;
const REPO_PATH = /(?<![A-Za-z0-9_.\/-])((?:bin|docs|test|prototype)\/[\w][\w.\/-]*)/g;
const ABS_PATH = /(?<![A-Za-z0-9_.\/-])(\/(?:usr|home|etc|opt|var|tmp)\/[\w][\w.\/-]*)/g;
const FLAG = /(?<![A-Za-z0-9_.$-])(--?[A-Za-z][\w-]*)/g;
// Tool shapes: (a) the site's first word is the missing tool ("jq not found",
// "docker CLI not found" — one capitalized surface-noun qualifier allowed;
// "Host pi config not found" starts uppercase and must NOT extract);
// (b) an invocation head in command context (start-of-text/line, ( ) && | ; ,
// . : —) followed by a HEAD_VERBS word. "not found" mid-sentence is prose.
const TOOL_NOTFOUND = /^([a-z][\w-]+)(?:\s+[A-Z][\w-]+)?\s+not found\b/;
const TOOL_HEAD = new RegExp(
  "(?:^|[\\n(>&|;,.:\\u2014])[ \\t]*([a-z][\\w-]+)[ \\t]+(?:" + HEAD_VERBS.join("|") + ")\\b",
  "g",
);
// README section anchors: "README, Host prerequisites" / "the README's X".
const README_ANCHOR = /\bREADME(?:'s|,)\s+(?:the\s+)?((?:[A-Z][\w-]*)(?:\s+[A-Za-z][\w-]*)*)/g;
// GLOSSARY entries quoted in a site: `**term**` (0 live today — resolver kept
// + mandatory teeth so the class is load-bearing the day one appears).
const GLOSSARY_REF = /\*\*([a-z][\w-]*)\*\*/g;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const stripTrailingDots = (s) => s.replace(/\.+$/, "");
const normPhrase = (s) => s.toLowerCase().replace(/\s+/g, " ").trim();

// --- context builders ---------------------------------------------------------

// The installer's flag sets, parsed mechanically from its arg-parse case arms:
// an arm whose body says "was removed" contributes to removed-of-record; every
// other pattern arm acts, so its flags are accepted. Raw token presence is NOT
// grounding (the work order): --afk lives only in a removal branch.
export function parseFlagSets(src) {
  const loopAt = src.indexOf("while [[ $# -gt 0 ]]; do");
  if (loopAt < 0) throw new Error("doctrace: arg-parse loop not found in init-repo.sh");
  const caseAt = src.indexOf('case "$1" in', loopAt);
  if (caseAt < 0) throw new Error("doctrace: arg-parse case block not found");
  const bodyStart = caseAt + 'case "$1" in'.length; // the preamble is not an arm
  // The terminator may be indented: init-repo.sh's esac sits at column 0, the
  // launchers' (`case "$1" in` inside `while [[ $# -gt 0 ]]; do`) is indented
  // inside the loop (#242 — the launcher flag grounding). First `esac` at a
  // line start (any indent) ends the arm list; no earlier line can start with
  // esac inside a case body.
  const endRel = src.slice(bodyStart).match(/^[ \t]*esac\b/m);
  const endAt = endRel ? bodyStart + endRel.index : -1;
  if (endAt < 0) throw new Error("doctrace: arg-parse case block not terminated");
  const accepted = new Set();
  const removed = new Set();
  for (const arm of src.slice(bodyStart, endAt).split(";;")) {
    const patEnd = arm.indexOf(")");
    if (patEnd < 0) continue;
    const isRemoved = /was removed/.test(arm);
    for (const raw of arm.slice(0, patEnd).split("|")) {
      const flag = raw.trim();
      if (!/^--?[A-Za-z][\w-]*$/.test(flag)) continue; // skips the *) wildcard
      (isRemoved ? removed : accepted).add(flag);
    }
  }
  return { accepted, removed };
}

// Module CLI surfaces (#189): a bin/lib module exec'd directly dispatches its
// argv through a `case "${1:-}" in` block (afksync.sh --preflight is the first
// live surface). Same accepted/removed rule as the installer's loop; the
// FIRST such case is the module's arg surface, and the anchors are teeth —
// a module that loses its dispatch reds here. Raw token presence is not
// grounding: a refusal may name a flag only the dispatch arm makes real.
export function parseModuleCliFlags(src, label) {
  const anchor = 'case "${1:-}" in';
  const caseAt = src.indexOf(anchor);
  if (caseAt < 0) throw new Error(`doctrace: module CLI case dispatch not found in ${label}`);
  const bodyStart = caseAt + anchor.length;
  const endAt = src.indexOf("\n  esac", bodyStart); // module dispatches indent their closing esac
  if (endAt < 0) throw new Error(`doctrace: module CLI case block not terminated in ${label}`);
  const accepted = new Set();
  const removed = new Set();
  for (const arm of src.slice(bodyStart, endAt).split(";;")) {
    const patEnd = arm.indexOf(")");
    if (patEnd < 0) continue;
    const isRemoved = /was removed/.test(arm);
    for (const raw of arm.slice(0, patEnd).split("|")) {
      const flag = raw.trim();
      if (!/^--?[A-Za-z][\w-]*$/.test(flag)) continue; // skips the *) wildcard
      (isRemoved ? removed : accepted).add(flag);
    }
  }
  return { accepted, removed };
}

// Assignment map for $VAR resolution, self-grounding: harvested from the given
// sources' `NAME=value` lines (the launcher input lines + keygate's chain),
// right-hand sides chained through $VAR references at resolve time.
export function buildVarMap(sources) {
  const map = new Map(); // NAME -> [{ file, rhs }]
  const put = (file, name, rhs) => {
    if (!map.has(name)) map.set(name, []);
    map.get(name).push({ file, rhs });
  };
  for (const { file, src } of sources) {
    for (const line of src.split("\n")) {
      for (const m of line.matchAll(/(?:^|[;\s])([A-Z][A-Z0-9_]*)=("[^"]*"|'[^']*'|[^;\s]+)/g)) {
        if (m[1] === "HOME") continue; // reserved host context: $HOME in an RHS means the host home (~), never a harvested container assignment (the launchers export HOME=/home/agent for the sandbox)
        put(file, m[1], m[2].replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1"));
      }
    }
  }
  return map;
}

// Resolve one RHS through the map, chaining $VAR references (cycle-guarded).
// Unassignable refs stay as `$NAME` holes; classifyResolved strips them.
function resolveRhs(rhs, map, stack) {
  let out = rhs;
  for (const m of [...out.matchAll(/\$([A-Z][A-Z0-9_]*)/g)]) {
    const name = m[1];
    if (stack.has(name)) return null; // cycle — unresolvable
    const entries = map.get(name);
    if (!entries) continue; // hole — kept literal, classifier strips it
    for (const e of entries) {
      stack.add(name);
      const inner = resolveRhs(e.rhs, map, stack);
      stack.delete(name);
      if (inner === null) return null;
      if (inner !== undefined) out = out.split(m[0]).join(inner);
    }
  }
  return out;
}

function classifyResolved(value, ctx) {
  let v = value.replace(/^\$HOME/, "~");
  for (;;) {
    const stripped = v.replace(/^\$[A-Z0-9_]+\//, "");
    if (stripped === v) break;
    v = stripped;
  }
  if (/^\.(?:sandcastle|git)\b/.test(v)) return { ok: true, how: "namespace exemption" };
  if (/^~\//.test(v)) {
    return { ok: ctx.prereqText.includes(v.slice(1)), how: "host path vs README " + README_HEADING };
  }
  if (/^(?:bin|docs|test|prototype)\//.test(v)) {
    return { ok: existsSync(join(ctx.repoRoot, v)), how: "repo path on disk" };
  }
  return { ok: false, how: "resolves to neither a repo path nor an exemption" };
}

export function buildCtx({ repoRoot, readmeText, glossaryText, initRepoSrc, assignmentSources, extraFlagSources = [] }) {
  const headings = [...readmeText.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => m[1].trim());
  const headingAt = readmeText.split("\n").findIndex((l) => l.startsWith("#") && l.includes(README_HEADING));
  if (headingAt < 0) throw new Error(`doctrace: no README heading carries "${README_HEADING}"`);
  const rest = readmeText.split("\n").slice(headingAt + 1);
  const nextAt = rest.findIndex((l) => /^#{1,6}\s/.test(l));
  const prereqText = (nextAt < 0 ? rest : rest.slice(0, nextAt)).join("\n");
  const installer = parseFlagSets(initRepoSrc);
  const accepted = new Set(installer.accepted);
  const removed = new Set(installer.removed);
  for (const { file, src } of extraFlagSources) {
    const parsed = parseModuleCliFlags(src, file);
    for (const f of parsed.accepted) accepted.add(f);
    for (const f of parsed.removed) removed.add(f);
  }
  return {
    repoRoot,
    headings,
    prereqText,
    glossaryText,
    flagSets: { accepted, removed },
    varMap: buildVarMap(assignmentSources),
  };
}

// Convenience loader (reads only; keeps refusalshape.test.mjs thin).
// bin/lib/afksync.sh is always a flag source (#189): the runner's shared
// preflight surface (`--preflight`) lives there, and refusals anywhere may
// name it.
// The launcher templates are flag sources too (#242): the launchers' own
// --name/--attach surfaces are grounded mechanically from their arg-parse
// arms (same parseFlagSets shape — `while [[ $# -gt 0 ]]; do` + `case "$1"
// in`), so a refusal may name a launcher flag only that launcher's parse arm
// makes real. Raw token presence is NOT grounding.
export function buildCtxFromRepo(repoRoot, files) {
  const rd = (p) => readFileSync(join(repoRoot, p), "utf8");
  const ctx = buildCtx({
    repoRoot,
    readmeText: rd("README.md"),
    glossaryText: rd("GLOSSARY.md"),
    initRepoSrc: rd("bin/init-repo.sh"),
    assignmentSources: files.map((file) => ({ file, src: rd(file) })),
    extraFlagSources: ["bin/lib/afksync.sh"].map((file) => ({ file, src: rd(file) })),
  });
  for (const tpl of ["bin/lib/tpl/tui.sh.tpl", "bin/lib/tpl/afk.sh.tpl"]) {
    const parsed = parseFlagSets(rd(tpl));
    for (const f of parsed.accepted) ctx.flagSets.accepted.add(f);
    for (const f of parsed.removed) ctx.flagSets.removed.add(f);
  }
  return ctx;
}

export function glossaryHas(term, glossaryText) {
  return new RegExp(`(?:^|\\n)\\*\\*${escapeRe(term)}\\*\\*\\s*—`, "m").test(glossaryText);
}

// --- the resolver --------------------------------------------------------------

function resolveVar(name, ctx) {
  const entries = ctx.varMap.get(name);
  if (!entries) return { ok: false, how: "no assignment found for a RESOLVABLE var" };
  for (const e of entries) {
    const resolved = resolveRhs(e.rhs, ctx.varMap, new Set([name]));
    if (resolved === null) return { ok: false, how: `assignment chain cycle (${e.file})` };
    const c = classifyResolved(resolved, ctx);
    if (!c.ok) return { ok: false, how: `${e.file}: "${e.rhs}" → ${c.how}` };
  }
  return { ok: true, how: "assignment-map resolved" };
}

// Trace one site's text. Returns { ok, targets, skips } — targets are the
// resolvable next-action pointers (existence-only), skips the counted classes.
export function traceSite(text, ctx) {
  const targets = [];
  const skips = [];
  const push = (kind, token, ok, how) => targets.push({ kind, token, ok, how });

  for (const m of text.matchAll(URL)) skips.push({ kind: "url", token: m[0] });
  for (const m of text.matchAll(ISSUE_REF)) skips.push({ kind: "issue-ref", token: m[0] });

  for (const re of [VAR_BRACED, VAR_NAMED]) {
    for (const m of text.matchAll(re)) {
      const name = m[1];
      if (RESOLVABLE_VARS.includes(name)) {
        const r = resolveVar(name, ctx);
        push("var", `$${name}`, r.ok, r.how);
      } else if (SKIP_VARS.has(name)) {
        skips.push({ kind: "var-skip", token: `$${name}` });
      } else {
        push("var", `$${name}`, false, "named var is in neither the resolvable map nor the frozen skip inventory");
      }
    }
  }
  for (const m of text.matchAll(VAR_SHELL)) skips.push({ kind: "var-shell", token: `$${m[1]}` });

  for (const m of text.matchAll(HOST_PATH)) {
    push("host-path", m[1], ctx.prereqText.includes(m[1].slice(1)), "host path must be documented in README " + README_HEADING);
  }
  for (const m of text.matchAll(NAMESPACE)) skips.push({ kind: "namespace", token: m[1] });
  for (const m of text.matchAll(REPO_PATH)) {
    const p = stripTrailingDots(m[1]);
    push("repo-path", p, existsSync(join(ctx.repoRoot, p)), "repo-relative path must exist");
  }
  for (const m of text.matchAll(ABS_PATH)) skips.push({ kind: "path-absolute", token: stripTrailingDots(m[1]) });

  for (const m of text.matchAll(FLAG)) {
    const flag = m[1];
    if (flag.startsWith("--")) {
      const bare = flag.slice(2);
      if (ctx.flagSets.accepted.has(flag) || ctx.flagSets.removed.has(flag)) {
        push("flag", flag, true, ctx.flagSets.removed.has(flag) ? "removed-of-record" : "installer-accepted");
      } else if (EXTERNAL_LONG_FLAGS.has(bare)) {
        skips.push({ kind: "flag-external", token: flag });
      } else {
        push("flag", flag, false, "long flag is neither installer-accepted, removed-of-record, nor known external surface");
      }
    } else {
      skips.push({ kind: "flag-external", token: flag }); // short flags are external surface
    }
  }

  const nf = text.match(TOOL_NOTFOUND);
  if (nf) push("tool", nf[1], ctx.prereqText.includes(nf[1]), "tool must be documented in README " + README_HEADING);
  for (const m of text.matchAll(TOOL_HEAD)) {
    push("tool", m[1], ctx.prereqText.includes(m[1]), "tool must be documented in README " + README_HEADING);
  }
  for (const m of text.matchAll(README_ANCHOR)) {
    push("readme-anchor", m[1], ctx.headings.some((h) => normPhrase(h).includes(normPhrase(m[1]))), "phrase must appear in a live `^#+` README heading");
  }
  for (const m of text.matchAll(GLOSSARY_REF)) {
    push("glossary", m[1], glossaryHas(m[1], ctx.glossaryText), "**term** paragraph must exist in GLOSSARY");
  }

  return { ok: targets.every((t) => t.ok), targets, skips };
}

// Trace a whole population; aggregate failures and per-class tallies (the
// skip counts are asserted as exact equalities by the suite — a new silent
// skip must red).
export function traceAll(sites, ctx) {
  const failures = [];
  const tallies = new Map(); // kind -> Map(token -> n)
  const bump = (kind, token) => {
    if (!tallies.has(kind)) tallies.set(kind, new Map());
    const m = tallies.get(kind);
    m.set(token, (m.get(token) ?? 0) + 1);
  };
  for (const s of sites) {
    const r = traceSite(s.text, ctx);
    for (const t of r.targets) {
      bump(t.kind, t.token);
      if (!t.ok) failures.push({ file: s.file, line: s.line, kind: t.kind, token: t.token, detail: t.how });
    }
    for (const k of r.skips) bump(k.kind, k.token);
  }
  return { ok: failures.length === 0, failures, tallies };
}

// --- teeth fixtures (asserted red/green by refusalshape.test.mjs) --------------
// Each fixture is a deliberately dangling or deliberately sound site text; the
// teeth prove every class bites in BOTH directions on the live context.
export const TEETH = {
  unknownFlag: "re-run bin/init-repo.sh --clen to retry", // red: not accepted/removed/external
  removedFlagPasses: "re-run bin/init-repo.sh --use-host-key to retry", // green: removed-of-record
  danglingPath: "bin/lib/nosuchmodule.sh missing — re-run bin/init-repo.sh", // red: path not on disk
  livePathPasses: "bin/lib/envcheck.sh missing — re-run bin/init-repo.sh", // green
  fakeTool: "foobarnotreal not found — brew install foobarnotreal", // red: not in README section
  liveToolPasses: "jq not found — brew install jq", // green
  unknownVar: "re-run with $NOSUCHVAR set to retry", // red: unclassified named var
  skipVarPasses: "$REPO is not a git repository — git clone first, then re-run bin/init-repo.sh inside the clone.", // green: counted skip
  danglingGlossary: "see **nosuchterm** in the GLOSSARY for the rule", // red: no such entry
  liveGlossaryPasses: "the **scaffold** is provisioned by one installer run", // green
  renamedAnchor: "(README, Host prerequisites expanded)", // red: no such heading
  liveAnchorPasses: "(README, Host prerequisites)", // green
};
