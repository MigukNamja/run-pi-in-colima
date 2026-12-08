import { existsSync } from "node:fs";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const README_HEADING = "Host prerequisites";

export const SKIP_VARS = new Set([
  "IMAGE", "IMG", "PK_MODEL_ERR", "PK_REFUSAL_TEXT", "PK_REQUIRED_LIST", "PREV_MODEL_REF",
  "PREV_PROVIDER", "P_TR", "PROXY_STORE_DIR", "REPO", "SCRIPT_DIR", "SETUP_DOC", "THINKING",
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

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const stripTrailingDots = (s) => s.replace(/\.+$/, "");
const normPhrase = (s) => s.toLowerCase().replace(/\s+/g, " ").trim();


function caseArmFlags(arm) {
  const patEnd = arm.indexOf(")");
  if (patEnd < 0) return null;
  const flags = [];
  for (const raw of arm.slice(0, patEnd).split("|")) {
    const flag = raw.trim();
    if (/^--?[A-Za-z][\w-]*$/.test(flag)) flags.push(flag);
  }
  return { flags, removed: /was removed/.test(arm) };
}

function mergeCaseFlagSets(armsSrc) {
  const accepted = new Set();
  const removed = new Set();
  for (const arm of armsSrc.split(";;")) {
    const parsed = caseArmFlags(arm);
    if (!parsed) continue;
    const into = parsed.removed ? removed : accepted;
    for (const flag of parsed.flags) into.add(flag);
  }
  return { accepted, removed };
}

export function parseFlagSets(src) {
  const loopAt = src.indexOf("while [[ $# -gt 0 ]]; do");
  if (loopAt < 0) throw new Error("doctrace: arg-parse loop not found in init-repo.sh");
  const caseAt = src.indexOf('case "$1" in', loopAt);
  if (caseAt < 0) throw new Error("doctrace: arg-parse case block not found");
  const bodyStart = caseAt + 'case "$1" in'.length;
  const endRel = src.slice(bodyStart).match(/^[ \t]*esac\b/m);
  const endAt = endRel ? bodyStart + endRel.index : -1;
  if (endAt < 0) throw new Error("doctrace: arg-parse case block not terminated");
  return mergeCaseFlagSets(src.slice(bodyStart, endAt));
}

export function parseModuleCliFlags(src, label) {
  const anchor = 'case "${1:-}" in';
  const caseAt = src.indexOf(anchor);
  if (caseAt < 0) throw new Error(`doctrace: module CLI case dispatch not found in ${label}`);
  const bodyStart = caseAt + anchor.length;
  const endAt = src.indexOf("\n  esac", bodyStart);
  if (endAt < 0) throw new Error(`doctrace: module CLI case block not terminated in ${label}`);
  return mergeCaseFlagSets(src.slice(bodyStart, endAt));
}

function assignmentsIn(src) {
  const out = [];
  for (const line of src.split("\n")) {
    for (const m of line.matchAll(/(?:^|[;\s])([A-Z][A-Z0-9_]*)=("[^"]*"|'[^']*'|[^;\s]+)/g)) {
      if (m[1] === "HOME") continue;
      out.push({ name: m[1], rhs: m[2].replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1") });
    }
  }
  return out;
}

export function buildVarMap(sources) {
  const map = new Map();
  const put = (file, name, rhs) => {
    if (!map.has(name)) map.set(name, []);
    map.get(name).push({ file, rhs });
  };
  for (const { file, src } of sources) {
    for (const a of assignmentsIn(src)) put(file, a.name, a.rhs);
  }
  return map;
}

function resolveRhs(rhs, map, stack) {
  let out = rhs;
  for (const m of [...out.matchAll(/\$([A-Z][A-Z0-9_]*)/g)]) {
    const name = m[1];
    if (stack.has(name)) return null;
    const entries = map.get(name);
    if (!entries) continue;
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
  const parsed = parseFlagSets(rd("bin/lib/launcherlib.sh"));
  const { accepted, removed } = ctx.flagSets;
  for (const f of parsed.accepted) accepted.add(f);
  for (const f of parsed.removed) removed.add(f);
  return ctx;
}

export function glossaryHas(term, glossaryText) {
  return new RegExp(`(?:^|\\n)\\*\\*${escapeRe(term)}\\*\\*\\s*—`, "m").test(glossaryText);
}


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

function traceVars(text, ctx, targets, skips) {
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

function tracePaths(text, ctx, targets, skips) {
  for (const m of text.matchAll(HOST_PATH)) {
    targets.push({ kind: "host-path", token: m[1], ok: ctx.prereqText.includes(m[1].slice(1)), how: "host path must be documented in README " + README_HEADING });
  }
  for (const m of text.matchAll(NAMESPACE)) skips.push({ kind: "namespace", token: m[1] });
  for (const m of text.matchAll(REPO_PATH)) {
    const p = stripTrailingDots(m[1]);
    targets.push({ kind: "repo-path", token: p, ok: existsSync(join(ctx.repoRoot, p)), how: "repo-relative path must exist" });
  }
  for (const m of text.matchAll(ABS_PATH)) skips.push({ kind: "path-absolute", token: stripTrailingDots(m[1]) });
}

function classifyLongFlag(flag, ctx) {
  const bare = flag.slice(2);
  const { accepted, removed } = ctx.flagSets;
  if (accepted.has(flag) || removed.has(flag)) return { kind: "flag", token: flag, ok: true, how: removed.has(flag) ? "removed-of-record" : "installer-accepted" };
  if (EXTERNAL_LONG_FLAGS.has(bare)) return { skip: { kind: "flag-external", token: flag } };
  return { kind: "flag", token: flag, ok: false, how: "long flag is neither installer-accepted, removed-of-record, nor known external surface" };
}

function traceFlags(text, ctx, targets, skips) {
  for (const m of text.matchAll(FLAG)) {
    const r = m[1].startsWith("--") ? classifyLongFlag(m[1], ctx) : { skip: { kind: "flag-external", token: m[1] } };
    if (r.skip) skips.push(r.skip);
    else targets.push(r);
  }
}

function traceDocs(text, ctx, targets) {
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
  const targets = [];
  const skips = [];

  for (const m of text.matchAll(URL)) skips.push({ kind: "url", token: m[0] });
  for (const m of text.matchAll(ISSUE_REF)) skips.push({ kind: "issue-ref", token: m[0] });

  traceVars(text, ctx, targets, skips);
  tracePaths(text, ctx, targets, skips);
  traceFlags(text, ctx, targets, skips);
  traceDocs(text, ctx, targets);

  return { ok: targets.every((t) => t.ok), targets, skips };
}

export function traceAll(sites, ctx) {
  const failures = [];
  const tallies = new Map();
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
