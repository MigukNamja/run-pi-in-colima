import { spawnSync } from "node:child_process";
import { classifyPath } from "./diffcovscope.mjs";

const GLOB_RE = /[*?[\]{}!]/;

export function movedFromTrailers({ root, base, strand }) {
  if (!strand) return [];
  const r = spawnSync("git", ["-C", root, "log", "--format=%(trailers:key=Moved-from,valueonly,unfold)", `${base}..${strand}`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) return [];
  const paths = String(r.stdout).split("\n").map((l) => l.trim()).filter(Boolean);
  return [...new Set(paths)];
}

function presentAt({ root, base, path }) {
  return spawnSync("git", ["-C", root, "cat-file", "-e", `${base}:${path}`], { encoding: "utf8" }).status === 0;
}

const SHAPE_CHECKS = [
  [(p) => p.startsWith("/") || /^[A-Za-z]:/.test(p) || p.includes("\\"), "not a repo-relative path"],
  [(p) => GLOB_RE.test(p), "a glob, not one path"],
  [(p) => p.split("/").some((s) => s === ".." || s === "." || s === ""), "not a normalized repo-relative path"],
  [(p) => classifyPath(p).kind !== "mjs", "not in the judged .mjs set"],
];

export function trailerProblem({ root, base, path }) {
  const shape = SHAPE_CHECKS.find(([bad]) => bad(path));
  if (shape) return shape[1];
  return presentAt({ root, base, path }) ? null : "not present at the landing base";
}

export function invalidTrailers({ root, base, paths }) {
  return paths.map((path) => ({ path, why: trailerProblem({ root, base, path }) })).filter((p) => p.why);
}

export function invalidTrailerVerdict(bad) {
  const named = bad.map((b) => `${JSON.stringify(b.path)} (${b.why})`).join("; ");
  return {
    verdict: "refuse",
    kind: "coverage",
    missingCapture: false,
    lines: [],
    unmeasuredFiles: [],
    shellFiles: [],
    exemptShell: [],
    invalidMovedFrom: bad,
    repair: `the landing carries a Moved-from trailer the gate cannot honour: ${named}. A trailer names one repo-relative path of a judged .mjs file that exists at the landing base — no glob, no absolute path, no directory — and it passes nothing by itself: only lines that equal lines removed from that file in the same landing are exempt. Fix or drop the trailer, commit, and the next boundary re-runs the gate.`,
    detail: `invalid Moved-from trailer: ${bad.map((b) => b.path).join(", ")}`,
  };
}
