import { writeDeepRequired } from "./afksync.mjs";
import { orderedIssueNumbers, revListWithSubjects } from "./afkgit.mjs";
import { ghCloseOnMerge } from "./afkq-close.mjs";
import { ghIssueState } from "./afkq-gh.mjs";

export function summarySkip(state, summary) {
  summary.skipped++;
  state.pendingAbsorb = false;
  state.consecutiveFailures = 0;
  state.retryAttempts = 0;
  state.lastRejection = null;
}

export function landedVia(viaParam, boundaryVia) {
  if (viaParam === "reconcile" || viaParam === "rebase") return viaParam;
  return boundaryVia === "absorb" ? "absorb" : null;
}

export async function closeLandedTicket({ gh, state, out, errOut, head, commits, hostBranch, viaParam, rebaseFrom, n, imagePaths = [] }) {
  const issueState = await ghIssueState(gh, n);
  if (issueState == null) {
    errOut.write(`AFK queue: tracker state for #${n} unavailable — leaving it open for the push straggler check.\n`);
    return;
  }
  if (issueState !== "OPEN") return;
  const via = landedVia(viaParam, state.boundaryVia);
  if (await ghCloseOnMerge(gh, n, { head, commits, hostBranch, via, rebaseFrom, imagePaths })) {
    out.write(`AFK✔ #${n} closed on merge (${head.slice(0, 7)})\n`);
  } else {
    errOut.write(`AFK queue: closing #${n} failed — it stays open; the push straggler check closes it after the next landing.\n`);
  }
}

export async function closeLandedTickets({ gh, root, state, out, errOut, preMergeHead, head, hostBranch, via: viaParam, rebaseFrom, deepMinTickets, imagePaths = [] }) {
  if (!preMergeHead || !head || preMergeHead === head) return;
  const commits = revListWithSubjects(root, preMergeHead, head);
  for (const n of orderedIssueNumbers(commits)) {
    state.landed.add(n);
    await closeLandedTicket({ gh, state, out, errOut, head, commits, hostBranch, viaParam, rebaseFrom, n, imagePaths });
  }
  persistDeepRequired({ root, state, minTickets: deepMinTickets, errOut });
}

export function persistDeepRequired({ root, state, minTickets, errOut }) {
  if (state.landed.size < minTickets) return;
  try {
    writeDeepRequired(root, {
      requiredAt: new Date().toISOString(),
      landed: state.landed.size,
      minTickets,
      pending: [],
      source: "ticket close",
    });
  } catch (e) {
    errOut.write(`AFK queue: persisting the deepRequired marker failed (${e?.message ?? e}) — the boundary re-derives the deep requirement from the landed count, but a crash mid-test would not re-run the deep test.\n`);
  }
}
