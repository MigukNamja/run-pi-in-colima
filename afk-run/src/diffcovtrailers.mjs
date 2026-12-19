import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { makeVerdict } from "./diffcovdiff.mjs";
import { classifyPath } from "./diffcovscope.mjs";

const GLOB_RE = /[*?[\]{}!]/;

export function movedFromTrailers({ root, base, strand }) {
  assert(typeof root === "string" && root.length > 0, `movedFromTrailers read the Moved-from trailers out of ${JSON.stringify(root)}, and scoreJudged in diffcov.mjs hands it the judged tree's root`);
  assert(strand === null || strand === undefined || typeof strand === "string", `movedFromTrailers was asked to read the strand ${JSON.stringify(strand)}, which is neither a revision nor nothing — scoreJudged passes the scorer's --strand through, and null means the landing carries no trailers to read`);
  if (!strand) return [];
  const r = spawnSync("git", ["-C", root, "log", "--format=%(trailers:key=Moved-from,valueonly,unfold)", `${base}..${strand}`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) return [];
  const paths = String(r.stdout).split("\n").map((l) => l.trim()).filter(Boolean);
  assert(paths.every((p) => typeof p === "string" && p.length > 0), `movedFromTrailers read ${JSON.stringify(paths)} out of the strand's trailers, and invalidTrailers checks every one of them against the landing base`);
  return [...new Set(paths)];
}

function presentAt({ root, base, path }) {
  assert(typeof base === "string" && base.length > 0, `presentAt looked for ${JSON.stringify(path)} at the revision ${JSON.stringify(base)}, which names no landing base to compare against`);
  assert(typeof path === "string" && path.length > 0, `presentAt looked for ${JSON.stringify(path)} in ${root}, and trailerProblem rules out a blank path before it asks`);
  return spawnSync("git", ["-C", root, "cat-file", "-e", `${base}:${path}`], { encoding: "utf8" }).status === 0;
}

const SHAPE_CHECKS = [
  [(p) => p.startsWith("/") || /^[A-Za-z]:/.test(p) || p.includes("\\"), "not a repo-relative path"],
  [(p) => GLOB_RE.test(p), "a glob, not one path"],
  [(p) => p.split("/").some((s) => s === ".." || s === "." || s === ""), "not a normalized repo-relative path"],
  [(p) => classifyPath(p).kind !== "mjs", "not in the judged .mjs set"],
];

export function trailerProblem({ root, base, path }) {
  assert(typeof path === "string", `trailerProblem judged the trailer ${JSON.stringify(path)} for its shape, and invalidTrailers maps over the paths movedFromTrailers and the scorer's --moved-from both answer as strings`);
  const shape = SHAPE_CHECKS.find(([bad]) => bad(path));
  const problem = shape ? shape[1] : presentAt({ root, base, path }) ? null : "not present at the landing base";
  assert(problem === null || (typeof problem === "string" && problem.length > 0), `trailerProblem answered ${JSON.stringify(problem)} about the trailer ${JSON.stringify(path)}, and invalidTrailers keeps only the trailers whose answer names the reason`);
  return problem;
}

export function invalidTrailers({ root, base, paths }) {
  assert(Array.isArray(paths), `invalidTrailers checked ${typeof paths} Moved-from trailers against the landing base, and scoreJudged hands it the deduplicated union of the strand's trailers and the scorer's own list`);
  assert(paths.every((p) => typeof p === "string" && p.length > 0), `invalidTrailers was handed the trailers ${JSON.stringify(paths)}, and a blank one would be reported as invalid for a reason the operator never wrote`);
  return paths.map((path) => ({ path, why: trailerProblem({ root, base, path }) })).filter((p) => p.why);
}

export function invalidTrailerVerdict(bad) {
  assert(Array.isArray(bad) && bad.length > 0, `invalidTrailerVerdict was asked to refuse a landing over ${bad?.length} invalid Moved-from trailers, and scoreJudged reaches it only when invalidTrailers found one`);
  assert(bad.every((b) => typeof b?.path === "string" && typeof b?.why === "string" && b.why.length > 0), `invalidTrailerVerdict named the trailers ${JSON.stringify(bad?.map((b) => b?.path))} with the reasons ${JSON.stringify(bad?.map((b) => b?.why))}, and both halves are what the repair tells the operator to fix`);
  const named = bad.map((b) => `${JSON.stringify(b.path)} (${b.why})`).join("; ");
  return makeVerdict(
    { verdict: "refuse", kind: "coverage", missingCapture: false, lines: [], unmeasuredFiles: [], shellFiles: [], exemptShell: [] },
    {
      invalidMovedFrom: bad,
      repair: `the landing carries a Moved-from trailer the gate cannot honour: ${named}. A trailer names one repo-relative path of a judged .mjs file that exists at the landing base — no glob, no absolute path, no directory — and it passes nothing by itself: only lines that equal lines removed from that file in the same landing are exempt. Fix or drop the trailer, commit, and the next boundary re-runs the gate.`,
      detail: `invalid Moved-from trailer: ${bad.map((b) => b.path).join(", ")}`,
    },
  );
}
