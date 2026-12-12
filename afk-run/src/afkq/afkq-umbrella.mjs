import { execFileSync } from "node:child_process";
import { landedIssueNumbers } from "./afkq-setup.mjs";
import { settledAtPick } from "./afkq-banner.mjs";

export const UMBRELLA_LABEL = "umbrella";
export const HOLD_LABELS = ["do-not-close", "hold"];
const PAGE = 100;
export const MAX_DEPTH = 3;
const WONT = new Set(["NOT_PLANNED", "DUPLICATE"]);
const STEP = /\(step (\d+) of (\d+)\)/i;
const UNCHECKED = /^\s*[-*]\s+\[ \]/m;
const firstLine = (body) => String(body ?? "").split(/\r?\n/, 1)[0];
const partOf = (n) => new RegExp(`^Part of #${n}(?!\\d)`);

const normalise = (c) => ({
  number: Number(c.number),
  state: String(c.state ?? "").toUpperCase(),
  reason: String(c.stateReason ?? c.state_reason ?? "").toUpperCase(),
  closedAt: c.closedAt ?? c.closed_at ?? null,
  title: String(c.title ?? ""),
  body: String(c.body ?? ""),
});

async function subIssues(gh, n) {
  const rows = JSON.parse(await gh(["api", `repos/{owner}/{repo}/issues/${n}/sub_issues?per_page=${PAGE}`]));
  if (!Array.isArray(rows) || rows.length >= PAGE) throw new Error(`the sub-issue list for #${n} is not a complete array`);
  return rows.map(normalise);
}

async function reverseLinked(gh, n) {
  const fields = "number,title,body,state,stateReason,closedAt";
  const rows = JSON.parse(await gh(["issue", "list", "--state", "all", "--search", `"Part of #${n}" in:body`, "--limit", String(PAGE + 1), "--json", fields]));
  if (!Array.isArray(rows) || rows.length > PAGE) throw new Error(`the Part-of search for #${n} failed or was truncated`);
  return rows.map(normalise).filter((c) => c.number !== n && partOf(n).test(firstLine(c.body)));
}

export async function childrenOf(gh, n) {
  const merged = new Map();
  for (const c of [...(await subIssues(gh, n)), ...(await reverseLinked(gh, n))]) merged.set(c.number, { ...merged.get(c.number), ...c });
  return [...merged.values()].sort((a, b) => a.number - b.number);
}

export function stepGap(children) {
  const marks = children.map((c) => (STEP.exec(c.title) ?? STEP.exec(firstLine(c.body)))).filter(Boolean);
  if (marks.length === 0) return null;
  const totals = new Set(marks.map((m) => Number(m[2])));
  if (totals.size > 1) return `step markers disagree on the total (${[...totals].join(", ")})`;
  const have = new Set(marks.map((m) => Number(m[1])));
  const missing = Array.from({ length: [...totals][0] }, (_, i) => i + 1).filter((k) => !have.has(k));
  return missing.length > 0 ? `step ${missing.join(", ")} of ${[...totals][0]} not found among the children` : null;
}

function quickVerdict(child, landedSet) {
  if (child.state !== "CLOSED") return false;
  if (WONT.has(child.reason)) return true;
  if (child.reason !== "COMPLETED") return false;
  return landedSet.has(child.number) ? true : null;
}

function settleNode(node) {
  node.verdict ??= node.kids.length > 0 && node.kids.every((k) => k.verdict === true);
}

async function childDone({ gh, landedSet, child }) {
  const root = { child, kids: [], verdict: quickVerdict(child, landedSet) };
  const levels = [[root]];
  for (let depth = 1; depth < MAX_DEPTH; depth++) {
    const pending = levels[depth - 1].filter((node) => node.verdict === null);
    const lists = await Promise.all(pending.map((node) => childrenOf(gh, node.child.number)));
    const next = [];
    pending.forEach((node, i) => {
      node.kids = lists[i].map((g) => ({ child: g, kids: [], verdict: quickVerdict(g, landedSet) }));
      next.push(...node.kids);
    });
    levels.push(next);
  }
  for (const level of levels.reverse()) {
    level.forEach(settleNode);
  }
  return root.verdict;
}

const reasonText = (reason) => (reason ? reason.toLowerCase().replace("_", " ") : "unknown");

async function problemsOf({ gh, landedSet, children, body }) {
  const found = [];
  for (const c of children) {
    if (WONT.has(c.reason)) continue;
    if (c.reason !== "COMPLETED") found.push(`#${c.number} is closed as ${reasonText(c.reason)}, not completed`);
    else if (!(await childDone({ gh, landedSet, child: c }))) found.push(`#${c.number} has no \`#${c.number}:\` commit on the host branch`);
  }
  const gap = stepGap(children);
  if (gap) found.push(gap);
  if (UNCHECKED.test(body ?? "")) found.push("the umbrella body has an unchecked `- [ ]` item");
  return found;
}

