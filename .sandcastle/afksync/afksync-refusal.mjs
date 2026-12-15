import assert from "node:assert/strict";
import { STAGING_BRANCH, afksyncGit } from "./afksync-base.mjs";
import { land } from "./afksync-landing.mjs";

export function ticketRefsFromLog(log) {
  assert(typeof log.stdout === "string", `ticketRefsFromLog read a ${typeof log.stdout} stdout from the git log of the range, and the subject is built from the ticket lines it carries`);
  assert(typeof log.status === "number", `ticketRefsFromLog was handed a git answer with status ${JSON.stringify(log.status)}; a failed log carries no subjects and the caller falls back to the commit count`);
  const seen = new Set();
  const refs = [];
  for (const line of (log.stdout || "").split("\n")) {
    const m = line.match(/^#(\d+): ?(.*)$/);
    if (!m || seen.has(m[1])) continue;
    seen.add(m[1]);
    refs.push(m[2].trim() ? `#${m[1]} ${m[2].trim()}` : `#${m[1]}`);
  }
  return refs;
}

export function boundedSubjectList(refs) {
  assert(Array.isArray(refs), `boundedSubjectList bounded the ${typeof refs} it was handed; the reconcile subject carries the range's ticket refs`);
  assert(refs.every((r) => typeof r === "string"), `boundedSubjectList joined ${JSON.stringify(refs.filter((r) => typeof r !== "string"))} into the subject; a ref that is not text would print into the commit subject`);
  let s = "";
  let dropped = false;
  for (const r of refs) {
    const next = s ? `${s}, ${r}` : r;
    if (next.length > 240) {
      dropped = true;
      break;
    }
    s = next;
  }
  return { s, dropped };
}

export function reconcileSubject(root, branch, hostBranch, commitCount) {
  assert(typeof root === "string" && root.length > 0, `reconcileSubject logs ${branch} into ${hostBranch} under ${JSON.stringify(root)} to collect the range's ticket refs`);
  assert(Number.isInteger(commitCount), `reconcileSubject names ${JSON.stringify(commitCount)} commit(s) in the subject when the range carries no ticket refs`);
  const head = `Reconcile ${branch} into ${hostBranch}`;
  const log = afksyncGit(["log", "--reverse", "--format=%s", `${hostBranch}..${branch}`], root);
  const refs = ticketRefsFromLog(log);
  if (refs.length === 0) return `${head} (${commitCount} commit${commitCount === 1 ? "" : "s"})`;
  const { s, dropped } = boundedSubjectList(refs);
  return `${head}: ${s}${dropped ? " …" : ""}`;
}

export const MAX_REDS_SHOWN = 3;

export function failingTestsFrom(text) {
  assert(typeof text === "string" || text === null || text === undefined, `failingTestsFrom scanned ${typeof text} TAP output for the run's reds; a missing log has no reds in it`);
  const lines = String(text ?? "").split("\n");
  const names = [];
  const seen = new Set();
  for (const line of String(text ?? "").split("\n")) {
    const m = /^not ok \d+ - (.*)$/.exec(line.trimEnd());
    if (!m) continue;
    const name = m[1].replace(/\\#/g, "#").trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  assert(names.length <= lines.length, `failingTestsFrom pulled ${names.length} red name(s) out of ${lines.length} TAP line(s); a name counted twice would print the same red twice in the refusal`);
  return names;
}

export function redsLine(reds) {
  assert(Array.isArray(reds), `redsLine listed the run's ${typeof reds} reds; the refusal prints up to ${MAX_REDS_SHOWN} of them by name`);
  assert(reds.every((r) => typeof r === "string"), `redsLine names ${JSON.stringify(reds.filter((r) => typeof r !== "string"))}, which is not a test name; the reds came from the TAP stream's own not-ok lines`);
  const shown = reds.slice(0, MAX_REDS_SHOWN);
  const more = reds.length - shown.length;
  const named = shown.map((n) => `    red: "${n}"`).join("\n");
  return `==> The AFK run's sync refused on ${reds.length} red${reds.length === 1 ? "" : "s"}.\n${named}${more > 0 ? `\n    +${more} more` : ""}`;
}

export function printRefusal({ branch, hostBranch, repair, mergeErr, reds = null, out = process.stderr }) {
  assert(typeof repair === "string" && repair.length > 0, `printRefusal hands the repair session ${JSON.stringify(repair)}; the refusal is the only thing that reaches a human when the sync stops`);
  assert(typeof out.write === "function", `printRefusal wrote the refusal to ${JSON.stringify(typeof out.write)}; on the boundary's path that is the run's own stderr`);
  const lines = [
    `==> The AFK run's end-of-run sync refused; commits are safe on staging.\n    staging branch: ${branch}`,
  ];
  if (reds && reds.length > 0) lines.push(redsLine(reds));
  lines.push("", ...repair.split("\n").map((l) => `    ${l}`));
  if (mergeErr && mergeErr.trim()) {
    lines.push("", "    git's real output (captured, not swallowed):", ...mergeErr.trimEnd().split("\n").map((l) => `    ${l}`));
  }
  lines.push(
    "",
    "    The runner never stashes, resets, or aborts on its own — the repair is yours.",
    "    To land this run's work once the tree is repaired:",
    `        git merge --ff-only ${branch}`,
    `    Then remove the staging branch — only after the merge has landed:`,
    `        git branch -d ${branch}`,
    `    The run-end report attributes only what reached ${hostBranch}; the rest stays on ${branch}.`,
    "",
  );
  out.write(lines.join("\n"));
}

export function nonFfRepair(hostBranch, branch = STAGING_BRANCH) {
  assert(typeof hostBranch === "string" && hostBranch.length > 0, `nonFfRepair tells the repair session which branch moved under the run (${JSON.stringify(hostBranch)}); the runner never rewrites it`);
  assert(typeof branch === "string" && branch.length > 0, `nonFfRepair points the repair session at ${JSON.stringify(branch)} for the commits that are safe while the merge is unresolved`);
  return (
    `main moved during the run — the merge is not a fast-forward. The boundary's own gated rebase could not take the divergence either, ` +
    `so compare the two sides (\`git log --oneline ${hostBranch}..${branch}\` vs \`git log --oneline ${branch}..${hostBranch}\`), ` +
    `then merge by hand; the runner never force-merges and never rewrites ${hostBranch}'s history.`
  );
}
