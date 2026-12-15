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
import assert from "node:assert/strict";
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
const HELP = new Set(["--help", "-h"]);
const FLAG_KEYS = new Map(VALUE_FLAGS.map((f) => [f, f.slice(2)]));
const ARCHES = [{ key: "x64", platform: "x86_64" }, { key: "arm64", platform: "aarch64" }];

function emit(stream, line) {
  assert(stream === "out" || stream === "err", `emit puts ${JSON.stringify(line)} on the ${stream} stream, and a name that is neither would send a refusal to stdout, where the launcher reads a refused apply as an applied one`);
  assert(typeof line === "string", `emit prints ${JSON.stringify(line)} behind the apply-binary prefix, and a line that is not text would reach the operator as "undefined" instead of the reason the apply was refused`);
  const write = stream === "out" ? console.log : console.error;
  write(`apply-binary: ${line}`);
}

const usage = [
  "usage: node .github/scripts/apply-binary-dep.mjs <name> <version> [--dry-run]",
  "preconditions, up front:",
  "  - on the host, not in the sandbox: release assets are refused there — only api.github.com answers",
  "  - gh authenticated against api.github.com and the asset download reachable — even a dry run verifies the digests; it rewrites nothing and needs no docker",
  "  - the version is an exact MAJOR.MINOR.PATCH (no ranges, no 'latest') — the image validator pins the same shape",
  "  - the row's kind is release or binary — custom, external and apt rows and the image-baked headers and venvs (tree-sitter, playwright) are not this command; their apply is a rebuild",
].join("\n");

export function parseBinaryDepArgs(argv) {
  assert(Array.isArray(argv), `parseBinaryDepArgs reads ${typeof argv} for its arguments, and its only caller hands it process.argv.slice(2), which is always an array`);
  const opts = { dryRun: false, gh: "gh", curl: "curl", docker: "docker", build: REBUILD, root: REPO };
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    assert(i < argv.length, `parseBinaryDepArgs read argv index ${i} of ${argv.length}, past the end of the array it was handed`);
    const a = argv[i];
    if (HELP.has(a)) { console.log(usage); return { usage: true }; }
    if (a === "--dry-run") { opts.dryRun = true; continue; }
    if (FLAG_KEYS.has(a)) { opts[FLAG_KEYS.get(a)] = argv[++i] ?? ""; continue; }
    if (a.startsWith("--")) { console.error(usage); return null; }
    pos.push(a);
  }
  if (pos.length !== 2 || !pos[0] || !pos[1]) { console.error(usage); return null; }
  return { name: pos[0], version: pos[1], ...opts };
}

