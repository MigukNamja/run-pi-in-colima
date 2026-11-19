import { STAGING_BRANCH, git } from "./afksync-base.mjs";
import { land } from "./afksync-landing.mjs";

export function ticketRefsFromLog(log) {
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
  const head = `Reconcile ${branch} into ${hostBranch}`;
  const log = git(["log", "--reverse", "--format=%s", `${hostBranch}..${branch}`], root);
  const refs = ticketRefsFromLog(log);
  if (refs.length === 0) return `${head} (${commitCount} commit${commitCount === 1 ? "" : "s"})`;
  const { s, dropped } = boundedSubjectList(refs);
  return `${head}: ${s}${dropped ? " …" : ""}`;
}

export const MAX_REDS_SHOWN = 3;

export function failingTestsFrom(text) {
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
  return names;
}

export function redsLine(reds) {
  const shown = reds.slice(0, MAX_REDS_SHOWN);
  const more = reds.length - shown.length;
  const named = shown.map((n) => `    red: "${n}"`).join("\n");
  return `==> The AFK run's sync refused on ${reds.length} red${reds.length === 1 ? "" : "s"}.\n${named}${more > 0 ? `\n    +${more} more` : ""}`;
}

export function printRefusal({ branch, hostBranch, repair, mergeErr, reds = null, out = process.stderr }) {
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
  return (
    `main moved during the run — the merge is not a fast-forward. The boundary's own gated rebase could not take the divergence either, ` +
    `so compare the two sides (\`git log --oneline ${hostBranch}..${branch}\` vs \`git log --oneline ${branch}..${hostBranch}\`), ` +
    `then merge by hand; the runner never force-merges and never rewrites ${hostBranch}'s history.`
  );
}
