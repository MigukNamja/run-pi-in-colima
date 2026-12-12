import { STAGING_BRANCH, writeDeepRequired } from "../afksync.mjs";
import { gitOut, orderedIssueNumbers, revListWithSubjects, stagingAhead } from "../afkgit.mjs";
import { ghCloseOnMerge } from "./afkq-close.mjs";
import { ghIssueState } from "./afkq-gh.mjs";
import { settleParentsOf } from "./afkq-parents.mjs";
import { closedByLauncher, settledAtPick } from "./afkq-banner.mjs";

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

async function settleParentsSoftly({ gh, root, n, errOut }) {
  if (!root) return;
  try {
    await settleParentsOf({ gh, root, n, errOut });
  } catch (e) {
    errOut.write(`AFK queue: settling the umbrella parents of #${n} failed (${e?.message ?? e}) — the pick sweep retries.\n`);
  }
}

export async function closeLandedTicket({ gh, root, state, out, errOut, head, commits, hostBranch, viaParam, rebaseFrom, n, imagePaths = [] }) {
  const issueState = await ghIssueState(gh, n);
  if (issueState == null) {
    errOut.write(`AFK queue: tracker state for #${n} unavailable — leaving it open for the push straggler check.\n`);
    return;
  }
  if (issueState !== "OPEN") return;
  const via = landedVia(viaParam, state.boundaryVia);
  if (await ghCloseOnMerge(gh, n, { head, commits, hostBranch, via, rebaseFrom, imagePaths })) {
    closedByLauncher({ state, n });
    out.write(`AFK✔ #${n} closed on merge (${head.slice(0, 7)})\n`);
    await settleParentsSoftly({ gh, root, n, errOut });
  } else {
    errOut.write(`AFK queue: closing #${n} failed — it stays open; the push straggler check closes it after the next landing.\n`);
  }
}

export async function closeLandedTickets({ gh, root, state, out, errOut, preMergeHead, head, hostBranch, via: viaParam, rebaseFrom, deepMinTickets, imagePaths = [] }) {
  if (!preMergeHead || !head || preMergeHead === head) return;
  const commits = revListWithSubjects(root, preMergeHead, head);
  for (const n of orderedIssueNumbers(commits)) {
    state.landed.add(n);
    state.runLanded.add(n);
    await closeLandedTicket({ gh, root, state, out, errOut, head, commits, hostBranch, viaParam, rebaseFrom, n, imagePaths });
  }
  persistDeepRequired({ root, state, minTickets: deepMinTickets, errOut });
}

export function persistDeepRequired({ root, state, minTickets, errOut }) {
  if (state.runLanded.size < minTickets) return;
  try {
    writeDeepRequired(root, {
      requiredAt: new Date().toISOString(),
      landed: state.runLanded.size,
      minTickets,
      pending: [],
      source: "ticket close",
    });
  } catch (e) {
    errOut.write(`AFK queue: persisting the deepRequired marker failed (${e?.message ?? e}) — the boundary re-derives the deep requirement from the landed count, but a crash mid-test would not re-run the deep test.\n`);
  }
}

const HOLD_LABELS = ["do-not-close", "hold"];
const labelNames = (labels) => (labels ?? []).map((l) => l.name ?? l);

const SHA_LENGTH = 40;

function commitsFor(root, range, subjectPattern) {
  const out = gitOut(["log", "--format=%H %s", `--grep=${subjectPattern.source}`, "--extended-regexp", range], root);
  const rows = out ? out.split("\n").map((l) => ({ short: l.slice(0, 7), subject: l.slice(SHA_LENGTH + 1) })) : [];
  return rows.filter((c) => subjectPattern.test(c.subject));
}

function ambiguity({ root, n, comments }) {
  if (commitsFor(root, "HEAD", new RegExp(`^Revert "#${n}:`)).length > 0) return "a commit reverting it is on main";
  if (stagingAhead(root).count > 0 && commitsFor(root, `HEAD..${STAGING_BRANCH}`, new RegExp(`^#${n}:`)).length > 0) return `more #${n}: commits sit on ${STAGING_BRANCH}, not on main`;
  const bodies = (comments ?? []).map((c) => String(c.body ?? ""));
  const newestReview = bodies.map((b) => /^review:\s*(\S+)/im.exec(b)?.[1]).filter(Boolean).at(-1);
  if (newestReview !== undefined && /^unavailable/i.test(newestReview)) return "an agent note records `review: unavailable`";
  if (bodies.some((b) => /^Why:/m.test(b) && /^Next steps:/m.test(b))) return "an agent note records a blocked status";
  return null;
}

const shaList = (commits) => commits.map((c) => c.short).join(", ");

function settledBody(lead, commits, tail) {
  return [lead, "", "Commits on main:", ...commits.map((c) => `- \`${c.short}\` ${c.subject}`), "", tail].join("\n");
}

async function handOff({ gh, state, title, n, commits, why, errOut, summary }) {
  const lead = `The AFK pick found this ticket \`ready-for-agent\` with its commits already on main, but did not close it: ${why}.`;
  await gh(["issue", "edit", String(n), "--add-label", "ready-for-human", "--remove-label", "ready-for-agent"]);
  await gh(["issue", "comment", String(n), "--body", settledBody(lead, commits, "Relabeled `ready-for-human` — close it or set `ready-for-agent` again once the evidence is settled.")]);
  summary.skipped++;
  settledAtPick({ state, errOut, n, title, glyph: "⏸", detail: `relabeled ready-for-human (${why})` });
  errOut.write(`AFK queue: #${n} already has commits on main (${shaList(commits)}) but ${why} — relabeled ready-for-human, not closed.\n`);
}

async function closeAtPick({ gh, root, state, title, n, commits, errOut, summary }) {
  const lead = `Landed on main before this run's pick — the launcher found this ticket still open and \`ready-for-agent\` with its newest \`#${n}:\` commit on \`main\`.`;
  await gh(["issue", "close", String(n), "--comment", settledBody(lead, commits, "(closed by the launcher's pick, derived from the `#N:` commit subjects on main — the run itself never closes tickets)")]);
  summary.skipped++;
  settledAtPick({ state, errOut, n, title, glyph: "✓", detail: "already landed, closed at pick" });
  errOut.write(`AFK queue: #${n} already landed on main (${shaList(commits)}) — closed at pick, no session started.\n`);
  await settleParentsSoftly({ gh, root, n, errOut });
}

export async function settleLandedTicket({ gh, root, state, summary, errOut, n }) {
  state.settledLanded ??= new Set();
  if (state.settledLanded.has(n)) return;
  state.settledLanded.add(n);
  try {
    const view = JSON.parse(await gh(["issue", "view", String(n), "--json", "state,labels,comments,title"]));
    if (view.state !== "OPEN" || labelNames(view.labels).some((l) => HOLD_LABELS.includes(l))) return;
    const commits = commitsFor(root, "HEAD", new RegExp(`^#${n}:`));
    if (commits.length === 0) return;
    const why = ambiguity({ root, n, comments: view.comments });
    await (why === null ? closeAtPick({ gh, root, state, title: view.title, n, commits, errOut, summary }) : handOff({ gh, state, title: view.title, n, commits, why, errOut, summary }));
  } catch (e) {
    errOut.write(`AFK queue: settling landed #${n} failed (${e?.message ?? e}) — it stays open for the push straggler check.\n`);
  }
}
