#!/usr/bin/env node
/**
 * Seam: .github/scripts/human-only-paths.json (the image is human-authored: bin/lib/slice/tpl/Dockerfile*.tpl,
 * bin/lib/imagebuild.sh). The one checker behind the image-ownership gate's two
 * layers: .githooks/pre-commit invokes `check --staged` for agent commits (the
 * PI_CODING_AGENT marker decides whether the hook judges; the human's terminal commit
 * is exempt by design), and the boundary's landing gate (afk-run/src/afksync.mjs
 * LANDING_GATES id imageownership) invokes `check --base <merge-base> --head afk/staging`
 * over the branch's own diff — the authoritative floor. Both layers judge the
 * same declared set, so a session that may not commit an image edit cannot land one
 * either. Fail-closed throughout: a missing or unparseable data file, a
 * missing base revision, an unparseable diff or a missing tool is a refusal (exit 1),
 * never a skip; exit 2 is usage. A touched path is named, with the ruling and the
 * escapes: widening the set is a deliberate edit to the declared list, never a bypass,
 * and --no-verify is git's own escape for a deliberately manual commit — named, never
 * reimplemented. Pin: test/humanonlypaths.test.mjs.
 */
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = join(HERE, "human-only-paths.json");
const SURFACE = join(HERE, "dependency-surface.json");
const RULING_DEFAULT = "bin/lib/slice/tpl/Dockerfile*.tpl and bin/lib/imagebuild.sh — the image is human-authored";

function failRefusal(lines) {
  process.stderr.write(lines.join("\n") + "\n");
  process.exit(1);
}

function failUndecided(why) {
  failRefusal([
    "humanonly-gate: undecided — the image-ownership gate could not decide, and a did-not-run outcome is a failure at a gate, never a skip.",
    `  why: ${why}`,
    "  The act is refused, not skipped; fix the gate's inputs and retry.",
  ]);
}

function declaredPaths(parsed) {
  const seen = new Set();
  const paths = [];
  for (const entry of parsed.paths) {
    const path = entry?.path;
    const reason = entry?.reason;
    if (typeof path !== "string" || path === "" || typeof reason !== "string" || reason === "") {
      failUndecided(`${DATA} carries an entry without a path or without a reason — the set declares the why per path`);
    }
    if (seen.has(path)) failUndecided(`${DATA} names ${path} twice`);
    seen.add(path);
    paths.push(path);
  }
  return paths;
}

function loadSet() {
  if (!existsSync(DATA)) failUndecided(`${DATA} does not exist — the declared set is the gate's one input`);
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(DATA, "utf8"));
  } catch (e) {
    failUndecided(`${DATA} does not parse (${e.message})`);
  }
  if (!Array.isArray(parsed?.paths) || parsed.paths.length === 0) {
    failUndecided(`${DATA} declares no paths — an empty set would gate nothing and is refused, not skipped`);
  }
  return { paths: declaredPaths(parsed), ruling: typeof parsed.ruling === "string" && parsed.ruling ? parsed.ruling : RULING_DEFAULT };
}

function loadSurface() {
  if (!existsSync(SURFACE)) failUndecided(`${SURFACE} does not exist — the always-on dependency surface is the gate's second input`);
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(SURFACE, "utf8"));
  } catch (e) {
    failUndecided(`${SURFACE} does not parse (${e.message})`);
  }
  if (!Array.isArray(parsed?.paths) || parsed.paths.length === 0 || !Array.isArray(parsed?.manifests) || parsed.manifests.length === 0) {
    failUndecided(`${SURFACE} declares no paths or no manifests — an empty surface would gate nothing and is refused, not skipped`);
  }
  return parsed;
}

