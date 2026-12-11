#!/usr/bin/env node
/**
 * Seam: the binary-class apply step (#1446) — the host half of one apply
 * command per dependency class. A release|binary row in
 * vito/cezar/lib/tools.list moves by fetch-and-verify: the asset `digest`
 * fields come from the API (never transcribed), each arch's asset is
 * downloaded and hashed, a mismatch or a missing digest refuses with nothing
 * changed, and only then does the row move, the image rebuild through
 * vito/scripts/build-image.sh, and the version verify inside the container.
 * The index follows the row: deps.list keys the digests by name, so a row that
 * moves without its index row is a refusal naming the row and the digests, not
 * a bump that guards/depsmanifest.test.mjs would later refuse at the push.
 * Interface: node .github/scripts/apply-binary-dep.mjs <name> <version>
 * [--dry-run] [--gh B] [--curl B] [--docker B] [--build SCRIPT] [--root DIR];
 * 0 applied (or dry-run prints the row), 1 refusal (row and index restored if
 * the rewrite already happened), 2 usage
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..", "..");
const MANIFEST = "vito/cezar/lib/tools.list";
const DEPS = "deps.list";
const REBUILD = "vito/scripts/build-image.sh";
const BUILD_LOG = "tmp/build-vito-image.log";
const CLASSES = ["release", "binary"];
const FIELDS = 10;
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const DIGEST_RE = /^sha256:([0-9a-f]{64})$/;
const DIGEST_HEX = /^[0-9a-f]{64}$/;
const ASSETS_RE = /(^|\s)assets=(\S+)/;
const VALUE_FLAGS = ["--gh", "--curl", "--docker", "--build", "--root"];
const FLAG_KEYS = new Map(VALUE_FLAGS.map((f) => [f, f.slice(2)]));
const ARCHES = [{ key: "x64", platform: "x86_64" }, { key: "arm64", platform: "aarch64" }];
const say = (line) => console.log(`apply-binary: ${line}`);
const refuse = (line) => { console.error(`apply-binary: ${line}`); return 1; };
const bad = () => { console.error(usage); return null; };

const usage = [
  "usage: node .github/scripts/apply-binary-dep.mjs <name> <version> [--dry-run]",
  "preconditions, up front:",
  "  - on the host, not in the sandbox: release assets are refused there — only api.github.com answers",
  "  - gh authenticated against api.github.com and the asset download reachable — even a dry run verifies the digests; it rewrites nothing and needs no docker",
  "  - the version is an exact MAJOR.MINOR.PATCH (no ranges, no 'latest') — the image validator pins the same shape",
  "  - the row's kind is release or binary — custom, external and apt rows and the image-baked headers and venvs (tree-sitter, playwright) are not this command; their apply is a rebuild",
].join("\n");

export function parseArgs(argv) {
  const opts = { dryRun: false, gh: "gh", curl: "curl", docker: "docker", build: REBUILD, root: REPO };
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") { console.log(usage); return { usage: true }; }
    if (a === "--dry-run") { opts.dryRun = true; continue; }
    if (FLAG_KEYS.has(a)) { opts[FLAG_KEYS.get(a)] = argv[++i] ?? ""; continue; }
    if (a.startsWith("--") || pos.length > 1) return bad();
    pos.push(a);
  }
  if (!validPos(pos)) return bad();
  return { name: pos[0], version: pos[1], ...opts };
}

const validPos = (pos) => pos.length === 2 && Boolean(pos[0]) && Boolean(pos[1]);

function readRow(root, name) {
  const path = join(root, MANIFEST);
  let text;
  try { text = readFileSync(path, "utf8"); } catch { return { err: `${MANIFEST} not readable under --root` }; }
  const lines = text.split("\n");
  const index = lines.findIndex((l) => l.split("|")[0] === name);
  if (index < 0) return { err: `no row named ${name} in ${MANIFEST}` };
  const fields = lines[index].split("|");
  if (fields.length !== FIELDS) return { err: `the ${name} row is malformed (${fields.length} fields, the image parser wants exactly ${FIELDS})` };
  if (!CLASSES.includes(fields[1])) return { err: `the ${name} row is kind ${fields[1]}, not ${CLASSES.join(" or ")} — its apply is a rebuild of the image, not this command` };
  return { path, text, lines, index, fields };
}

function releaseJson(opts, repo, tag) {
  const r = spawnSync(opts.gh, ["api", `repos/${repo}/releases/tags/${tag}`], { encoding: "utf8", timeout: 60000 });
  if (r.status !== 0) return { err: `the release ${repo} ${tag} could not be read from the API — ${String(r.stderr).trim() || `exit ${r.status}`}` };
  try {
    const parsed = JSON.parse(r.stdout);
    return Array.isArray(parsed?.assets) ? { assets: parsed.assets } : { err: `the release payload for ${tag} carries no asset list` };
  } catch { return { err: `the release payload for ${tag} was not JSON` }; }
}

const assetNameOf = (asset, version, platform) => asset.split("{v}").join(version).split("{arch}").join(platform);

function download(opts, dir, repo, tag, name) {
  const url = `https://github.com/${repo}/releases/download/${tag}/${name}`;
  const dest = join(dir, name);
  const got = spawnSync(opts.curl, ["-fsSL", "-o", dest, url], { timeout: 300000 });
  if (got.status !== 0) return { err: `the download of ${url} failed (exit ${got.status})` };
  return { name, computed: createHash("sha256").update(readFileSync(dest)).digest("hex") };
}

function oneArch(opts, dir, release, repo, tag, asset, version, arch) {
  const name = assetNameOf(asset, version, arch.platform);
  const listed = release.assets.find((a) => a?.name === name);
  if (!listed) return { err: `the release carries no asset ${name} — refusing` };
  const m = DIGEST_RE.exec(String(listed.digest ?? ""));
  if (!m) return { err: `the asset ${listed.name} carries no usable digest field (${JSON.stringify(listed.digest ?? null)}) — refusing to write a digest nobody computed` };
  const got = download(opts, dir, repo, tag, name);
  if (got.err) return got;
  if (got.computed !== m[1]) return { err: `sha256 mismatch for ${name}: downloaded ${got.computed}, the API says ${m[1]} — nothing changed` };
  say(`verified ${name} — sha256 ${m[1]} (downloaded bytes = the API digest)`);
  return { digest: m[1] };
}

function verifyArches(opts, repo, tag, asset, version) {
  const release = releaseJson(opts, repo, tag);
  if (release.err) return release;
  const dir = mkdtempSync(join(tmpdir(), "apply-binary-"));
  try {
    const digests = {};
    for (const arch of ARCHES) { const one = oneArch(opts, dir, release, repo, tag, asset, version, arch); if (one.err) return one; digests[arch.key] = one.digest; }
    return { digests };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function dockerUp(opts) {
  const probe = spawnSync(opts.docker, ["info", "--format", "server {{.ServerVersion}}"], { encoding: "utf8", timeout: 30000 });
  return probe.status === 0 ? {} : { err: "the docker daemon is unreachable — start it before a real apply (--dry-run needs no daemon)" };
}

const keyedMismatch = (fields, digests) => fields[7] !== digests.x64 || fields[8] !== digests.arm64;

const nextLineOf = (fields, version, tag, digests) => [
  ...fields.slice(0, 2), version, tag, fields[4], fields[5], fields[6], digests.x64, digests.arm64, fields[9],
].join("|");

const keyedOf = (digests) => new Map([[ARCHES[0].platform, digests.x64], [ARCHES[1].platform, digests.arm64]]);
const restore = (backups) => backups.filter(Boolean).forEach((b) => writeFileSync(b.path, b.text));

function readDepsRow(root, name) {
  const path = join(root, DEPS);
  let text;
  try { text = readFileSync(path, "utf8"); } catch { return { err: `${DEPS} is not readable under --root` }; }
  const lines = text.split("\n");
  const hits = lines.map((line, i) => ({ i, line })).filter(({ line }) => line.trim().split(" ")[0] === name);
  if (!hits.length) return { err: `no ${DEPS} row named ${name} keys ${MANIFEST}, and ${MANIFEST} carries digests only that row may restate` };
  if (hits.length > 1) return { err: `${hits.length} ${DEPS} rows are named ${name} — which one keys ${MANIFEST} is not decidable` };
  return { path, text, lines, ...hits[0] };
}

function depsLineOf(row, keyed, name) {
  const match = ASSETS_RE.exec(row.line);
  if (!match) return { err: `the ${DEPS} row ${name} carries no assets= to key the new digests` };
  const assets = match[2];
  const entries = assets.split(",");
  const carried = [...keyed.values()].filter((value) => DIGEST_HEX.test(value)).length;
  const keys = entries.map((pair) => pair.split(":")[0]);
  if (keys.length !== carried) return { err: `the ${DEPS} row ${name} keys ${keys.length} asset(s), but the ${MANIFEST} row carries ${carried} digest(s) — the two sets must be the same` };
  const pairs = entries.map((pair) => {
    const asset = pair.split(":")[0];
    const value = keyed.get(asset);
    if (!value) return { err: `the ${DEPS} row ${name} keys asset ${asset}, which the ${MANIFEST} row carries no digest for` };
    if (!DIGEST_HEX.test(value)) return { err: `the ${MANIFEST} row ${name} carries ${value} for ${asset}, which is not a sha256 — ${DEPS} may not restate it` };
    return `${asset}:${value}`;
  });
  for (const pair of pairs) if (pair.err) return pair;
  return { line: row.line.replace(assets, pairs.join(",")) };
}

function depsPlan(root, name, digests) {
  const row = readDepsRow(root, name);
  if (row.err) return row;
  const next = depsLineOf(row, keyedOf(digests), name);
  return next.err ? next : { row, line: next.line };
}

function rewriteDeps(row, nextLine, name) {
  if (nextLine === row.line) { say(`the ${name} row in ${DEPS} already keys those digests`); return {}; }
  row.lines[row.i] = nextLine;
  writeFileSync(row.path, row.lines.join("\n"));
  say(`rewrote the ${name} row in ${DEPS} to key them`);
  return { path: row.path, text: row.text };
}

function rewrite(row, nextLine, name, version) {
  if (nextLine === row.lines[row.index]) { say(`the ${name} row already reads exactly that — no rewrite needed, the rebuild is the work`); return; }
  row.lines[row.index] = nextLine;
  writeFileSync(row.path, row.lines.join("\n"));
  say(`rewrote the ${name} row to ${version}`);
}

function probeImage(opts, job) {
  const { row, deps, version, image } = job;
  const check = row.fields[9] && row.fields[9] !== "-" ? row.fields[9] : "--version";
  const probeCmd = `${row.fields[0]} ${check}`;
  const inside = spawnSync(opts.docker, ["run", "--rm", "--entrypoint", "/bin/bash", image, "-c", probeCmd], { encoding: "utf8", timeout: 120000 });
  const out = `${inside.stdout ?? ""}${inside.stderr ?? ""}`;
  if (inside.status !== 0 || !out.split(/\s+/).includes(version)) {
    restore([row, deps]);
    return refuse(`the container did not verify: wanted ${version} as a whole field from \`${probeCmd}\` in ${image}, got ${out.trim() || `exit ${inside.status}`} — the ${row.fields[0]} row and its ${DEPS} row were restored`);
  }
  say(`applied: ${row.fields[0]} ${version} verified inside ${image} (${probeCmd} -> ${out.trim()})`);
  return 0;
}

function rebuildAndProbe(opts, row, version, deps) {
  const build = opts.build.startsWith("/") ? opts.build : join(opts.root, opts.build);
  const built = spawnSync("bash", [build], { cwd: opts.root, stdio: "inherit" });
  let log = "";
  try { log = readFileSync(join(opts.root, BUILD_LOG), "utf8"); } catch { log = ""; }
  const pass = /RESULT: PASS (\S+)/.exec(log.split("\n").reverse().join("\n"));
  if (built.status !== 0 || !pass) {
    restore([row, deps]);
    return refuse(`the image rebuild failed — the ${row.fields[0]} row and its ${DEPS} row were restored; see ${BUILD_LOG}`);
  }
  return probeImage(opts, { row, deps, version, image: pass[1] });
}

function preflight(opts) {
  if (!VERSION_RE.test(opts.version)) return { err: `the version ${JSON.stringify(opts.version)} is not an exact MAJOR.MINOR.PATCH — the image validator pins that shape` };
  const row = readRow(opts.root, opts.name);
  if (row.err) return { err: row.err };
  if (!opts.dryRun) {
    const up = dockerUp(opts);
    if (up.err) return up;
  }
  return { row };
}

export function plan(opts) {
  const pre = preflight(opts);
  if (pre.err) return refuse(pre.err);
  const { fields } = pre.row;
  const name = fields[0];
  const atTarget = opts.version === fields[2];
  if (atTarget) say(`the ${name} row already carries ${opts.version} — verifying its keyed digests, then rebuilding`);
  const tag = (fields[3] ?? "").startsWith("v") ? `v${opts.version}` : opts.version;
  const verified = verifyArches(opts, fields[4], tag, fields[5], opts.version);
  if (verified.err) return refuse(verified.err);
  if (atTarget && keyedMismatch(fields, verified.digests)) return refuse(`the row's keyed digests do not match the verified pair (row ${fields[7]}/${fields[8]}) — nothing changed`);
  const nextLine = nextLineOf(fields, opts.version, tag, verified.digests);
  const deps = depsPlan(opts.root, name, verified.digests);
  if (deps.err) return refuse(`${deps.err} — nothing changed`);
  if (opts.dryRun) {
    say(`dry run — the rows it would rewrite:\n  old: ${pre.row.lines[pre.row.index]}\n  new: ${nextLine}\n  old: ${deps.row.line}\n  new: ${deps.line}\nnothing was rewritten and the image was not rebuilt`);
    return 0;
  }
  rewrite(pre.row, nextLine, name, opts.version);
  return rebuildAndProbe(opts, pre.row, opts.version, rewriteDeps(deps.row, deps.line, name));
}

const opts = parseArgs(process.argv.slice(2));
if (opts === null) process.exit(2);
if (!opts.usage) { console.log("preconditions: the host (release assets are refused in the sandbox), gh authenticated, docker for a real apply, and a release|binary row"); process.exit(plan(opts)); }
