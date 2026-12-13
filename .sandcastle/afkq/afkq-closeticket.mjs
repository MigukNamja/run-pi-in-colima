import assert from "node:assert/strict";
import { STAGING_BRANCH, writeDeepRequired } from "../afksync.mjs";
import { gitOut, orderedIssueNumbers, revListWithSubjects, stagingAhead } from "../afkgit.mjs";
import { ghCloseOnMerge } from "./afkq-close.mjs";
import { ghIssueState } from "./afkq-gh.mjs";
import { settleParentsOf } from "./afkq-parents.mjs";
import { closedByLauncher, settledAtPick } from "./afkq-banner.mjs";

export function summarySkip(state, summary) {
  assert(typeof summary === "object" && summary !== null, `summarySkip moves the skipped ticket onto the run's counter, which arrived as ${typeof summary}`);
  summary.skipped++;
  state.pendingAbsorb = false;
  state.consecutiveFailures = 0;
  state.retryAttempts = 0;
  state.lastRejection = null;
  assert(state.consecutiveFailures === 0 && state.pendingAbsorb === false, `a skip ends the run's failure streak and drops the pending absorb; a streak left standing would stop the night on work that landed`);
}

export function landedVia(viaParam, boundaryVia) {
  assert(viaParam === undefined || typeof viaParam === "string", `landedVia names how the work landed (${JSON.stringify(viaParam)}), which the caller passes through from the boundary`);
  const via = viaParam === "reconcile" || viaParam === "rebase" ? viaParam : boundaryVia === "absorb" ? "absorb" : null;
  assert(via === null || via === "reconcile" || via === "rebase" || via === "absorb", `landedVia told the close the work landed by ${JSON.stringify(via)}, and the close comment only ever spells those four`);
  return via;
}

async function settleParentsSoftly({ gh, root, n, errOut }) {
  assert(Number.isInteger(n) && n > 0, `settleParentsSoftly settles the umbrella parents of #${n}, and a ticket number is a whole positive number`);
  assert(root === undefined || typeof root === "string", `settleParentsSoftly settles parents under ${JSON.stringify(root)}; a landing with no root settles none`);
  if (!root) return;
  try {
    await settleParentsOf({ gh, root, n, errOut });
  } catch (e) {
    errOut.write(`AFK queue: settling the umbrella parents of #${n} failed (${e?.message ?? e}) — the pick sweep retries.\n`);
  }
}

export async function closeLandedTicket({ gh, root, state, out, errOut, head, commits, hostBranch, viaParam, rebaseFrom, n, imagePaths = [] }) {
  assert(Number.isInteger(n) && n > 0, `closeLandedTicket closes #${n} on the merge that landed it`);
  assert(typeof head === "string" && head.length > 0, `closeLandedTicket closes #${n} at the merge head ${JSON.stringify(head)}; without it the close comment names no commit`);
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
  assert(typeof head === "string" && head.length > 0, `closeLandedTickets closes what the merge from ${JSON.stringify(preMergeHead)} to ${JSON.stringify(head)} landed`);
  const commits = revListWithSubjects(root, preMergeHead, head);
  assert(Array.isArray(commits), `closeLandedTickets reads the commits between ${preMergeHead} and ${head} as a list, and git answered ${typeof commits}`);
  for (const n of orderedIssueNumbers(commits)) {
    state.landed.add(n);
    state.runLanded.add(n);
    await closeLandedTicket({ gh, root, state, out, errOut, head, commits, hostBranch, viaParam, rebaseFrom, n, imagePaths });
  }
  persistDeepRequired({ root, state, minTickets: deepMinTickets, errOut });
}

