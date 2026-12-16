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
 * either. A merge in progress (MERGE_HEAD) excludes a declared path whose staged blob
 * matches a merge parent's: content carried verbatim is not a session change, while
 * content the merge resolves to something new is still judged. Fail-closed throughout: a missing or unparseable data file, a
 * missing base revision, an unparseable diff or a missing tool is a refusal (exit 1),
 * never a skip; exit 2 is usage. A touched path is named, with the ruling and the
 * escapes: widening the set is a deliberate edit to the declared list, never a bypass,
 * and --no-verify is git's own escape for a deliberately manual commit — named, never
 * reimplemented. Pin: test/humanonlypaths.test.mjs.
 */
import { strict as assert } from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = join(HERE, "human-only-paths.json");
const SURFACE = join(HERE, "dependency-surface.json");
const RULING_DEFAULT = "bin/lib/slice/tpl/Dockerfile*.tpl and bin/lib/imagebuild.sh — the image is human-authored";

function failRefusal(lines) {
  assert(Array.isArray(lines) && lines.length > 0, `a refusal with no lines exits 1 naming nothing, and a refusal that names nothing cannot be repaired`);
  assert(lines.every((line) => typeof line === "string" && line.length > 0), "every refusal line is non-empty text; an undefined line prints where the remedy belongs");
  process.stderr.write(lines.join("\n") + "\n");
  process.exit(1);
}

function failUndecided(why) {
  assert(typeof why === "string" && why.length > 0, `failUndecided was called with ${JSON.stringify(why)}; an undecided refusal exists to say why, and an empty reason turns a gate failure into a mystery`);
  const lines = [
    "humanonly-gate: undecided — the image-ownership gate could not decide, and a did-not-run outcome is a failure at a gate, never a skip.",
    `  why: ${why}`,
    "  The act is refused, not skipped; fix the gate's inputs and retry.",
  ];
  assert(lines.includes(`  why: ${why}`), `the undecided refusal carries the reason ${JSON.stringify(why)} it was handed; a refusal that drops it leaves the reader to guess which input broke`);
  failRefusal(lines);
}

function declaredPaths(parsed) {
  assert(Array.isArray(parsed?.paths), `the declared set was read as ${typeof parsed?.paths} for paths; the gate iterates them`);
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
  assert(paths.every((p) => p === p.trim()), `the set names ${JSON.stringify(paths.find((p) => p !== p.trim()))} with surrounding whitespace; the gate matches a changed path against the declared ones by exact string, so a padded entry never matches and an image edit passes silently`);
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
  const set = { paths: declaredPaths(parsed), ruling: typeof parsed.ruling === "string" && parsed.ruling ? parsed.ruling : RULING_DEFAULT };
  assert(set.paths.length > 0, `the set resolved to no paths at all; an empty set matches nothing and every image edit passes as untouched`);
  assert(set.ruling.length > 0, `the set resolved to an empty ruling, which the refusal prints as the reason it refuses`);
  return set;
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
  assert(typeof parsed.ruling === "string" && parsed.ruling.length > 0, `${SURFACE} carries no ruling, and the refusal prints it as the rule being enforced`);
  assert(typeof parsed.remedy === "string" && parsed.remedy.length > 0, `${SURFACE} carries no remedy, and the refusal prints it as the way out — an empty one sends the reader nowhere`);
  return parsed;
}

function blobAt(spec) {
  assert(typeof spec === "string" && spec.length > 0, `blobAt was asked for the spec ${JSON.stringify(spec)}; a git spec names a revision and a path`);
  const has = spawnSync("git", ["cat-file", "-e", spec], { cwd: process.cwd(), encoding: "utf8" });
  if (has.error) failUndecided(`git could not run (${has.error.message})`);
  if (has.status !== 0) return null;
  const r = spawnSync("git", ["show", spec], { cwd: process.cwd(), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) failUndecided(`git show ${spec} failed: ${(r.stderr || "").trim()}`);
  assert(typeof r.stdout === "string", `git show ${spec} succeeded without returning text; the manifest would parse as null and the keys below it could not be compared`);
  return r.stdout;
}

function manifestOf(text, spec) {
  assert(typeof spec === "string" && spec.length > 0, `manifestOf was handed the spec ${JSON.stringify(spec)}; it names the blob the text came from`);
  if (text === null) return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    failUndecided(`${spec} does not parse (${e.message})`);
  }
  const kind = parsed === null ? "null" : Array.isArray(parsed) ? "an array" : typeof parsed;
  assert(kind === "object", `${spec} parses to ${kind}; the manifests are objects keyed by name, and touchedKeys indexes into whatever comes back`);
  return parsed;
}

