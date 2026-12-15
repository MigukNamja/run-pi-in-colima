import assert from "node:assert/strict";
import { HOLD_LABELS, MAX_DEPTH, UMBRELLA_LABEL, collectUmbrellaChildren, judgeUmbrella, closeEvidence, handOffBody } from "./afkq-umbrella.mjs";

const PART_OF = /^Part of #(\d+)(?!\d)(.*)$/;
const names = (labels) => {
  assert(Array.isArray(labels) || labels === undefined || labels === null, `names reads the ${typeof labels} labels off the issue view that held() and settleStep ask about a hold label and the umbrella label`);
  const found = (labels ?? []).map((l) => l.name ?? l);
  assert(found.every((l) => typeof l === "string"), `names handed ${JSON.stringify(found)} back as label names, and both callers compare against them by string — an entry that is not a name reads as neither a hold label nor the umbrella label, so a held umbrella would be closed`);
  return found;
};

function fromFirstLine(body) {
  assert(typeof body === "string" || body === undefined || body === null, `fromFirstLine reads the ${typeof body} issue body's first line for the "Part of #N" marker, and anything else would leave the child looking unlinked`);
  const line = String(body ?? "").split(/\r?\n/, 1)[0];
  const m = PART_OF.exec(line);
  if (m) {
    assert(Number.isInteger(Number(m[1])) && Number(m[1]) > 0, `fromFirstLine read the child's first line as a link to umbrella #${m[1]}, and settleStep walks that number as the next umbrella to settle — a number no issue owns would settle a ticket that is no umbrella`);
    return /#\d+/.test(m[2]) ? { malformed: `first line names more than one parent (${line})` } : { parent: Number(m[1]) };
  }
  return /^part of\b/i.test(line) ? { malformed: `first line is not \`Part of #N\` (${line})` } : {};
}

async function fromSubIssues(gh, n) {
  assert(Number.isInteger(n), `fromSubIssues asks the tracker which parent GitHub links under #${JSON.stringify(n)}, which is not an issue number`);
  assert(typeof gh === "function", `fromSubIssues asks the tracker through ${JSON.stringify(typeof gh)} for the linked parent; a gh that cannot answer throws into the catch below, which reads as no parent at all`);
  try {
    const row = JSON.parse(await gh(["api", `repos/{owner}/{repo}/issues/${n}/parent`]));
    return Number.isInteger(row?.number) ? row.number : null;
  } catch {
    return null;
  }
}

export async function parentOf(gh, n, log = () => {}) {
  assert(Number.isInteger(n), `parentOf resolves the parent of #${JSON.stringify(n)}, which is not an issue number`);
  assert(typeof gh === "function", `parentOf reads the child's body and its linked parent through ${JSON.stringify(typeof gh)}; it cannot`);
  const view = JSON.parse(await gh(["issue", "view", String(n), "--json", "body"]));
  const line = fromFirstLine(view.body);
  const sub = await fromSubIssues(gh, n);
  const unlinked = (why) => {
    assert(typeof why === "string" && why.length > 0, `the walk stops at #${n} and the operator is told why — ${JSON.stringify(why)} — and a blank reason is a stop with nothing to act on`);
    assert(typeof log === "function", `unlinked reports the stop at #${n} through ${JSON.stringify(typeof log)}, and a child the walk skipped over in silence looks the same as one it settled`);
    log(`#${n} treated as unlinked — ${why}`);
    return null;
  };
  if (line.malformed) return unlinked(line.malformed);
  if (line.parent && sub && sub !== line.parent) return unlinked(`Part of #${line.parent} but sub-issue parent #${sub}`);
  const parent = line.parent ?? sub;
  assert(parent === null || Number.isInteger(parent), `parentOf resolved #${n}'s parent as ${JSON.stringify(parent)}, and settleStep reads that value straight back as the next umbrella to settle`);
  return parent;
}

const readIssue = async (gh, n) => {
  assert(Number.isInteger(n), `readIssue fetches issue #${JSON.stringify(n)} — state, labels, body and title — which is not an issue number`);
  assert(typeof gh === "function", `readIssue fetches the issue through ${JSON.stringify(typeof gh)}, and closeParent, reopenParent and settleStep all branch on what comes back`);
  return JSON.parse(await gh(["issue", "view", String(n), "--json", "state,labels,body,title"]));
};

const held = (view) => {
  assert(typeof view === "object" && view !== null, `held reads the hold labels off the issue view that closeParent and settleStep just fetched, which arrived as ${typeof view}`);
  assert(Array.isArray(view.labels) || view.labels === undefined, `held read the tracker's labels as ${JSON.stringify(view.labels)}; a labels field that is not a list reads as no hold label, so a do-not-close umbrella would be closed`);
  return names(view.labels).some((l) => HOLD_LABELS.includes(l));
};

async function closeParent({ gh, root, parent, children, log }) {
  assert(Number.isInteger(parent), `closeParent closes umbrella #${JSON.stringify(parent)} once its last child is done, which is not an issue number`);
  assert(Array.isArray(children), `closeParent posts the ${typeof children} children as the closing evidence, and closeEvidence cites each one's landing on the host branch by number`);
  const fresh = await readIssue(gh, parent);
  if (fresh.state !== "OPEN" || held(fresh)) return false;
  await gh(["issue", "close", String(parent), "--comment", closeEvidence(root, children, "the child-closure check")]);
  log(`umbrella #${parent} closed — every child done`);
  return true;
}

