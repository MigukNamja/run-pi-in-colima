import assert from "node:assert/strict";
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
const partOf = (n) => {
  assert(Number.isInteger(n), `partOf builds the "Part of #" marker for umbrella #${JSON.stringify(n)}, which is not an issue number, so no child would match it`);
  assert(n > 0, `partOf built the marker for umbrella #${n}, and an issue number that is not positive names no umbrella ticket`);
  return new RegExp(`^Part of #${n}(?!\\d)`);
};

const normalise = (c) => {
  assert(typeof c === "object", `normalise reads a tracker row as ${typeof c}; only a row carries the number, state and body a child's verdict is judged on`);
  assert(c.number === undefined || Number.isFinite(Number(c.number)), `normalise read the child's ticket number as ${JSON.stringify(c.number)}, which is not an issue number`);
  return {
  number: Number(c.number),
  state: String(c.state ?? "").toUpperCase(),
  reason: String(c.stateReason ?? c.state_reason ?? "").toUpperCase(),
  closedAt: c.closedAt ?? c.closed_at ?? null,
  title: String(c.title ?? ""),
  body: String(c.body ?? ""),
  };
};

async function subIssues(gh, n) {
  assert(Number.isInteger(n), `subIssues lists the children GitHub links to umbrella #${JSON.stringify(n)}, which is not an issue number`);
  assert(typeof gh === "function", `subIssues asks the tracker through ${JSON.stringify(typeof gh)} for the umbrella's sub-issues`);
  const rows = JSON.parse(await gh(["api", `repos/{owner}/{repo}/issues/${n}/sub_issues?per_page=${PAGE}`]));
  if (!Array.isArray(rows) || rows.length >= PAGE) throw new Error(`the sub-issue list for #${n} is not a complete array`);
  return rows.map(normalise);
}

async function reverseLinked(gh, n) {
  assert(Number.isInteger(n), `reverseLinked searches for tickets declaring "Part of #${JSON.stringify(n)}" in their body, which is not an issue number`);
  assert(typeof gh === "function", `reverseLinked asks the tracker through ${JSON.stringify(typeof gh)} for the links the sub-issue list misses`);
  const fields = "number,title,body,state,stateReason,closedAt";
  const rows = JSON.parse(await gh(["issue", "list", "--state", "all", "--search", `"Part of #${n}" in:body`, "--limit", String(PAGE + 1), "--json", fields]));
  if (!Array.isArray(rows) || rows.length > PAGE) throw new Error(`the Part-of search for #${n} failed or was truncated`);
  return rows.map(normalise).filter((c) => c.number !== n && partOf(n).test(String(c.body ?? "").split(/\r?\n/, 1)[0]));
}

export async function collectUmbrellaChildren(gh, n) {
  assert(Number.isInteger(n), `collectUmbrellaChildren collects the children of umbrella #${JSON.stringify(n)} from both the sub-issue link and the body marker`);
  assert(typeof gh === "function", `collectUmbrellaChildren asks the tracker through ${JSON.stringify(typeof gh)} twice over, so a child linked only one way is still found`);
  const merged = new Map();
  for (const c of [...(await subIssues(gh, n)), ...(await reverseLinked(gh, n))]) merged.set(c.number, { ...merged.get(c.number), ...c });
  return [...merged.values()].sort((a, b) => a.number - b.number);
}

export function stepGap(children) {
  assert(Array.isArray(children), `stepGap looks for the step markers across the ${typeof children} children the umbrella was judged on`);
  assert(children.every((c) => typeof c.title === "string"), `stepGap reads every child's ${JSON.stringify(children.map((c) => c.title))} titles for a "(step n of m)" marker`);
  const marks = children.map((c) => (STEP.exec(c.title) ?? STEP.exec(String(c.body ?? "").split(/\r?\n/, 1)[0]))).filter(Boolean);
  if (marks.length === 0) return null;
  const totals = new Set(marks.map((m) => Number(m[2])));
  if (totals.size > 1) return `step markers disagree on the total (${[...totals].join(", ")})`;
  const have = new Set(marks.map((m) => Number(m[1])));
  const missing = Array.from({ length: [...totals][0] }, (_, i) => i + 1).filter((k) => !have.has(k));
  return missing.length > 0 ? `step ${missing.join(", ")} of ${[...totals][0]} not found among the children` : null;
}