function readRow(root, name) {
  assert(typeof root === "string" && root !== "", `readRow looks for ${MANIFEST} under ${JSON.stringify(root)}, and an empty root would read it from this process's directory instead of the --root it was handed`);
  assert(typeof name === "string" && name !== "", `readRow searched ${MANIFEST} for the row named ${JSON.stringify(name)}; an empty name matches nothing and reports a row that is there as missing`);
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

function releaseJson(opts, ref) {
  const { repo, tag } = ref;
  assert(typeof repo === "string" && repo.includes("/"), `releaseJson asks api.github.com for repos/${repo}/releases/tags/${tag}, and a repo without its owner answers 404 — read here as a release that could not be read`);
  assert(typeof tag === "string" && tag !== "", `releaseJson put the tag ${JSON.stringify(tag)} straight into that API path; an empty tag asks for .../releases/tags/ and gets a payload that is not a release`);
  const r = spawnSync(opts.gh, ["api", `repos/${repo}/releases/tags/${tag}`], { encoding: "utf8", timeout: 60000 });
  if (r.status !== 0) return { err: `the release ${repo} ${tag} could not be read from the API — ${String(r.stderr).trim() || `exit ${r.status}`}` };
  try {
    const parsed = JSON.parse(r.stdout);
    return Array.isArray(parsed?.assets) ? { assets: parsed.assets } : { err: `the release payload for ${tag} carries no asset list` };
  } catch { return { err: `the release payload for ${tag} was not JSON` }; }
}

function download(run, ref, name) {
  const { dir } = run;
  assert(typeof dir === "string" && dir !== "", `download writes the asset into ${JSON.stringify(dir)}, the mkdtempSync directory verifyArches made; an empty directory would leave curl writing the file beside the tree`);
  assert(typeof name === "string" && name !== "", `download curls .../tags/${ref.tag}/${name} into that directory under its own name; an empty name would have curl write the directory itself`);
  const url = `https://github.com/${ref.repo}/releases/download/${ref.tag}/${name}`;
  const dest = join(dir, name);
  const got = spawnSync(opts.curl, ["-fsSL", "-o", dest, url], { timeout: 300000 });
  if (got.status !== 0) return { err: `the download of ${url} failed (exit ${got.status})` };
  return { name, computed: createHash("sha256").update(readFileSync(dest)).digest("hex") };
}

function oneArch(run, ref, payload, arch) {
  const { opts, dir } = run;
  assert(Array.isArray(payload?.assets), `oneArch looks for one arch's asset among the release payload's assets, and a payload without that list makes the find below read undefined`);
  assert(arch && typeof arch.platform === "string" && arch.platform !== "", `oneArch expands the asset name for ${JSON.stringify(arch)}; an entry without a platform leaves {arch} in the file name it downloads`);
  const name = ref.asset.split("{v}").join(ref.version).split("{arch}").join(arch.platform);
  const listed = payload.assets.find((a) => a?.name === name);
  if (!listed) return { err: `the release carries no asset ${name} — refusing` };
  const m = DIGEST_RE.exec(String(listed.digest ?? ""));
  if (!m) return { err: `the asset ${listed.name} carries no usable digest field (${JSON.stringify(listed.digest ?? null)}) — refusing to write a digest nobody computed` };
  const got = download(run, ref, name);
  if (got.err) return got;
  if (got.computed !== m[1]) return { err: `sha256 mismatch for ${name}: downloaded ${got.computed}, the API says ${m[1]} — nothing changed` };
  emit("out", `verified ${name} — sha256 ${m[1]} (downloaded bytes = the API digest)`);
  return { digest: m[1] };
}

function verifyArches(opts, ref) {
  assert(typeof ref.asset === "string" && ref.asset !== "", `verifyArches expands ${JSON.stringify(ref.asset)} for both arches and holds each download to the API digest; an empty pattern would verify a file named by the version alone`);
  assert(typeof ref.version === "string" && VERSION_RE.test(ref.version), `verifyArches computes the digests of ${JSON.stringify(ref.version)}, which applyBinaryDep() writes into the ${MANIFEST} row; anything else moves that row to a version the image validator refuses`);
  const release = releaseJson(opts, ref);
  if (release.err) return release;
  const dir = mkdtempSync(join(tmpdir(), "apply-binary-"));
  const run = { opts, dir };
  try {
    const digests = {};
    for (const arch of ARCHES) { const one = oneArch(run, ref, release, arch); if (one.err) return one; digests[arch.key] = one.digest; }
    return { digests };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const keyedMismatch = (fields, digests) => {
  assert(Array.isArray(fields) && fields.length > 8, `keyedMismatch compares the row's two digest fields (${typeof fields}) against the digests this run verified; without the row's fields there is nothing to compare them to`);
  assert(DIGEST_HEX.test(digests.x64) && DIGEST_HEX.test(digests.arm64), `keyedMismatch holds the row's fields against digests.x64 ${digests.x64} and digests.arm64 ${digests.arm64}; a digest that is not 64 hex characters would read as a mismatch`);
  return fields[7] !== digests.x64 || fields[8] !== digests.arm64;
};

const nextLineOf = (fields, version, tag, digests) => {
  assert(Array.isArray(fields) && typeof version === "string" && typeof tag === "string", `nextLineOf rebuilds the ${MANIFEST} row from ${typeof fields} fields, version ${JSON.stringify(version)} and tag ${JSON.stringify(tag)}, and applyBinaryDep() writes that line over the row it just verified`);
  assert(DIGEST_HEX.test(digests?.x64 ?? "") && DIGEST_HEX.test(digests?.arm64 ?? ""), `nextLineOf writes digests.x64 ${digests?.x64} and digests.arm64 ${digests?.arm64} into the row; anything that is not 64 hex characters is a digest nobody computed`);
  return [...fields.slice(0, 2), version, tag, fields[4], fields[5], fields[6], digests.x64, digests.arm64, fields[9]].join("|");
};

const restore = (backups) => {
  assert(Array.isArray(backups), `restore undoes the rewrites with ${typeof backups}, and both callers hand it the [row, deps] pair they backed up`);
  assert(backups.length === 2, `restore holds ${backups.length} backup(s) where one apply rewrote two files — the ${MANIFEST} row and its ${DEPS} row`);
  backups.filter(Boolean).forEach((b) => writeFileSync(b.path, b.text));
};

function readDepsRow(root, name) {
  assert(typeof root === "string" && root !== "", `readDepsRow looks for ${DEPS} under ${JSON.stringify(root)}; an empty root would read it from this process's directory instead of the --root it was handed`);
  assert(typeof name === "string" && name !== "", `readDepsRow keys the ${DEPS} rows on the name ${JSON.stringify(name)}; an empty name matches no row and reports the index as missing one that is there`);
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
  assert(typeof row?.line === "string", `depsLineOf rewrites the ${DEPS} row it was handed (${JSON.stringify(row?.line)}); without that line there is no assets= list to replace`);
  assert(keyed instanceof Map, `depsLineOf reads ${keyed?.size ?? typeof keyed} keyed digests out of the Map built from the verified pair; anything else makes every lookup undefined and refuses the row`);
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
  assert(typeof name === "string" && name !== "", `depsPlan plans the ${DEPS} row that keys the digests of ${JSON.stringify(name)}; an empty name would plan against no row at all`);
  assert(DIGEST_HEX.test(digests?.x64 ?? "") && DIGEST_HEX.test(digests?.arm64 ?? ""), `depsPlan carries digests.x64 ${digests?.x64} and digests.arm64 ${digests?.arm64} into ${DEPS}; that index may restate only digests this run computed`);
  const row = readDepsRow(root, name);
  if (row.err) return row;
  const keyed = new Map([[ARCHES[0].platform, digests.x64], [ARCHES[1].platform, digests.arm64]]);
  const next = depsLineOf(row, keyed, name);
  return next.err ? next : { row, line: next.line };
}

function rewriteDeps(row, nextLine, name) {
  assert(typeof row?.path === "string" && Array.isArray(row?.lines), `rewriteDeps writes ${JSON.stringify(row?.path)} back from the lines it was handed; a row without one would rewrite nothing and report that it did`);
  assert(typeof nextLine === "string" && nextLine !== "", `rewriteDeps replaces the ${name} row's assets= list with ${JSON.stringify(nextLine)}; an empty line would key the digests to nothing`);
  if (nextLine === row.line) { emit("out", `the ${name} row in ${DEPS} already keys those digests`); return {}; }
  row.lines[row.i] = nextLine;
  writeFileSync(row.path, row.lines.join("\n"));
  emit("out", `rewrote the ${name} row in ${DEPS} to key them`);
  return { path: row.path, text: row.text };
}

function rewrite(row, nextLine, name, version) {
  assert(typeof row?.path === "string" && Array.isArray(row?.lines) && typeof row?.index === "number", `rewrite writes ${JSON.stringify(row?.path)} with the verified line at index ${row?.index}; a row missing those would leave the manifest untouched while the run reported it rewritten`);
  assert(typeof nextLine === "string" && nextLine !== "", `rewrite overwrites the ${name} row with ${JSON.stringify(nextLine)}; an empty line would delete the row the image reads`);
  if (nextLine === row.lines[row.index]) { emit("out", `the ${name} row already reads exactly that — no rewrite needed, the rebuild is the work`); return; }
  row.lines[row.index] = nextLine;
  writeFileSync(row.path, row.lines.join("\n"));
  emit("out", `rewrote the ${name} row to ${version}`);
}

function probeImage(opts, job) {
  assert(Array.isArray(job?.row?.fields), `probeImage verifies ${JSON.stringify(job?.version)} inside the image by running the pinned row's own command, and a row without fields would probe an empty one`);
  assert(typeof job?.image === "string" && job?.image !== "", `probeImage runs that command inside ${JSON.stringify(job?.image)}, the image the build RESULT line named; an empty image would read docker's failure as a failed apply`);
  const { row, deps, version, image } = job;
  const pinnedFlag = row.fields[9];
  const tool = row.fields[0];
  const check = pinnedFlag && pinnedFlag !== "-" ? pinnedFlag : "--version";
  const probeCmd = `${tool} ${check}`;
  const inside = spawnSync(opts.docker, ["run", "--rm", "--entrypoint", "/bin/bash", image, "-c", probeCmd], { encoding: "utf8", timeout: 120000 });
  const out = `${inside.stdout ?? ""}${inside.stderr ?? ""}`;
  if (inside.status !== 0 || !out.split(/\s+/).includes(version)) {
    restore([row, deps]);
    emit("err", `the container did not verify: wanted ${version} as a whole field from \`${probeCmd}\` in ${image}, got ${out.trim() || `exit ${inside.status}`} — the ${tool} row and its ${DEPS} row were restored`); return 1;
  }
  emit("out", `applied: ${tool} ${version} verified inside ${image} (${probeCmd} -> ${out.trim()})`);
  return 0;
}

function rebuildAndProbe(opts, row, version, deps) {
  assert(typeof opts?.build === "string" && opts.build !== "", `rebuildAndProbe runs ${JSON.stringify(opts?.build)} to make the image before probing it; an empty build path would report a rebuild that never ran`);
  assert(row && Array.isArray(row.lines) && typeof row.path === "string", `rebuildAndProbe restores ${JSON.stringify(row?.path)} when the rebuild or the probe fails; a row it cannot name is a rewrite it cannot undo`);
  const build = opts.build.startsWith("/") ? opts.build : join(opts.root, opts.build);
  const built = spawnSync("bash", [build], { cwd: opts.root, stdio: "inherit" });
  let log = "";
  try { log = readFileSync(join(opts.root, BUILD_LOG), "utf8"); } catch { log = ""; }
  const pass = /RESULT: PASS (\S+)/.exec(log.split("\n").reverse().join("\n"));
  if (built.status !== 0 || !pass) {
    restore([row, deps]);
    emit("err", `the image rebuild failed — the ${row.fields[0]} row and its ${DEPS} row were restored; see ${BUILD_LOG}`); return 1;
  }
  return probeImage(opts, { row, deps, version, image: pass[1] });
}

function preflight(opts) {
  assert(typeof opts?.name === "string" && opts.name !== "", `preflight reads the ${MANIFEST} row named ${JSON.stringify(opts?.name)} before anything is rewritten; an empty name would refuse on a row that does not exist`);
  assert(typeof opts?.docker === "string" && opts.docker !== "", `preflight probes ${JSON.stringify(opts?.docker)} for a running daemon before a real apply; an empty program name reports the daemon as unreachable instead of the tool as missing`);
  if (!VERSION_RE.test(opts.version)) return { err: `the version ${JSON.stringify(opts.version)} is not an exact MAJOR.MINOR.PATCH — the image validator pins that shape` };
  const row = readRow(opts.root, opts.name);
  if (row.err) return { err: row.err };
  if (!opts.dryRun) {
    const probe = spawnSync(opts.docker, ["info", "--format", "server {{.ServerVersion}}"], { encoding: "utf8", timeout: 30000 });
    if (probe.status !== 0) return { err: "the docker daemon is unreachable — start it before a real apply (--dry-run needs no daemon)" };
  }
  return { row };
}

export function applyBinaryDep(opts) {
  assert(typeof opts === "object", `applyBinaryDep applies the row and the version parseBinaryDepArgs produced to the manifest and the image, and every rewrite below is keyed on those two`);
  const pre = preflight(opts);
  if (pre.err) { emit("err", `${pre.err}`); return 1; }
  const { fields } = pre.row;
  const name = fields[0];
  const atTarget = opts.version === fields[2];
  if (atTarget) emit("out", `the ${name} row already carries ${opts.version} — verifying its keyed digests, then rebuilding`);
  const tag = (fields[3] ?? "").startsWith("v") ? `v${opts.version}` : opts.version;
  const verified = verifyArches(opts, { repo: fields[4], tag, asset: fields[5], version: opts.version });
  if (verified.err) { emit("err", `${verified.err}`); return 1; }
  if (atTarget && keyedMismatch(fields, verified.digests)) { emit("err", `the row's keyed digests do not match the verified pair (row ${fields[7]}/${fields[8]}) — nothing changed`); return 1; }
  const nextLine = nextLineOf(fields, opts.version, tag, verified.digests);
  const deps = depsPlan(opts.root, name, verified.digests);
  if (deps.err) { emit("err", `${deps.err} — nothing changed`); return 1; }
  if (opts.dryRun) {
    emit("out", `dry run — the rows it would rewrite:\n  old: ${pre.row.lines[pre.row.index]}\n  new: ${nextLine}\n  old: ${deps.row.line}\n  new: ${deps.line}\nnothing was rewritten and the image was not rebuilt`);
    return 0;
  }
  rewrite(pre.row, nextLine, name, opts.version);
  const applied = rebuildAndProbe(opts, pre.row, opts.version, rewriteDeps(deps.row, deps.line, name));
  assert([0, 1].includes(applied), `applyBinaryDep hands the shell the status of the apply — ${JSON.stringify(applied)} came back from the rebuild and the in-image probe, and the launcher reads any other value as an exit it cannot report`);
  return applied;
}

const opts = parseBinaryDepArgs(process.argv.slice(2));
if (opts === null) process.exit(2);
if (!opts.usage) { console.log("preconditions: the host (release assets are refused in the sandbox), gh authenticated, docker for a real apply, and a release|binary row"); process.exit(applyBinaryDep(opts)); }