async function handOff({ gh, parent, verdict, log }) {
  assert(Number.isInteger(parent), `handOff relabels umbrella #${JSON.stringify(parent)} ready-for-human, which is not an issue number`);
  assert(Array.isArray(verdict.problems), `handOff hands the human the ${typeof verdict.problems} it could not settle among the closed children, and the note it posts names every one of them`);
  await gh(["issue", "edit", String(parent), "--add-label", "ready-for-human"]);
  await gh(["issue", "comment", String(parent), "--body", handOffBody("A child closed and every child is now closed, but the umbrella was not closed", verdict.children, verdict.problems, "Labeled `ready-for-human`; the `umbrella` label stays, so the next child change or landing re-checks it.")]);
  log(`umbrella #${parent} not closed (${verdict.problems.join("; ")}) — labeled ready-for-human`);
}

async function settleClosed({ gh, root, parent, view, log }) {
  assert(Number.isInteger(parent), `settleClosed judges umbrella #${JSON.stringify(parent)} on the view it already fetched, which is not an issue number`);
  assert(typeof view === "object" && view !== null, `settleClosed hands judgeUmbrella the body of the view it fetched, which arrived as ${typeof view}; judgeUmbrella reads the unchecked items off it`);
  const verdict = await judgeUmbrella({ gh, root, issue: { number: parent, body: view.body } });
  assert(["done", "unsure", "open", "none"].includes(verdict.kind), `settleClosed read the umbrella's verdict as ${JSON.stringify(verdict.kind)}, and only "done" closes it and only "unsure" hands it to a human`);
  if (verdict.kind === "done") return closeParent({ gh, root, parent, children: verdict.children, log });
  if (verdict.kind === "unsure") await handOff({ gh, parent, verdict, log });
  return false;
}

async function reopenParent({ gh, parent, child, log }) {
  assert(Number.isInteger(parent), `reopenParent reopens umbrella #${JSON.stringify(parent)} when a child comes back, which is not an issue number`);
  assert(Number.isInteger(child), `reopenParent names #${JSON.stringify(child)} in the reopen comment as the child that came back, which is not an issue number`);
  const fresh = await readIssue(gh, parent);
  if (fresh.state !== "CLOSED" || held(fresh)) return false;
  await gh(["issue", "reopen", String(parent), "--comment", `Reopened: child #${child} is open again (added to or reopened under this umbrella).`]);
  log(`umbrella #${parent} reopened — child #${child}`);
  return true;
}

async function settleStep({ gh, root, child, childOpen, log }) {
  assert(Number.isInteger(child), `settleStep walks up from #${JSON.stringify(child)}, which is not an issue number`);
  assert(typeof childOpen === "boolean", `settleStep reopens the umbrella only when the child it was handed is open again, and it was told that as ${JSON.stringify(childOpen)}`);
  const parent = await parentOf(gh, child, log);
  if (parent === null) return null;
  const view = await readIssue(gh, parent);
  if (!names(view.labels).includes(UMBRELLA_LABEL) || held(view)) return null;
  if (childOpen) return view.state === "CLOSED" && (await reopenParent({ gh, parent, child, log })) ? { parent, open: true } : null;
  if (view.state !== "OPEN") return null;
  return (await settleClosed({ gh, root, parent, view, log })) ? { parent, open: false } : null;
}

export async function settleParentsOf({ gh, root, n, errOut = process.stderr }) {
  assert(Number.isInteger(n) && n > 0, `settleParentsOf walks up from #${JSON.stringify(n)}, which is not an issue number`);
  assert(typeof root === "string", `settleParentsOf settles each umbrella it reaches against the landed commits of the tree under ${JSON.stringify(root)}`);
  const log = (text) => {
    assert(typeof errOut.write === "function", `every close, reopen and stop of the walk is reported through ${JSON.stringify(typeof errOut.write)}, which is the only record the walk leaves for the operator`);
    assert(typeof text === "string" && text.length > 0, `the walk logged ${JSON.stringify(text)} as what it did to an umbrella, and a blank line says nothing about which umbrella moved`);
    errOut.write(`AFK parents: ${text}\n`);
  };
  const issue = await readIssue(gh, n);
  let child = n;
  let childOpen = issue.state !== "CLOSED";
  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    const next = await settleStep({ gh, root, child, childOpen, log });
    if (next === null) return;
    child = next.parent;
    childOpen = next.open;
  }
}

export async function sweepUmbrellas({ gh, root, errOut = process.stderr }) {
  assert(typeof gh === "function", `sweepUmbrellas lists the ${UMBRELLA_LABEL}-labelled tickets and settles each of their children through ${JSON.stringify(typeof gh)}`);
  assert(typeof root === "string", `sweepUmbrellas settles every umbrella it finds against the landed commits of the tree under ${JSON.stringify(root)}`);
  const rows = JSON.parse(await gh(["issue", "list", "--state", "all", "--label", UMBRELLA_LABEL, "--limit", "100", "--json", "number"]));
  for (const { number } of rows) {
    for (const child of await collectUmbrellaChildren(gh, number)) await settleParentsOf({ gh, root, n: child.number, errOut });
  }
}
