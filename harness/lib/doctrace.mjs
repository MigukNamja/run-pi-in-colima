import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveRhs } from "./doctraceresolve.mjs";
import { buildVarMap, mergeCaseFlagSets } from "./docshellparse.mjs";
import { escapeRe, normPhrase, stripTrailingDots } from "./docnorm.mjs";

export const README_HEADING = "Host prerequisites";

export const SKIP_VARS = new Set([
  "IMAGE", "IMG", "PK_MODEL_ERR", "PK_REFUSAL_TEXT", "PK_REQUIRED_LIST", "PREV_MODEL_REF",
  "PREV_PROVIDER", "P_TR", "PROXY_STORE_DIR", "REPO", "SCRIPT_DIR", "SENT_REINIT_SHIPS_LIBS",
  "SENT_RUN_TO_PROVISION", "SETUP_DOC", "THINKING",
  "HASH_INPUTS",
  "NAME_RAW",
]);

export const EXTERNAL_LONG_FLAGS = new Set(["rm", "entrypoint", "abort"]);

export const RESOLVABLE_VARS = ["TUI", "MAIN", "DF", "EPI", "MODELS", "MODELS_SRC", "ENV_FILE"];

const HEAD_VERBS = ["install", "start", "run", "pull", "clone", "checkout", "merge", "add", "commit"];

