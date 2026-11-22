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
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEPENDENCY_LOCKFILES, humanOnlySetting } from "./afkq/afkq-settings.mjs";

export const SET_REL = ".github/scripts/human-only-paths.json";
export const SANDBOX_ROOT = "/home/agent/workspace";

export function declaredHumanOnlyPaths(tree) {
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
  return [...new Set(paths)];
}

function trackedUnder(tree, dir) {
  const r = spawnSync("git", ["ls-files", "-z", "--", dir], { cwd: tree, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ls-files failed in ${tree} (${(r.stderr ?? "").trim() || r.status}) — the declared surface cannot be verified`);
  return r.stdout.split("\0").filter(Boolean);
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
  return { files: declared.filter((p) => !owned.has(p)).sort(), dirs };
}

export function humanOnlyMounts({ tree, surface = humanOnlySurface(tree) }) {
  if (typeof tree !== "string" || tree === "") throw new Error("humanOnlyMounts needs the host tree the declared set is relative to");
  return [...surface.files, ...surface.dirs].map((rel) => {
    const hostPath = join(tree, rel);
    if (!existsSync(hostPath)) {
      throw new Error(`human-only path ${rel} is missing from the host tree (${tree}) — refusing a sandbox whose read-only lock would silently drop it`);
    }
    return { hostPath, sandboxPath: `${SANDBOX_ROOT}/${rel}`, readonly: true };
  });
}

export function lockfileMounts({ tree }) {
  if (typeof tree !== "string" || tree === "") throw new Error("lockfileMounts needs the host tree the lockfiles are read from");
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
  return [
    { what: "skill tool", hostPath: join(ext, "skill-tool.ts"), sandboxPath: "/home/agent/.pi/agent/extensions/skill-tool.ts" },
    { what: "subagent extension", hostPath: join(ext, "subagent"), sandboxPath: "/home/agent/.pi/agent/extensions/subagent" },
    { what: "code-review skill", hostPath: join(home, ".agents", "skills", "code-review"), sandboxPath: "/home/agent/.agents/skills/code-review" },
    { what: "reviewer agent", hostPath: join(home, ".pi", "agent", "agents", "reviewer.md"), sandboxPath: "/home/agent/.pi/agent/agents/reviewer.md" },
  ];
}

export function reviewChainMounts({ tree, home }) {
  if (typeof tree !== "string" || tree === "") throw new Error("reviewChainMounts needs the host tree the extensions are read from");
  const sources = reviewChainSources({ tree, home: home ?? homedir() });
  const missing = sources.filter((s) => !existsSync(s.hostPath)).map((s) => `${s.what} (${s.hostPath})`);
  if (missing.length > 0) {
    throw new Error(`${REVIEW_CHAIN_HINT} is incomplete on this host — missing: ${missing.join("; ")}. A run without it can never pass the review gate, so it refuses to start.`);
  }
  return sources.map(({ hostPath, sandboxPath }) => ({ hostPath, sandboxPath, readonly: true }));
}

export function imagePathsTouched({ tree, changed }) {
  const declared = declaredHumanOnlyPaths(tree);
  return [...new Set(changed.filter((p) => declared.some((d) => p === d || p.startsWith(`${d}/`))))].sort();
}

export function humanOnlySandbox({ docker, tree, home, humanOnly, ...options }) {
  if (typeof docker !== "function") throw new Error("humanOnlySandbox needs the docker provider factory");
  const root = tree ?? process.cwd();
  const lockOn = humanOnly ?? humanOnlySetting(process.env.AFK_HUMAN_ONLY).on;
  const locked = lockOn ? humanOnlyMounts({ tree: root }) : [];
  return docker({ ...options, mounts: [...(options.mounts ?? []), ...locked, ...lockfileMounts({ tree: root }), ...reviewChainMounts({ tree: root, home })] });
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