function quickVerdict(child, landedSet) {
  assert(typeof child === "object", `quickVerdict judges the ${typeof child} a child came back as closed, not planned or completed`);
  assert(typeof landedSet.has === "function", `quickVerdict asks the ${typeof landedSet} of landed issue numbers whether this child's commit reached the host branch`);
  if (child.state !== "CLOSED") return false;
  if (WONT.has(child.reason)) return true;
  if (child.reason !== "COMPLETED") return false;
  return landedSet.has(child.number) ? true : null;
}

function settleNode(node) {
  assert(typeof node === "object", `settleNode settles the ${typeof node} a node of the child tree came back as`);
  assert(Array.isArray(node.kids), `settleNode settles a node whose ${typeof node.kids} children are already known`);
  node.verdict ??= node.kids.length > 0 && node.kids.every((k) => k.verdict === true);
}

async function childDone({ gh, landedSet, child }) {
  assert(typeof gh === "function", `childDone walks the ${JSON.stringify(child?.number)} child's own children through the tracker to find a landing`);
  assert(typeof landedSet.has === "function", `childDone asks the ${typeof landedSet} of landed issue numbers at every level it walks`);
  const root = { child, kids: [], verdict: quickVerdict(child, landedSet) };
  const levels = [[root]];
  for (let depth = 1; depth < MAX_DEPTH; depth++) {
    const pending = levels[depth - 1].filter((node) => node.verdict === null);
    const lists = await Promise.all(pending.map((node) => collectUmbrellaChildren(gh, node.child.number)));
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

const reasonText = (reason) => {
  assert(reason === undefined || reason === null || typeof reason === "string", `reasonText renders the state reason as ${typeof reason}; only text says how a child was closed`);
  assert(reason === undefined || reason === null || !reason.includes("\n"), `reasonText rendered a state reason carrying a line break, which is not one of the tracker's close states`);
  return reason ? reason.toLowerCase().replace("_", " ") : "unknown";
};

async function problemsOf({ gh, landedSet, children, body }) {
  assert(Array.isArray(children), `problemsOf judges every one of the ${typeof children} children the umbrella closed`);
  assert(typeof gh === "function", `problemsOf walks each completed child's tree through the tracker to find its landing`);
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
  assert(Number.isInteger(issue.number), `judgeUmbrella judges umbrella #${JSON.stringify(issue.number)}, which is not an issue number`);
  assert(typeof root === "string", `judgeUmbrella reads the landed commits of the tree under ${JSON.stringify(root)} to settle each child`);
  const children = await collectUmbrellaChildren(gh, issue.number);
  if (children.length === 0) return { kind: "none" };
  const open = children.filter((c) => c.state !== "CLOSED");
  if (open.length > 0) return { kind: "open", open, children };
  const problems = await problemsOf({ gh, landedSet: landedIssueNumbers(root), children, body: issue.body });
  return { kind: problems.length === 0 ? "done" : "unsure", problems, children };
}

function landing(root, n) {
  assert(typeof root === "string", `landing searches the host branch under ${JSON.stringify(root)} for the child's commit`);
  assert(Number.isInteger(n), `landing greps the log for child #${JSON.stringify(n)}'s commit, which is not an issue number`);
  let sha = "";
  try {
    sha = execFileSync("git", ["log", "-1", "--format=%h", "-E", `--grep=^#${n}:`, "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    sha = "";
  }
  return sha ? `commit \`${sha}\`` : "closed umbrella";
}

const childLine = (root, c) => {
  assert(typeof root === "string", `childLine reports child #${JSON.stringify(c?.number)}'s landing against the host branch under ${JSON.stringify(root)}`);
  assert(Number.isInteger(c.number), `childLine cites child #${JSON.stringify(c.number)} in the umbrella's closing evidence, which is not an issue number`);
  return `- #${c.number} closed ${c.closedAt ?? "(time unknown)"} — ${WONT.has(c.reason) ? `closed as ${c.reason.toLowerCase().replace("_", " ")}` : landing(root, c.number)}`;
};
export const numbers = (list) => {
  assert(Array.isArray(list), `numbers names the ${typeof list} children the umbrella's evidence cites`);
  assert(list.every((c) => Number.isInteger(c.number)), `numbers cited #${JSON.stringify(list.map((c) => c.number))} as the umbrella's children, which are not issue numbers`);
  return list.map((c) => `#${c.number}`).join(", ");
};

export const closeEvidence = (root, children, by) => {
  assert(typeof root === "string", `closeEvidence cites each child's landing on the host branch under ${JSON.stringify(root)}`);
  assert(Array.isArray(children), `closeEvidence is the evidence for closing the umbrella, and it is built from the ${typeof children} children that were judged`);
  return ["Every child of this umbrella ticket is done — closed as completed with its `#<n>:` commit on the host branch, or closed as not planned:", "", ...children.map((c) => childLine(root, c)), "", `(closed by ${by}: an umbrella has no commits of its own, so the evidence is each child's landing; \`do-not-close\` or \`hold\` withholds this)`].join("\n");
};

export const handOffBody = (lead, children, problems, tail = "Relabeled `ready-for-human` — close it or set `umbrella` again once settled.") => {
  assert(typeof lead === "string", `handOffBody tells the human ${JSON.stringify(lead).slice(0, 40)} why the umbrella was not closed`);
  assert(Array.isArray(problems), `handOffBody lists the ${typeof problems} problems found among the closed children, which is what a human has to settle`);
  return [`${lead}: ${problems.join("; ")}.`, "", `Children: ${numbers(children)}.`, "", tail].join("\n");
};

async function closeUmbrella({ gh, root, state, issue, n, children, errOut }) {
  assert(Number.isInteger(n), `closeUmbrella closes umbrella #${JSON.stringify(n)} on the evidence of its children, which is not an issue number`);
  assert(Array.isArray(children), `closeUmbrella closes on the ${typeof children} children every one of which was judged done`);
  const body = closeEvidence(root, children, "the launcher's pick");
  await gh(["issue", "close", String(n), "--comment", body]);
  settledAtPick({ state, errOut, n, title: issue.title, glyph: "✓", detail: "every child done" });
  errOut.write(`AFK queue: umbrella #${n} — every child done (${numbers(children)}) — closed at pick, no session started.\n`);
}

async function handOffUmbrella({ gh, state, issue, n, children, problems, errOut }) {
  assert(Number.isInteger(n), `handOffUmbrella relabels umbrella #${JSON.stringify(n)} for a human, which is not an issue number`);
  assert(Array.isArray(problems), `handOffUmbrella hands over the ${typeof problems} it could not settle on the closed children`);
  const num = String(n);
  const body = handOffBody("The AFK pick found this umbrella ticket with every child closed, but did not close it", children, problems);
  await gh(["issue", "edit", num, "--add-label", "ready-for-human", "--remove-label", "ready-for-agent"]);
  if ((issue.labels ?? []).some((l) => (l.name ?? l) === UMBRELLA_LABEL)) await gh(["issue", "edit", num, "--remove-label", UMBRELLA_LABEL]);
  await gh(["issue", "comment", num, "--body", body]);
  settledAtPick({ state, errOut, n, title: issue.title, glyph: "⏸", detail: `relabeled ready-for-human (${problems.join("; ")})` });
  errOut.write(`AFK queue: umbrella #${n} — children ${numbers(children)} closed but ${problems.join("; ")} — relabeled ready-for-human, not closed.\n`);
}

async function settle({ gh, root, state, issue, errOut }) {
  assert(typeof root === "string", `settle settles the umbrella's children against the landed commits of the tree under ${JSON.stringify(root)}`);
  assert(Number.isInteger(issue.number), `settle acts on umbrella #${JSON.stringify(issue.number)} at pick time, which is not an issue number`);
  const verdict = await judgeUmbrella({ gh, root, issue });
  const n = issue.number;
  if (verdict.kind === "none") return "pick";
  const skipBanner = (detail) => {
    assert(typeof detail === "string", `skipBanner skipped umbrella #${n} for the reason ${JSON.stringify(detail).slice(0, 40)}, which the banner has to name`);
    assert(typeof issue.title === "string", `skipBanner named the ticket it skipped as ${JSON.stringify(issue.title)}`);
    return settledAtPick({ state, errOut, n, title: issue.title, glyph: "⏸", detail });
  };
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
  assert(Number.isInteger(issue.number), `settleUmbrella settles umbrella #${JSON.stringify(issue.number)} once per invocation, which is not an issue number`);
  assert(typeof state === "object", `settleUmbrella remembers what it settled in the ${typeof state} the night carries`);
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