function blobAt(spec) {
  const has = spawnSync("git", ["cat-file", "-e", spec], { cwd: process.cwd(), encoding: "utf8" });
  if (has.error) failUndecided(`git could not run (${has.error.message})`);
  if (has.status !== 0) return null;
  const r = spawnSync("git", ["show", spec], { cwd: process.cwd(), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) failUndecided(`git show ${spec} failed: ${(r.stderr || "").trim()}`);
  return r.stdout;
}

function manifestOf(text, spec) {
  if (text === null) return {};
  try {
    return JSON.parse(text);
  } catch (e) {
    failUndecided(`${spec} does not parse (${e.message})`);
  }
}

function touchedKeys(entry, before, after) {
  const was = manifestOf(blobAt(before), before);
  const now = manifestOf(blobAt(after), after);
  return entry.keys.filter((k) => JSON.stringify(was[k] ?? null) !== JSON.stringify(now[k] ?? null));
}

function surfaceTouched(surface, changed, oldRef, newRef) {
  const hits = surface.paths.map((e) => e.path).filter((p) => changed.includes(p));
  const spec = (ref, p) => (ref === null ? `:${p}` : `${ref}:${p}`);
  const found = hits.map((p) => `  path: ${p}`);
  for (const entry of surface.manifests) {
    if (!changed.includes(entry.path)) continue;
    const keys = touchedKeys(entry, spec(oldRef, entry.path), spec(newRef, entry.path));
    if (keys.length > 0) found.push(`  path: ${entry.path} (keys: ${keys.join(", ")})`);
  }
  return found;
}

function refuseSurface(found, surface, staged) {
  failRefusal([
    staged
      ? "depsurface-gate: agentic commit blocked — the staged diff touches the dependency surface (installs are human-run, on the host, before a night)."
      : "depsurface-gate: refused — the diff touches the dependency surface (installs are human-run, on the host, before a night).",
    ...found,
    `  rule: ${surface.ruling}. Honoured whatever AFK_HUMAN_ONLY says.`,
    `  remedy: ${surface.remedy}.`,
    "  list: .github/scripts/dependency-surface.json declares the surface — widening it is a deliberate edit to that list, never a bypass.",
    staged
      ? "  escape: a plain terminal commit is exempt by design; --no-verify is git's own escape for a deliberately manual commit — named here, never reimplemented."
      : "  escape: none for a landing — the boundary is the authoritative floor, and the refusal routes capability → ready-for-human (#570).",
  ]);
}

function diffFailure(r) {
  if (r.error) return `git could not run (${r.error.message})`;
  return `git diff failed: ${(r.stderr || r.stdout || "").trim() || `exit ${r.status}`}`;
}

function changedPaths(base, head) {
  const range = base === null ? "--cached" : `${base}..${head}`;
  const r = spawnSync("git", ["diff", "--no-renames", "--name-only", "-z", range], { cwd: process.cwd(), encoding: "utf8" });
  if (r.error || (r.status !== 0 && !r.stdout)) failUndecided(diffFailure(r));
  return r.stdout.split("\0").filter(Boolean);
}

function usage() {
  process.stderr.write([
    "usage: node humanonlygate.mjs check [--staged | --base <ref> --head <ref>]",
    "  --staged            judge the staged index (the commit-time layer)",
    "  --base R --head R   judge the R..R diff (the boundary's landing layer)",
    "exit 0 — none of the declared human-only paths touched; 1 — touched or undecided; 2 — usage",
  ].join("\n") + "\n");
  process.exit(2);
}

const argv = process.argv.slice(2);
if (argv[0] !== "check") usage();
let staged = false;
let base = null;
let head = null;
for (let i = 1; i < argv.length; i++) {
  if (argv[i] === "--staged") staged = true;
  else if (argv[i] === "--base") base = argv[++i] ?? usage();
  else if (argv[i] === "--head") head = argv[++i] ?? usage();
  else usage();
}
if (staged && (base !== null || head !== null)) usage();
if (!staged && (base === null || head === null)) usage();

const lockOn = process.env.AFK_HUMAN_ONLY === "1";
const { paths, ruling } = loadSet();
const changed = changedPaths(staged ? null : base, head);
const touched = paths.filter((p) => changed.includes(p));
const surface = loadSurface();
const surfaceFound = surfaceTouched(surface, changed, staged ? "HEAD" : base, staged ? null : head);
if (surfaceFound.length > 0) refuseSurface(surfaceFound, surface, staged);

if (touched.length === 0) {
  const what = staged ? "the staged diff" : `${base}..${head}`;
  process.stdout.write(`humanonly-gate: checked ${what} against ${paths.length} declared human-only paths and the dependency surface — none touched.\n`);
  process.exit(0);
}

const listed = touched.map((p) => `  path: ${p}`);
if (!lockOn) {
  const what = staged ? "the staged diff" : `${base}..${head}`;
  process.stdout.write([
    `humanonly-gate: checked ${what} against ${paths.length} declared human-only paths — lock off (AFK_HUMAN_ONLY is not 1): the touched image paths are listed, never refused.`,
    ...listed,
    "  note: a landed edit to these paths triggers an automatic host docker build at the next launch; the night report and the ticket comment record them.",
  ].join("\n") + "\n");
  process.exit(0);
}
if (staged) {
  failRefusal([
    "humanonly-gate: agentic commit blocked — the staged diff touches the human-only image path set (the image is human-authored).",
    ...listed,
    `  rule: no unattended session authors the image definition, its build machinery, its smoke batteries, or their pins — the build is docker build on the host (root, build-time egress), and a session that may edit a definition and the verdict that authorizes it would sign its own work (${ruling}).`,
    "  list: .github/scripts/human-only-paths.json declares the set — widening it is a deliberate edit to that list, never a bypass.",
    "  escape: a plain terminal commit is exempt by design; --no-verify is git's own escape for a deliberately manual commit — named here, never reimplemented.",
  ]);
} else {
  failRefusal([
    "humanonly-gate: refused — the diff touches the human-only image path set (the image is human-authored).",
    ...listed,
    `  rule: no unattended session authors the image definition, its build machinery, its smoke batteries, or their pins (${ruling}).`,
    "  escape: none for a landing — the boundary is the authoritative floor, and the refusal routes capability → ready-for-human (#570): the repair is the human's edit to the paths above, never a session's, because the session is the party the ruling refuses.",
    "  list: .github/scripts/human-only-paths.json declares the set — widening it is a deliberate edit to that list, never a bypass.",
  ]);
}