function touchedKeys(entry, before, after) {
  assert(Array.isArray(entry?.keys), `the manifest entry for ${before} declares ${JSON.stringify(entry?.keys)} as its keys; they are read as an array of names to compare`);
  const was = manifestOf(blobAt(before), before);
  const now = manifestOf(blobAt(after), after);
  const keys = entry.keys.filter((k) => JSON.stringify(was[k] ?? null) !== JSON.stringify(now[k] ?? null));
  assert(keys.every((k) => typeof k === "string" && k.length > 0 && entry.keys.includes(k)), `the ${keys.length} keys reported changed between ${before} and ${after} are non-empty names drawn from the entry's own list`);
  return keys;
}

function isRef(ref) {
  assert(ref === null || typeof ref === "string", `a blob ref arrived as ${JSON.stringify(ref)} (${typeof ref}); git cat-file reads a revision name, or null for the index`);
  if (ref !== null) {
    assert(ref.length > 0, `an empty ref would build a spec of nothing but colons, which git cat-file reads as a path with no revision in front of it`);
  }
  return ref === null || ref.length > 0;
}

function blobSpec(ref, p) {
  assert(typeof p === "string" && p.length > 0 && isRef(ref), `the blob spec was built from ref ${JSON.stringify(ref)} and path ${JSON.stringify(p)}; git needs a revision, or null for the index, and a path`);
  const built = ref === null ? `:${p}` : `${ref}:${p}`;
  assert(built.endsWith(`:${p}`) && built.includes(":"), `the spec built from ref ${JSON.stringify(ref)} and path ${JSON.stringify(p)} came out as ${JSON.stringify(built)}, which names the path after a colon — the form git cat-file and git show read`);
  return built;
}

function surfaceTouched(surface, changed, oldRef, newRef) {
  assert(Array.isArray(changed), `surfaceTouched was handed ${typeof changed} for the changed paths; they are matched one by one`);
  assert(isRef(oldRef) && isRef(newRef), `surfaceTouched was given the refs ${JSON.stringify([oldRef, newRef])}; a ref is null when the blob comes from the index, otherwise a revision — an empty one builds a spec git rejects`);
  const hits = surface.paths.map((e) => e.path).filter((p) => changed.includes(p));
  const found = hits.map((p) => `  path: ${p}`);
  for (const entry of surface.manifests) {
    if (!changed.includes(entry.path)) continue;
    const keys = touchedKeys(entry, blobSpec(oldRef, entry.path), blobSpec(newRef, entry.path));
    if (keys.length > 0) found.push(`  path: ${entry.path} (keys: ${keys.join(", ")})`);
  }
  return found;
}

function carriedByMerge(changed, declared) {
  assert(Array.isArray(changed), `carriedByMerge was handed ${typeof changed} for the changed paths; it reads them one by one`);
  const r = spawnSync("git", ["rev-parse", "-q", "--git-path", "MERGE_HEAD"], { cwd: process.cwd(), encoding: "utf8" });
  if (r.error) failUndecided(`git could not run (${r.error.message})`);
  if (r.status !== 0) failUndecided(`git could not name MERGE_HEAD: ${(r.stderr || `exit ${r.status}`).trim()}`);
  const file = (r.stdout || "").trim();
  if (!existsSync(file)) return new Set();
  const heads = readFileSync(file, "utf8").split("\n").map((s) => s.trim()).filter((s) => s.length > 0);
  assert(heads.length > 0, `MERGE_HEAD exists at ${file} but names no revision; a merge in progress names the commits being merged`);
  const parents = ["HEAD", ...heads];
  const carried = new Set();
  for (const p of changed.filter((q) => declared.has(q))) {
    const blob = blobAt(`:${p}`);
    if (blob === null) continue;
    if (parents.some((h) => blob === blobAt(`${h}:${p}`))) carried.add(p);
  }
  assert([...carried].every((p) => declared.has(p)), `carriedByMerge carried ${JSON.stringify([...carried])}; only declared paths are the gate's to carry`);
  return carried;
}