export async function judgeUmbrella({ gh, root, issue }) {
  const children = await childrenOf(gh, issue.number);
  if (children.length === 0) return { kind: "none" };
  const open = children.filter((c) => c.state !== "CLOSED");
  if (open.length > 0) return { kind: "open", open, children };
  const problems = await problemsOf({ gh, landedSet: landedIssueNumbers(root), children, body: issue.body });
  return { kind: problems.length === 0 ? "done" : "unsure", problems, children };
}

function landing(root, n) {
  let sha = "";
  try {
    sha = execFileSync("git", ["log", "-1", "--format=%h", "-E", `--grep=^#${n}:`, "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    sha = "";
  }
  return sha ? `commit \`${sha}\`` : "closed umbrella";
}

const childLine = (root) => (c) => `- #${c.number} closed ${c.closedAt ?? "(time unknown)"} — ${WONT.has(c.reason) ? `closed as ${c.reason.toLowerCase().replace("_", " ")}` : landing(root, c.number)}`;
export const numbers = (list) => list.map((c) => `#${c.number}`).join(", ");

export const closeEvidence = (root, children, by) => ["Every child of this umbrella ticket is done — closed as completed with its `#<n>:` commit on the host branch, or closed as not planned:", "", ...children.map(childLine(root)), "", `(closed by ${by}: an umbrella has no commits of its own, so the evidence is each child's landing; \`do-not-close\` or \`hold\` withholds this)`].join("\n");

export const handOffBody = (lead, children, problems, tail = "Relabeled `ready-for-human` — close it or set `umbrella` again once settled.") => [`${lead}: ${problems.join("; ")}.`, "", `Children: ${numbers(children)}.`, "", tail].join("\n");

async function closeUmbrella({ gh, root, state, issue, n, children, errOut }) {
  const body = closeEvidence(root, children, "the launcher's pick");
  await gh(["issue", "close", String(n), "--comment", body]);
  settledAtPick({ state, errOut, n, title: issue.title, glyph: "✓", detail: "every child done" });
  errOut.write(`AFK queue: umbrella #${n} — every child done (${numbers(children)}) — closed at pick, no session started.\n`);
}

async function handOffUmbrella({ gh, state, issue, n, children, problems, errOut }) {
  const num = String(n);
  const body = handOffBody("The AFK pick found this umbrella ticket with every child closed, but did not close it", children, problems);
  await gh(["issue", "edit", num, "--add-label", "ready-for-human", "--remove-label", "ready-for-agent"]);
  if ((issue.labels ?? []).some((l) => (l.name ?? l) === UMBRELLA_LABEL)) await gh(["issue", "edit", num, "--remove-label", UMBRELLA_LABEL]);
  await gh(["issue", "comment", num, "--body", body]);
  settledAtPick({ state, errOut, n, title: issue.title, glyph: "⏸", detail: `relabeled ready-for-human (${problems.join("; ")})` });
  errOut.write(`AFK queue: umbrella #${n} — children ${numbers(children)} closed but ${problems.join("; ")} — relabeled ready-for-human, not closed.\n`);
}

async function settle({ gh, root, state, issue, errOut }) {
  const verdict = await judgeUmbrella({ gh, root, issue });
  const n = issue.number;
  if (verdict.kind === "none") return "pick";
  const skipBanner = (detail) => settledAtPick({ state, errOut, n, title: issue.title, glyph: "⏸", detail });
  if (verdict.kind === "open") {
    skipBanner(`skipped, open children ${numbers(verdict.open)}`);
    errOut.write(`AFK queue: umbrella #${n} skipped — open children ${numbers(verdict.open)}; the children are the work, no session started.\n`);
  } else if ((JSON.parse(await gh(["issue", "view", String(n), "--json", "labels"])).labels ?? []).some((l) => HOLD_LABELS.includes(l.name ?? l))) {
    skipBanner("skipped, a do-not-close or hold label withholds the close");
    errOut.write(`AFK queue: umbrella #${n} skipped — every child is done but a do-not-close or hold label withholds the close.\n`);
  }
  else if (verdict.kind === "done") await closeUmbrella({ gh, root, state, issue, n, children: verdict.children, errOut });
  else await handOffUmbrella({ gh, state, issue, n, children: verdict.children, problems: verdict.problems, errOut });
  return "skip";
}

export async function settleUmbrella({ gh, root, state, summary, errOut, issue }) {
  const seen = (state.settledUmbrellas ??= new Map());
  if (seen.has(issue.number)) return seen.get(issue.number);
  try {
    const outcome = await settle({ gh, root, state, issue, errOut });
    seen.set(issue.number, outcome);
    if (outcome === "skip") summary.skipped++;
    return outcome;
  } catch (e) {
    errOut.write(`AFK queue: umbrella check for #${issue.number} failed (${e?.message ?? e}) — the settle stopped partway, so the ticket may carry some of its labels or its note; check it before the next pick.\n`);
    seen.set(issue.number, "skip");
    return "skip";
  }
}
