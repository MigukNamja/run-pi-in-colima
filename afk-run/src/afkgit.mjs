import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { STAGING_BRANCH } from "./afksync.mjs";

export function gitOut(args, root) {
  assert(Array.isArray(args) && args.every((a) => typeof a === "string"), `gitOut's argv is ${JSON.stringify(args)}; pass git's arguments as an array of strings`);
  assert(typeof root === "string", `gitOut's cwd is ${JSON.stringify(root)}; pass the repository directory to run git in`);
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

export function revListWithSubjects(root, from, to) {
  assert(typeof root === "string", `revListWithSubjects logs in ${JSON.stringify(root)}; pass the repository directory`);
  assert(typeof from === "string" && typeof to === "string", `revListWithSubjects logs ${JSON.stringify(from)}..${JSON.stringify(to)}; pass the range's two revisions`);
  const out = gitOut(["log", "--reverse", "--format=%H %s", `${from}..${to}`], root);
  if (!out) return [];
  const commits = [];
  for (const line of out.split("\n")) {
    const m = line.match(/^([0-9a-f]{7})([0-9a-f]{33}) (.*)$/);
    if (m) commits.push({ sha: m[1] + m[2], short: m[1], subject: m[3] });
  }
  return commits;
}

export function orderedIssueNumbers(commits) {
  assert(Array.isArray(commits), `orderedIssueNumbers got ${typeof commits}; pass revListWithSubjects' commits`);
  assert(commits.every(({ subject }) => typeof subject === "string"), `orderedIssueNumbers reads the subject of each of its ${commits.length} commits; pass revListWithSubjects' rows`);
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
  assert(Array.isArray(args) && args.every((a) => typeof a === "string"), `gitStatus's argv is ${JSON.stringify(args)}; pass git's arguments as an array of strings`);
  assert(typeof root === "string", `gitStatus's cwd is ${JSON.stringify(root)}; pass the repository directory to run git in`);
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8" }).status ?? 0;
  } catch (e) {
    return e.status ?? 1;
  }
}

export function stagingAhead(root) {
  assert(typeof root === "string", `stagingAhead counts in ${JSON.stringify(root)}; pass the repository directory`);
  const tip = gitOut(["rev-parse", "--verify", "--quiet", STAGING_BRANCH], root);
  if (!tip) return { exists: false, tip: null, count: 0 };
  const c = gitOut(["rev-list", "--count", `HEAD..${STAGING_BRANCH}`], root);
  const count = Number.parseInt(c ?? "0", 10) || 0;
  assert(Number.isSafeInteger(count) && count >= 0, `stagingAhead counted ${JSON.stringify(c)} commits ahead of HEAD on ${STAGING_BRANCH}; git reports a count as a non-negative integer`);
  return { exists: true, tip, count };
}
