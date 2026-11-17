import { execFileSync } from "node:child_process";
import { STAGING_BRANCH } from "./afksync.mjs";

export function gitOut(args, root) {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

export function revListWithSubjects(root, from, to) {
  const out = gitOut(["log", "--reverse", "--format=%H %s", `${from}..${to}`], root);
  if (!out) return [];
  const commits = [];
  for (const line of out.split("\n")) {
    const m = line.match(/^([0-9a-f]{40}) (.*)$/);
    if (m) commits.push({ sha: m[1], short: m[1].slice(0, 7), subject: m[2] });
  }
  return commits;
}

export function orderedIssueNumbers(commits) {
  const out = [];
  const seen = new Set();
  for (const { subject } of commits) {
    const m = subject.match(/^#(\d+):/);
    if (!m) continue;
    const n = Number(m[1]);
    if (!seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

export function gitStatus(args, root) {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8" }).status ?? 0;
  } catch (e) {
    return e.status ?? 1;
  }
}

export function stagingAhead(root) {
  const tip = gitOut(["rev-parse", "--verify", "--quiet", STAGING_BRANCH], root);
  if (!tip) return { exists: false, tip: null, count: 0 };
  const c = gitOut(["rev-list", "--count", `HEAD..${STAGING_BRANCH}`], root);
  return { exists: true, tip, count: Number.parseInt(c ?? "0", 10) || 0 };
}