export function persistDeepRequired({ root, state, minTickets, errOut }) {
  assert(Number.isInteger(minTickets) && minTickets > 0, `persistDeepRequired marks the tree for the deep test once ${minTickets} ticket(s) have landed, and the count is the launcher's own whole number`);
  assert(state.runLanded instanceof Set, `persistDeepRequired counts ${state.runLanded?.size} landed ticket(s) off the run's set, and anything else has no .size to compare against the mark`);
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
const labelNames = (labels) => {
  assert(labels === undefined || Array.isArray(labels), `labelNames reads the issue's labels off ${JSON.stringify(labels)}; the tracker answers a list or nothing`);
  const names = (labels ?? []).map((l) => l.name ?? l);
  assert(names.every((name) => typeof name === "string"), `labelNames mapped the issue's labels to ${JSON.stringify(names)}, and a hold check compares each against a word`);
  return names;
};

const SHA_LENGTH = 40;

function commitsFor(root, range, subjectPattern) {
  assert(subjectPattern instanceof RegExp, `commitsFor greps ${range} for ${subjectPattern?.source} with git's own matcher first, so the pattern has to be one git can take`);
  assert(typeof range === "string" && range.length > 0, `commitsFor greps ${JSON.stringify(range)} for the commits carrying ${subjectPattern.source}`);
  const out = gitOut(["log", "--format=%H %s", `--grep=${subjectPattern.source}`, "--extended-regexp", range], root);
  const rows = out ? out.split("\n").map((l) => ({ short: l.slice(0, 7), subject: l.slice(SHA_LENGTH + 1) })) : [];
  return rows.filter((c) => subjectPattern.test(c.subject));
}

function ambiguity({ root, n, comments }) {
  assert(Number.isInteger(n), `ambiguity asks whether the landing of #${n} is unambiguous, and a ticket number arrived as ${typeof n}`);
  assert(Array.isArray(comments), `ambiguity reads the agent's notes as a list and got ${JSON.stringify(comments)}`);
  if (commitsFor(root, "HEAD", new RegExp(`^Revert "#${n}:`)).length > 0) return "a commit reverting it is on main";
  if (stagingAhead(root).count > 0 && commitsFor(root, `HEAD..${STAGING_BRANCH}`, new RegExp(`^#${n}:`)).length > 0) return `more #${n}: commits sit on ${STAGING_BRANCH}, not on main`;
  const bodies = (comments ?? []).map((c) => String(c.body ?? ""));
  const newestReview = bodies.map((b) => /^review:\s*(\S+)/im.exec(b)?.[1]).filter(Boolean).at(-1);
  if (newestReview !== undefined && /^unavailable/i.test(newestReview)) return "an agent note records `review: unavailable`";
  if (bodies.some((b) => /^Why:/m.test(b) && /^Next steps:/m.test(b))) return "an agent note records a blocked status";
  return null;
}

const shaList = (commits) => {
  assert(Array.isArray(commits), `shaList prints the commits ${JSON.stringify(commits)} that landed the ticket, and they arrive as a list`);
  const list = commits.map((c) => c.short).join(", ");
  assert(list.length > 0 || commits.length === 0, `shaList printed ${JSON.stringify(list)} for ${JSON.stringify(commits.map((c) => c.short))}; a commit whose short sha is empty puts a hole in the console line`);
  return list;
};

function settledBody(lead, commits, tail) {
  assert(typeof lead === "string" && lead.length > 0, `the ticket's body opens with ${JSON.stringify(lead)}, which is what the launcher found`);
  assert(commits.every((c) => typeof c.short === "string"), `the ticket's body lists ${JSON.stringify(commits.map((c) => c.short))} as the commits on main, and each needs the short sha the body prints`);
  return [lead, "", "Commits on main:", ...commits.map((c) => `- \`${c.short}\` ${c.subject}`), "", tail].join("\n");
}

async function handOff({ gh, state, title, n, commits, why, errOut, summary }) {
  assert(typeof why === "string" && why.length > 0, `handOff relabels #${n} ready-for-human because ${why}, and the ticket is told the reason it was not closed`);
  assert(typeof title === "string" && title.length > 0, `handOff's banner names ${JSON.stringify(title)} beside the relabel it made`);
  const lead = `The AFK pick found this ticket \`ready-for-agent\` with its commits already on main, but did not close it: ${why}.`;
  await gh(["issue", "edit", String(n), "--add-label", "ready-for-human", "--remove-label", "ready-for-agent"]);
  await gh(["issue", "comment", String(n), "--body", settledBody(lead, commits, "Relabeled `ready-for-human` — close it or set `ready-for-agent` again once the evidence is settled.")]);
  summary.skipped++;
  settledAtPick({ state, errOut, n, title, glyph: "⏸", detail: `relabeled ready-for-human (${why})` });
  errOut.write(`AFK queue: #${n} already has commits on main (${shaList(commits)}) but ${why} — relabeled ready-for-human, not closed.\n`);
}

async function closeAtPick({ gh, root, state, title, n, commits, errOut, summary }) {
  assert(Number.isInteger(n) && n > 0, `closeAtPick closes #${n} at the pick, before any session starts`);
  assert(typeof title === "string" && title.length > 0, `closeAtPick's banner names ${JSON.stringify(title)} beside the close it made`);
  const lead = `Landed on main before this run's pick — the launcher found this ticket still open and \`ready-for-agent\` with its newest \`#${n}:\` commit on \`main\`.`;
  await gh(["issue", "close", String(n), "--comment", settledBody(lead, commits, "(closed by the launcher's pick, derived from the `#N:` commit subjects on main — the run itself never closes tickets)")]);
  summary.skipped++;
  settledAtPick({ state, errOut, n, title, glyph: "✓", detail: "already landed, closed at pick" });
  errOut.write(`AFK queue: #${n} already landed on main (${shaList(commits)}) — closed at pick, no session started.\n`);
  await settleParentsSoftly({ gh, root, n, errOut });
}

export async function settleLandedTicket({ gh, root, state, summary, errOut, n }) {
  assert(Number.isInteger(n) && n > 0, `settleLandedTicket settles the already-landed #${n}, once and only once per run`);
  assert(state.settledLanded === undefined || state.settledLanded instanceof Set, `settleLandedTicket settles #${n} once, and its settled set arrived as ${typeof state.settledLanded} rather than a set`);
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