function refuseSurface(found, surface, staged) {
  assert(Array.isArray(found) && found.length > 0, `refuseSurface was called with ${Array.isArray(found) ? found.length : typeof found} hits; a refusal that names no touched path cannot be acted on`);
  assert(typeof surface?.ruling === "string" && surface.ruling.length > 0 && typeof surface?.remedy === "string" && surface.remedy.length > 0, `the surface supplies ruling=${JSON.stringify(surface?.ruling)} and remedy=${JSON.stringify(surface?.remedy)}, and this refusal prints both`);
  assert(typeof staged === "boolean", `refuseSurface was told staged=${JSON.stringify(staged)}; the two wordings differ and this flag picks between them`);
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
  assert(r !== null && typeof r === "object", `diffFailure was handed ${JSON.stringify(r)}; it reads the result of a spawn, and a failure path that throws hides the failure it was reporting`);
  const message = r.error ? `git could not run (${r.error.message})` : `git diff failed: ${(r.stderr || r.stdout || "").trim() || `exit ${r.status}`}`;
  assert(message.length > 0, `a failed diff must still say what failed; the message built for status ${JSON.stringify(r.status)} came out as ${JSON.stringify(message)}`);
  return message;
}

function changedPaths(base, head) {
  assert([base, head].every((r) => r === null || (typeof r === "string" && r.length > 0)), `changedPaths was given the refs ${JSON.stringify([base, head])}; a ref is null for the index, otherwise a revision`);
  const range = base === null ? "--cached" : `${base}..${head}`;
  const r = spawnSync("git", ["diff", "--no-renames", "--name-only", "-z", range], { cwd: process.cwd(), encoding: "utf8" });
  if (r.error || (r.status !== 0 && !r.stdout)) failUndecided(diffFailure(r));
  const paths = r.stdout.split("\0").filter(Boolean);
  assert(paths.every((p) => p === p.trim()), `git named ${JSON.stringify(paths.find((p) => p !== p.trim()))} with surrounding whitespace; the gate matches paths by exact string, so a padded path would never meet its declared entry`);
  return paths;
}

function usage() {
  const lines = [
    "usage: node humanonlygate.mjs check [--staged | --base <ref> --head <ref>]",
    "  --staged            judge the staged index (the commit-time layer)",
    "  --base R --head R   judge the R..R diff (the boundary's landing layer)",
    "exit 0 — none of the declared human-only paths touched; 1 — touched or undecided; 2 — usage",
  ];
  assert(lines.length > 0 && lines.every((line) => typeof line === "string" && line.length > 0), `usage writes its ${lines.length} lines to stderr; the offending line is ${JSON.stringify(lines.find((line) => typeof line !== "string" || line.length === 0))}`);
  assert(lines.some((line) => line.startsWith("exit 0")), `the usage text states the exit codes, starting with ${JSON.stringify(lines.find((line) => line.startsWith("exit 0")))}; the exit code is the caller's whole contract`);
  process.stderr.write(lines.join("\n") + "\n");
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
const surface = loadSurface();
const changed = changedPaths(staged ? null : base, head);
const carried = staged ? carriedByMerge(changed, new Set([...paths, ...surface.paths.map((e) => e.path), ...surface.manifests.map((e) => e.path)])) : new Set();
const judged = changed.filter((p) => !carried.has(p));
const touched = paths.filter((p) => judged.includes(p));
const surfaceFound = surfaceTouched(surface, judged, staged ? "HEAD" : base, staged ? null : head);
if (carried.size > 0) process.stdout.write(`humanonly-gate: ${carried.size} declared path(s) carried verbatim from a merge parent, excluded from judgement: ${[...carried].join(", ")}\n`);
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
