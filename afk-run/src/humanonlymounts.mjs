#!/usr/bin/env node
/**
 * Seam: `.github/scripts/human-only-paths.json` -> the AFK sandbox (#698).
 *
 * The human-only image path set is the lock's only source: the declared paths
 * are read from that file, and the host tree's copies are bind-mounted
 * read-only over the paths the session sees. Nothing is hard-coded,
 * so a widened list locks a new path with no second edit.
 *
 * The mount set covers the whole declared surface, not just file bytes: a
 * directory whose entire tracked content is declared is locked as a directory,
 * so a NEW file inside it is unwritable too. An undeclared tracked file in
 * that directory decomposes it back to per-file mounts — the lock never widens
 * on its own. A declared path missing from the host tree refuses the sandbox
 * rather than mounting nothing (fail closed).
 *
 * The lock is a static mount list built from the host tree, not from the
 * session worktree: sandcastle resolves user mounts once at `docker()`
 * construction and only mounts the worktree, so the worktree path does not
 * exist yet and cannot be named. The declared paths are human-only — no
 * session may change them — so the host copy is the authoritative content and
 * the read-only bind shadows the worktree's writable copy at the same sandbox
 * path. The dependency's provider keeps its `create` closed over its own mount
 * list, so a wrapper cannot add mounts per create; extending the options the
 * provider is built from is the one extension point it offers.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEPENDENCY_LOCKFILES, humanOnlySetting } from "./afkq/afkq-settings.mjs";

export const SET_REL = ".github/scripts/human-only-paths.json";
export const SANDBOX_ROOT = "/home/agent/workspace";

export function declaredHumanOnlyPaths(tree) {
  assert(typeof tree === "string", `declaredHumanOnlyPaths read ${SET_REL} out of ${JSON.stringify(tree)}, and every caller hands it a host tree directory — the declared set is the sandbox lock's only source`);
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(join(tree, SET_REL), "utf8"));
  } catch (err) {
    throw new Error(`${SET_REL} is unreadable or not JSON (${err?.message ?? err}) — the declared set is the sandbox lock's only source`);
  }
  const entries = parsed?.paths;
  if (!Array.isArray(entries) || entries.length === 0) throw new Error(`${SET_REL} declares no paths — an empty set would lock nothing`);
  const paths = entries.map((entry) => {
    const raw = typeof entry === "string" ? entry : entry?.path;
    if (typeof raw !== "string" || raw.trim() === "") throw new Error(`${SET_REL} carries an entry with no path`);
    return raw.trim().replace(/^\.\//, "").replace(/\/+$/, "");
  });
  const unique = [...new Set(paths)];
  assert(unique.length > 0, `declaredHumanOnlyPaths read ${SET_REL} and found ${unique.length} paths, and an empty set would lock nothing`);
  assert(unique.every((p) => !p.startsWith("/") && p !== "."), `declaredHumanOnlyPaths read ${JSON.stringify(unique)} out of ${SET_REL}, and humanOnlyMounts joins each one onto the host tree — an absolute entry or "." there would bind the tree root or something outside the host tree`);
  return unique;
}

function trackedUnder(tree, dir) {
  assert(typeof dir === "string" && dir.length > 0 && dir !== ".", `trackedUnder listed ${JSON.stringify(dir)} to decide whether a declared directory holds nothing but declared paths, and humanOnlySurface skips the tree root — "git ls-files -- ." would answer the whole tree and lock it`);
  const r = spawnSync("git", ["ls-files", "-z", "--", dir], { cwd: tree, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ls-files failed in ${tree} (${(r.stderr ?? "").trim() || r.status}) — the declared surface cannot be verified`);
  const files = r.stdout.split("\0").filter(Boolean);
  assert(files.every((f) => typeof f === "string" && f.length > 0), `trackedUnder read ${JSON.stringify(files)} out of ${dir}, and humanOnlySurface decides a directory is declared by asking whether every tracked path under it is`);
  return files;
}

export function humanOnlySurface(tree) {
  const declared = declaredHumanOnlyPaths(tree);
  const isDeclared = new Set(declared);
  const byDir = new Map();
  for (const p of declared) {
    const d = dirname(p);
    if (d === ".") continue;
    if (!byDir.has(d)) byDir.set(d, []);
    byDir.get(d).push(p);
  }
  const dirs = [];
  const owned = new Set();
  for (const d of [...byDir.keys()].sort()) {
    const tracked = trackedUnder(tree, d);
    if (tracked.length === 0) continue;
    if (!tracked.every((t) => isDeclared.has(t))) continue;
    dirs.push(d);
    for (const t of tracked) owned.add(t);
  }
  const surface = { files: declared.filter((p) => !owned.has(p)).sort(), dirs };
  assert(surface.dirs.every((d) => d !== "."), `humanOnlySurface locked the directories ${JSON.stringify(surface.dirs)} whole, and humanOnlyMounts binds each one read-only — a "." there would shadow the session's whole tree`);
  assert(surface.files.every((p) => typeof p === "string" && p.length > 0), `humanOnlySurface listed ${JSON.stringify(surface.files)} as the declared paths it mounts per file, and a blank there would bind the host tree root over the session's own`);
  return surface;
}

export function humanOnlyMounts({ tree, surface = humanOnlySurface(tree) }) {
  if (typeof tree !== "string" || tree === "") throw new Error("humanOnlyMounts needs the host tree the declared set is relative to");
  assert(Array.isArray(surface?.files) && Array.isArray(surface?.dirs), `humanOnlyMounts was handed the surface as ${JSON.stringify(surface)}, and humanOnlySurface answers both lists — a partial one would start the sandbox with part of the declared lock missing`);
  const mounts = [...surface.files, ...surface.dirs].map((rel) => {
    const hostPath = join(tree, rel);
    if (!existsSync(hostPath)) {
      throw new Error(`human-only path ${rel} is missing from the host tree (${tree}) — refusing a sandbox whose read-only lock would silently drop it`);
    }
    return { hostPath, sandboxPath: `${SANDBOX_ROOT}/${rel}`, readonly: true };
  });
  assert(mounts.length === surface.files.length + surface.dirs.length, `humanOnlyMounts built ${mounts.length} read-only mounts for the ${surface.files.length + surface.dirs} paths the surface declares, and every one of them has to reach the sandbox or the lock is not the whole declared set`);
  return mounts;
}

export function lockfileMounts({ tree }) {
  if (typeof tree !== "string" || tree === "") throw new Error("lockfileMounts needs the host tree the lockfiles are read from");
  assert(Array.isArray(DEPENDENCY_LOCKFILES) && DEPENDENCY_LOCKFILES.length > 0, `lockfileMounts mounted ${JSON.stringify(DEPENDENCY_LOCKFILES)} as the lockfiles the sandbox reads read-only, and an empty list would start a session the lock covers nothing`);
  assert(DEPENDENCY_LOCKFILES.every((rel) => typeof rel === "string" && rel.length > 0 && !rel.startsWith("/")), `lockfileMounts read the lockfiles ${JSON.stringify(DEPENDENCY_LOCKFILES)}, and an absolute one would leave the host tree the moment it is joined onto it`);
  return DEPENDENCY_LOCKFILES.map((rel) => {
    const hostPath = join(tree, rel);
    if (!existsSync(hostPath)) throw new Error(`lockfile ${rel} is missing from the host tree (${tree}) — refusing a sandbox whose read-only lock would silently drop it`);
    return { hostPath, sandboxPath: `${SANDBOX_ROOT}/${rel}`, readonly: true };
  });
}

export const REVIEW_CHAIN_EXT_REL = ".sandcastle/.pi/extensions";
export const REVIEW_CHAIN_HINT = "the code-review chain the AFK review gate requires (skill tool, code-review skill, subagent extension, reviewer agent)";

export function reviewChainSources({ tree, home = homedir() }) {
  const ext = join(tree, REVIEW_CHAIN_EXT_REL);
  const sources = [
    { what: "skill tool", hostPath: join(ext, "skill-tool.ts"), sandboxPath: "/home/agent/.pi/agent/extensions/skill-tool.ts" },
    { what: "subagent extension", hostPath: join(ext, "subagent"), sandboxPath: "/home/agent/.pi/agent/extensions/subagent" },
    { what: "code-review skill", hostPath: join(home, ".agents", "skills", "code-review"), sandboxPath: "/home/agent/.agents/skills/code-review" },
    { what: "reviewer agent", hostPath: join(home, ".pi", "agent", "agents", "reviewer.md"), sandboxPath: "/home/agent/.pi/agent/agents/reviewer.md" },
  ];
  assert(sources.every((s) => typeof s.what === "string" && s.what.length > 0 && typeof s.hostPath === "string" && s.hostPath.length > 0), `reviewChainSources named the chain as ${JSON.stringify(sources.map((s) => s.what))}, and reviewChainMounts prints what each missing source is when the host has no chain to mount`);
  assert(new Set(sources.map((s) => s.sandboxPath)).size === sources.length, `reviewChainSources placed the chain at ${JSON.stringify(sources.map((s) => s.sandboxPath))}, and two sources on one sandbox path would mean the second shadows the first inside the session`);
  return sources;
}

export function reviewChainMounts({ tree, home }) {
  if (typeof tree !== "string" || tree === "") throw new Error("reviewChainMounts needs the host tree the extensions are read from");
  const sources = reviewChainSources({ tree, home: home ?? homedir() });
  assert(Array.isArray(sources) && sources.length > 0, `reviewChainMounts was handed ${JSON.stringify(sources)} as the chain, and an empty list would start a session with none of it and fail only when the review gate ran`);
  const missing = sources.filter((s) => !existsSync(s.hostPath)).map((s) => `${s.what} (${s.hostPath})`);
  if (missing.length > 0) {
    throw new Error(`${REVIEW_CHAIN_HINT} is incomplete on this host — missing: ${missing.join("; ")}. A run without it can never pass the review gate, so it refuses to start.`);
  }
  const mounts = sources.map(({ hostPath, sandboxPath }) => ({ hostPath, sandboxPath, readonly: true }));
  assert(mounts.length > 0 && mounts.every((m) => m.sandboxPath.startsWith("/home/agent/")), `reviewChainMounts placed the review chain at ${JSON.stringify(mounts.map((m) => m.sandboxPath))}, and a mount outside the session's home or extension directory is one the gate never reads`);
  return mounts;
}

export function imagePathsTouched({ tree, changed }) {
  assert(Array.isArray(changed), `imagePathsTouched matched ${typeof changed} changed paths against the declared set, and afkq-loop hands it the NUL-separated names git answered`);
  const declared = declaredHumanOnlyPaths(tree);
  const touched = [...new Set(changed.filter((p) => declared.some((d) => p === d || p.startsWith(`${d}/`))))].sort();
  assert(touched.every((p) => declared.some((d) => p === d || p.startsWith(`${d}/`))), `imagePathsTouched flagged ${JSON.stringify(touched)} as touching the image, and each one has to be a declared path or inside a declared directory or the caller would treat an ordinary edit as an image change`);
  return touched;
}

export function humanOnlySandbox({ docker, tree, home, humanOnly, ...options }) {
  if (typeof docker !== "function") throw new Error("humanOnlySandbox needs the docker provider factory");
  assert(Array.isArray(options.mounts) || options.mounts === undefined, `humanOnlySandbox was handed ${JSON.stringify(options.mounts)} as the caller's own mounts, and it spreads them in front of the lock — a string there would be spread into single characters`);
  const root = tree ?? process.cwd();
  const lockOn = humanOnly ?? humanOnlySetting(process.env.AFK_HUMAN_ONLY).on;
  const locked = lockOn ? humanOnlyMounts({ tree: root }) : [];
  const mounts = [...(options.mounts ?? []), ...locked, ...lockfileMounts({ tree: root }), ...reviewChainMounts({ tree: root, home })];
  assert(mounts.every((m) => typeof m?.hostPath === "string" && typeof m?.sandboxPath === "string"), `humanOnlySandbox handed the provider ${JSON.stringify(mounts.map((m) => m?.hostPath))}, and a mount that names neither end is one sandcastle drops without the lock ever being applied`);
  return docker({ ...options, mounts });
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url)) && process.argv[2] === "--check-review-chain") {
  try {
    reviewChainMounts({ tree: resolve(process.argv[3] ?? ".") });
    process.stdout.write("review chain: OK\n");
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  }
}