const URL = /https?:\/\/[^\s"'`)]+/g;
const ISSUE_REF = /#\d+\b/g;
const VAR_BRACED = /\$\{([A-Z][A-Z0-9_]*)(?:\[\*+\])?\}/g;
const VAR_NAMED = /\$([A-Z][A-Z0-9_]*)/g;
const VAR_SHELL = /\$([a-z][a-z0-9_]*|\d+)\b/g;
const HOST_PATH = /(?<![A-Za-z0-9_.\/-])(~\/[\w.][\w.\/-]*)/g;
const NAMESPACE = /(?<![A-Za-z0-9_.\/-])(\.(?:sandcastle|git)(?:\/[\w.-]+)*\/?)/g;
const REPO_PATH = /(?<![A-Za-z0-9_.\/-])((?:bin|docs|test|prototype)\/[\w][\w.\/-]*)/g;
const ABS_PATH = /(?<![A-Za-z0-9_.\/-])(\/(?:usr|home|etc|opt|var|tmp)\/[\w][\w.\/-]*)/g;
const FLAG = /(?<![A-Za-z0-9_.$-])(--?[A-Za-z][\w-]*)/g;
const TOOL_NOTFOUND = /^([a-z][\w-]+)(?:\s+[A-Z][\w-]+)?\s+not found\b/;
const TOOL_HEAD = new RegExp(
  "(?:^|[\\n(>&|;,.:\\u2014])[ \\t]*([a-z][\\w-]+)[ \\t]+(?:" + HEAD_VERBS.join("|") + ")\\b",
  "g",
);
const README_ANCHOR = /\bREADME(?:'s|,)\s+(?:the\s+)?((?:[A-Z][\w-]*)(?:\s+[A-Za-z][\w-]*)*)/g;
const GLOSSARY_REF = /\*\*([a-z][\w-]*)\*\*/g;

export function parseFlagSets(src, label) {
  assert(typeof src === "string", `parseFlagSets read ${JSON.stringify(label)} for the flags its documentation is grounded against, and it looks for the arg-parse loop inside that text — anything else throws before a single flag is read`);
  assert(label?.length > 0, `parseFlagSets was handed ${JSON.stringify(label)} as the name to report when the script it reads carries no arg-parse loop, and the message the caller sees is built from it — an unnamed source reports a failure the reader cannot act on`);
  const loopAt = src.indexOf("while [[ $# -gt 0 ]]; do");
  if (loopAt < 0) throw new Error(`doctrace: ${label} carries no "while [[ $# -gt 0 ]]; do" arg-parse loop — the flag grounding reads that loop, so restore it or point the caller at the script that carries one`);
  const caseAt = src.indexOf('case "$1" in', loopAt);
  if (caseAt < 0) throw new Error(`doctrace: ${label} has no 'case "$1" in' block after its arg-parse loop — the flag arms live in that block, so restore it`);
  const bodyStart = caseAt + 'case "$1" in'.length;
  const endRel = src.slice(bodyStart).match(/^[ \t]*esac\b/m);
  const endAt = endRel ? bodyStart + endRel.index : -1;
  if (endAt < 0) throw new Error(`doctrace: ${label}'s arg-parse case block is not terminated — add the esac that closes it`);
  return mergeCaseFlagSets(src.slice(bodyStart, endAt));
}

export function parseModuleCliFlags(src, label) {
  assert(typeof src === "string", `parseModuleCliFlags read ${JSON.stringify(label)} for the flags its documentation is grounded against, and it looks for the module's case dispatch inside that text — anything else throws before a single flag is read`);
  assert(label?.length > 0, `parseModuleCliFlags was handed ${JSON.stringify(label)} as the name to report when the module carries no case dispatch, and the message the caller sees is built from it — an unnamed source reports a failure the reader cannot act on`);
  const anchor = 'case "${1:-}" in';
  const caseAt = src.indexOf(anchor);
  if (caseAt < 0) throw new Error(`doctrace: module CLI case dispatch not found in ${label}`);
  const bodyStart = caseAt + anchor.length;
  const endAt = src.indexOf("\n  esac", bodyStart);
  if (endAt < 0) throw new Error(`doctrace: module CLI case block not terminated in ${label}`);
  return mergeCaseFlagSets(src.slice(bodyStart, endAt));
}

function classifyResolved(value, ctx) {
  assert(typeof value === "string", `classifyResolved decided whether ${JSON.stringify(value)} is a path the tree or the host must hold, and it strips the variable prefixes off that value before testing it — anything else throws before the classification runs`);
  assert(typeof ctx?.prereqText === "string", `classifyResolved tested ${JSON.stringify(value)} against the ${JSON.stringify(ctx?.prereqText)} the README's host prerequisites carry, and a host path is accepted only when that text names it — anything else reads as absent for every host path`);
  let v = value.replace(/^\$HOME/, "~");
  for (let guard = v.length; guard > 0 && /^\$[A-Z0-9_]+\//.test(v); guard--) {
    v = v.replace(/^\$[A-Z0-9_]+\//, "");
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
  assert(typeof readmeText === "string", `buildCtx read ${JSON.stringify(readmeText?.length)} characters of README for the host prerequisites every path in the docs is tested against, and it cuts that text at the next heading — anything else throws before a single target is grounded`);
  assert(Array.isArray(assignmentSources), `buildCtx read ${JSON.stringify(assignmentSources?.length)} source(s) of shell assignments for the variables the docs name, and it walks that list into the variable map — anything else throws before a single variable is grounded`);
  const headings = [...readmeText.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => m[1].trim());
  const headingAt = readmeText.split("\n").findIndex((l) => l.startsWith("#") && l.includes(README_HEADING));
  if (headingAt < 0) throw new Error(`doctrace: no README heading carries "${README_HEADING}"`);
  const rest = readmeText.split("\n").slice(headingAt + 1);
  const nextAt = rest.findIndex((l) => /^#{1,6}\s/.test(l));
  const prereqText = (nextAt < 0 ? rest : rest.slice(0, nextAt)).join("\n");
  const installer = parseFlagSets(initRepoSrc, "bin/init-repo.sh");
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

export function buildCtxFromRepo(repoRoot, files) {
  assert(repoRoot?.length > 0, `buildCtxFromRepo read the tree at ${JSON.stringify(repoRoot)} for every path the docs mention, and it joins each one onto that root — an empty root resolves every repo path against the launch directory and answers for files that are not this tree's`);
  assert(Array.isArray(files), `buildCtxFromRepo read ${JSON.stringify(files?.length)} source(s) for the variables the docs name, and it walks that list into the variable map — anything else throws before a single variable is grounded`);
  const rd = (p) => {
    assert(p?.length > 0, `the grounding read ${JSON.stringify(p)} out of the tree at ${JSON.stringify(repoRoot)}, and it joins that value onto the root before reading it — an empty value reads the tree root as a document`);
    assert(existsSync(join(repoRoot, p)), `the grounding is about to read ${JSON.stringify(p)} out of the tree at ${JSON.stringify(repoRoot)}, and a missing document throws an ENOENT from inside the read — the assertion names the file the grounding could not read`);
    return readFileSync(join(repoRoot, p), "utf8");
  };
  const ctx = buildCtx({
    repoRoot,
    readmeText: rd("README.md"),
    glossaryText: rd("GLOSSARY.md"),
    initRepoSrc: rd("bin/init-repo.sh"),
    assignmentSources: files.map((file) => ({ file, src: rd(file) })),
    extraFlagSources: ["bin/lib/afksync.sh"].map((file) => ({ file, src: rd(file) })),
  });
  const parsed = parseFlagSets(rd("bin/lib/launcherlib.sh"), "bin/lib/launcherlib.sh");
  const { accepted, removed } = ctx.flagSets;
  for (const f of parsed.accepted) accepted.add(f);
  for (const f of parsed.removed) removed.add(f);
  return ctx;
}

export function glossaryHas(term, glossaryText) {
  assert(term?.length > 0, `glossaryHas looked for a definition of ${JSON.stringify(term)} in the GLOSSARY, and the term is pasted into the lookup pattern — an empty term matches the em dash at the start of every paragraph and any document passes as defined`);
  assert(typeof glossaryText === "string", `glossaryHas looked for ${JSON.stringify(term)} inside ${JSON.stringify(glossaryText?.length)} characters of GLOSSARY, and it tests a generated pattern against that text — anything else throws before the definition is looked for`);
  return new RegExp(`(?:^|\\n)\\*\\*${escapeRe(term)}\\*\\*\\s*—`, "m").test(glossaryText);
}

function resolveVar(name, ctx) {
  assert(name?.length > 0, `resolveVar looked up ${JSON.stringify(name)} in the assignment map the docs are grounded against, and the name is the key that map is read by — an empty key answers for every variable the sources do not assign`);
  assert(ctx?.varMap instanceof Map, `resolveVar looked up ${JSON.stringify(name)} in the ${JSON.stringify(ctx?.varMap)} the grounding was handed, and it reads that value as the assignment map — anything else throws inside the lookup rather than reporting the variable as unassigned`);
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

function traceVars(text, ctx, targets, skips) {
  assert(typeof text === "string", `traceVars looked for ${JSON.stringify(VAR_BRACED)} and ${JSON.stringify(VAR_NAMED)} inside ${JSON.stringify(text?.length)} characters, and it scans that text for the variables the docs name — anything else throws before a single variable is traced`);
  assert(Array.isArray(targets) && Array.isArray(skips), `traceVars collected ${JSON.stringify(targets.length)} target(s) and ${JSON.stringify(skips.length)} exemption(s) out of the documentation, and it pushes to both — anything else throws on the first variable the scan finds`);
  for (const re of [VAR_BRACED, VAR_NAMED]) {
    for (const m of text.matchAll(re)) {
      const name = m[1];
      if (RESOLVABLE_VARS.includes(name)) {
        const r = resolveVar(name, ctx);
        targets.push({ kind: "var", token: `$${name}`, ok: r.ok, how: r.how });
      } else if (SKIP_VARS.has(name)) {
        skips.push({ kind: "var-skip", token: `$${name}` });
      } else {
        targets.push({ kind: "var", token: `$${name}`, ok: false, how: "named var is in neither the resolvable map nor the frozen skip inventory" });
      }
    }
  }
  for (const m of text.matchAll(VAR_SHELL)) skips.push({ kind: "var-shell", token: `$${m[1]}` });
}

function hostPathTarget(token, ctx) {
  assert(token?.length > 0, `hostPathTarget asked whether the host path ${JSON.stringify(token)} is documented, and the check drops its first character before searching the README — an empty token searches the README for the empty string and answers yes for every path`);
  assert(typeof ctx?.prereqText === "string", `hostPathTarget asked whether ${JSON.stringify(token)} is documented in the ${JSON.stringify(ctx?.prereqText)} the README's host prerequisites carry, and a path is accepted only when that text names it — anything else reads as undocumented for every host path`);
  return { kind: "host-path", token, ok: ctx.prereqText.includes(token.slice(1)), how: "host path must be documented in README " + README_HEADING };
}

function tracePaths(text, ctx, targets, skips) {
  assert(typeof text === "string", `tracePaths looked for the paths ${JSON.stringify(text?.length)} characters of documentation name, and it scans that text for the host paths and repo paths the tree is asked to hold — anything else throws before a single path is traced`);
  assert(Array.isArray(targets), `tracePaths collected ${JSON.stringify(targets.length)} path target(s) out of the documentation, and it pushes each one onto that list — anything else throws on the first path the scan finds`);
  for (const m of text.matchAll(HOST_PATH)) {
    targets.push(hostPathTarget(m[1], ctx));
  }
  for (const m of text.matchAll(NAMESPACE)) skips.push({ kind: "namespace", token: m[1] });
  for (const m of text.matchAll(REPO_PATH)) {
    const p = stripTrailingDots(m[1]);
    targets.push({ kind: "repo-path", token: p, ok: existsSync(join(ctx.repoRoot, p)), how: "repo-relative path must exist" });
  }
  for (const m of text.matchAll(ABS_PATH)) skips.push({ kind: "path-absolute", token: stripTrailingDots(m[1]) });
}

function classifyLongFlag(flag, ctx) {
  assert(flag?.length > 2, `classifyLongFlag classified the long flag ${JSON.stringify(flag)} against the installer's accepted set, and it reads the name off after the two dashes — a value that short carries no name and matches neither set`);
  assert(ctx?.flagSets !== undefined, `classifyLongFlag classified ${JSON.stringify(flag)} against the ${JSON.stringify(ctx?.flagSets)} the installer and its modules were read for, and both sets come from there — anything else throws on the first flag the docs mention`);
  const bare = flag.slice(2);
  const { accepted, removed } = ctx.flagSets;
  if (accepted.has(flag) || removed.has(flag)) return { kind: "flag", token: flag, ok: true, how: removed.has(flag) ? "removed-of-record" : "installer-accepted" };
  if (EXTERNAL_LONG_FLAGS.has(bare)) return { skip: { kind: "flag-external", token: flag } };
  return { kind: "flag", token: flag, ok: false, how: "long flag is neither installer-accepted, removed-of-record, nor known external surface" };
}

function traceFlags(text, ctx, targets, skips) {
  assert(typeof text === "string", `traceFlags looked for ${JSON.stringify(FLAG)} inside ${JSON.stringify(text?.length)} characters of documentation, and it scans that text for the flags the tree accepts — anything else throws before a single flag is traced`);
  assert(Array.isArray(targets), `traceFlags collected ${JSON.stringify(targets.length)} flag target(s) out of the documentation, and it pushes each ungrounded one onto that list — anything else throws on the first flag the scan finds`);
  for (const m of text.matchAll(FLAG)) {
    const r = m[1].startsWith("--") ? classifyLongFlag(m[1], ctx) : { skip: { kind: "flag-external", token: m[1] } };
    if (r.skip) skips.push(r.skip);
    else targets.push(r);
  }
}

function traceDocs(text, ctx, targets) {
  assert(typeof text === "string", `traceDocs looked for the tools and glossary terms inside ${JSON.stringify(text?.length)} characters of documentation, and it scans that text for each — anything else throws before a single mention is traced`);
  assert(Array.isArray(targets), `traceDocs collected ${JSON.stringify(targets.length)} target(s) out of the documentation, and it pushes each tool, anchor and glossary term onto that list — anything else throws on the first mention the scan finds`);
  const nf = text.match(TOOL_NOTFOUND);
  if (nf) targets.push({ kind: "tool", token: nf[1], ok: ctx.prereqText.includes(nf[1]), how: "tool must be documented in README " + README_HEADING });
  for (const m of text.matchAll(TOOL_HEAD)) {
    targets.push({ kind: "tool", token: m[1], ok: ctx.prereqText.includes(m[1]), how: "tool must be documented in README " + README_HEADING });
  }
  for (const m of text.matchAll(README_ANCHOR)) {
    targets.push({ kind: "readme-anchor", token: m[1], ok: ctx.headings.some((h) => normPhrase(h).includes(normPhrase(m[1]))), how: "phrase must appear in a live `^#+` README heading" });
  }
  for (const m of text.matchAll(GLOSSARY_REF)) {
    targets.push({ kind: "glossary", token: m[1], ok: glossaryHas(m[1], ctx.glossaryText), how: "**term** paragraph must exist in GLOSSARY" });
  }
}

export function traceSite(text, ctx) {
  assert(typeof text === "string", `traceSite grounded the ${JSON.stringify(text?.length)} characters of one document against the tree, and every scan it runs reads that text — anything else throws before a single target is collected`);
  const targets = [];
  const skips = [];

  for (const m of text.matchAll(URL)) skips.push({ kind: "url", token: m[0] });
  for (const m of text.matchAll(ISSUE_REF)) skips.push({ kind: "issue-ref", token: m[0] });

  traceVars(text, ctx, targets, skips);
  tracePaths(text, ctx, targets, skips);
  traceFlags(text, ctx, targets, skips);
  traceDocs(text, ctx, targets);

  const result = { ok: targets.every((t) => t.ok), targets, skips };
  assert(result.targets.every((t) => typeof t.ok === "boolean"), `traceSite grounded ${JSON.stringify(result.targets.length)} target(s) and ${JSON.stringify(result.skips.length)} exemption(s) out of ${JSON.stringify(text.length)} characters, and the site's verdict is that every target passed — a target whose verdict is not a boolean is reported as grounded in a document that says otherwise`);
  return result;
}

export function traceAll(sites, ctx) {
  assert(Array.isArray(sites), `traceAll grounded ${JSON.stringify(sites?.length)} document(s) against the tree, and it walks that list one document at a time — anything else throws before a single file is read`);
  const failures = [];
  const tallies = new Map();
  const bump = (kind, token) => {
    assert(kind?.length > 0, `traceAll counted a mention of ${JSON.stringify(token)} under the kind ${JSON.stringify(kind)}, and the tally is read by that kind — an empty kind collects every uncategorised mention into one entry that names nothing`);
    assert(token?.length > 0, `traceAll counted a mention under the kind ${JSON.stringify(kind)}, and the tally is keyed by the token that was mentioned — an empty key merges every blank mention into one entry the report cannot name`);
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
  const result = { ok: failures.length === 0, failures, tallies };
  assert(result.failures.every((f) => typeof f.file === "string"), `traceAll grounded ${JSON.stringify(sites.length)} document(s) and found ${JSON.stringify(result.failures.length)} ungrounded mention(s), and each failure names the file it was read from — a failure that does not point at a file cannot be sent back to whoever wrote it`);
  return result;
}

export const TEETH = {
  unknownFlag: "re-run bin/init-repo.sh --clen to retry",
  removedFlagPasses: "re-run bin/init-repo.sh --use-host-key to retry",
  danglingPath: "bin/lib/nosuchmodule.sh missing — re-run bin/init-repo.sh",
  livePathPasses: "bin/lib/envcheck.sh missing — re-run bin/init-repo.sh",
  fakeTool: "foobarnotreal not found — brew install foobarnotreal",
  liveToolPasses: "jq not found — brew install jq",
  unknownVar: "re-run with $NOSUCHVAR set to retry",
  skipVarPasses: "$REPO is not a git repository — git clone first, then re-run bin/init-repo.sh inside the clone.",
  danglingGlossary: "see **nosuchterm** in the GLOSSARY for the rule",
  liveGlossaryPasses: "the **scaffold** is provisioned by one installer run",
  renamedAnchor: "(README, Host prerequisites expanded)",
  liveAnchorPasses: "(README, Host prerequisites)",
};
