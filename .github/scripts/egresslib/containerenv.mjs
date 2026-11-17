import { existsSync } from "node:fs";
import { treeContainerBinary } from "./containerbinary.mjs";
import { CONTAINER_ALIAS, MARKER_ENV, secretSafeKey } from "./probe.mjs";

const CONTAINER_LOCALE = "C.UTF-8";

const CONTAINER_PINS = [
  ["HOME", "/tmp"],
  ["TMPDIR", "/tmp"],
  ["LANG", CONTAINER_LOCALE],
  ["LC_ALL", CONTAINER_LOCALE],
];

const PINNED_KEYS = new Set([...CONTAINER_PINS.map(([key]) => key), "CI", MARKER_ENV]);

export const FORWARDED_ENV = [
  {
    key: "NODE_OPTIONS",
    because: "the suite guard's --require preload rides it; its path is inside the mounted trees, so the guard resolves inside the container (ADR-0053 §3)",
  },
  {
    key: "VERIFY_LOG",
    because: "the whole-tree gate hands the in-container verify run its TAP log path, which names a file under the mounted main tree",
  },
  {
    key: "ESBUILD_BINARY_PATH",
    derive: true,
    because: "the container platform's ELF binary resolved from the mounted tree itself (version-keyed cache, then node_modules), else the host value rewritten to its sibling when that exists; dropped otherwise",
    rewrite: (value, plan) => treeContainerBinary(plan.root, plan.containerPlatform) ?? containerBinaryPath(value, plan.containerPlatform),
  },
  {
    key: "NODE_V8_COVERAGE",
    because: "the whole-tree gate's capture runs the suite with a workdir-relative dump path; the container workdir is the mounted tree, so the dumps land in it for the host-side converter",
  },
];

const DROPPED_KEYS_NAMED = 12;

function safeDirectoryFlags(plan) {
  const dirs = [...new Set([plan.root, plan.scriptsRoot, plan.extraMount, CONTAINER_ALIAS].filter(Boolean))];
  const flags = ["-e", `GIT_CONFIG_COUNT=${dirs.length}`];
  dirs.forEach((dir, i) => {
    flags.push("-e", `GIT_CONFIG_KEY_${i}=safe.directory`, "-e", `GIT_CONFIG_VALUE_${i}=${dir}`);
  });
  return flags;
}

export function containerBinaryPath(hostPath, platform, hostPlatform = `${process.platform}-${process.arch}`, exists = existsSync) {
  if (!hostPath || !platform) return null;
  const parts = String(hostPath).split("/");
  const index = parts.lastIndexOf(hostPlatform);
  if (index === -1) return null;
  const candidate = [...parts.slice(0, index), platform, ...parts.slice(index + 1)].join("/");
  return exists(candidate) ? candidate : null;
}

function forwardEntry(entry, env, plan) {
  const value = env?.[entry.key];
  if (!secretSafeKey(entry.key)) return null;
  if (value == null && !entry.derive) return null;
  return entry.rewrite ? entry.rewrite(value, plan) : value;
}

function uncarriedKeys(env, carried) {
  return Object.keys(env ?? {})
    .filter((key) => env[key] != null && !carried.has(key))
    .sort();
}

export function containerEnv(plan, env) {
  const flags = [];
  for (const [key, value] of CONTAINER_PINS) flags.push("-e", `${key}=${value}`);
  flags.push(...safeDirectoryFlags(plan), "-e", `${MARKER_ENV}=docker`, "-e", "CI=true");
  const carried = new Set(PINNED_KEYS);
  for (const entry of FORWARDED_ENV) {
    const forwarded = forwardEntry(entry, env, plan);
    if (forwarded == null) continue;
    flags.push("-e", `${entry.key}=${forwarded}`);
    carried.add(entry.key);
  }
  return { flags, dropped: uncarriedKeys(env, carried) };
}

export function droppedKeysLine(plan, env = process.env) {
  if (plan.mode !== "docker") return null;
  const dropped = containerEnv(plan, env).dropped;
  if (dropped.length === 0) return null;
  const named = dropped.slice(0, DROPPED_KEYS_NAMED);
  const more = dropped.length - named.length;
  return `egress-deny: dropped ${dropped.length} host-only keys: ${named.join(", ")}${more > 0 ? `, +${more} more` : ""}`;
}
