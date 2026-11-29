import { HOLD_LABELS, MAX_DEPTH, UMBRELLA_LABEL, childrenOf, judgeUmbrella, closeEvidence, handOffBody } from "./afkq-umbrella.mjs";

const PART_OF = /^Part of #(\d+)(?!\d)(.*)$/;
const names = (labels) => (labels ?? []).map((l) => l.name ?? l);

function fromFirstLine(body) {
  const line = String(body ?? "").split(/\r?\n/, 1)[0];
  const m = PART_OF.exec(line);
  if (m) return /#\d+/.test(m[2]) ? { malformed: `first line names more than one parent (${line})` } : { parent: Number(m[1]) };
  return /^part of\b/i.test(line) ? { malformed: `first line is not \`Part of #N\` (${line})` } : {};
}

async function fromSubIssues(gh, n) {
  try {
    const row = JSON.parse(await gh(["api", `repos/{owner}/{repo}/issues/${n}/parent`]));
    return Number.isInteger(row?.number) ? row.number : null;
  } catch {
    return null;
  }
}

export async function parentOf(gh, n, log = () => {}) {
  const view = JSON.parse(await gh(["issue", "view", String(n), "--json", "body"]));
  const line = fromFirstLine(view.body);
  const sub = await fromSubIssues(gh, n);
  const unlinked = (why) => {
    log(`#${n} treated as unlinked — ${why}`);
    return null;
  };
  if (line.malformed) return unlinked(line.malformed);
  if (line.parent && sub && sub !== line.parent) return unlinked(`Part of #${line.parent} but sub-issue parent #${sub}`);
  return line.parent ?? sub;
}

const readIssue = async (gh, n) => JSON.parse(await gh(["issue", "view", String(n), "--json", "state,labels,body,title"]));
const held = (view) => names(view.labels).some((l) => HOLD_LABELS.includes(l));

async function closeParent({ gh, root, parent, children, log }) {
  const fresh = await readIssue(gh, parent);
  if (fresh.state !== "OPEN" || held(fresh)) return false;
  await gh(["issue", "close", String(parent), "--comment", closeEvidence(root, children, "the child-closure check")]);
  log(`umbrella #${parent} closed — every child done`);
  return true;
}

async function handOff({ gh, parent, verdict, log }) {
  await gh(["issue", "comment", String(parent), "--body", handOffBody("A child closed and every child is now closed, but the umbrella was not closed", verdict.children, verdict.problems, "Labeled `ready-for-human`; the `umbrella` label stays, so the next child change or landing re-checks it.")]);
  await gh(["issue", "edit", String(parent), "--add-label", "ready-for-human"]);
  log(`umbrella #${parent} not closed (${verdict.problems.join("; ")}) — labeled ready-for-human`);
}

async function settleClosed({ gh, root, parent, view, log }) {
  const verdict = await judgeUmbrella({ gh, root, issue: { number: parent, body: view.body } });
  if (verdict.kind === "done") return closeParent({ gh, root, parent, children: verdict.children, log });
  if (verdict.kind === "unsure") await handOff({ gh, parent, verdict, log });
  return false;
}

async function reopenParent({ gh, parent, child, log }) {
  const fresh = await readIssue(gh, parent);
  if (fresh.state !== "CLOSED" || held(fresh)) return false;
  await gh(["issue", "reopen", String(parent), "--comment", `Reopened: child #${child} is open again (added to or reopened under this umbrella).`]);
  log(`umbrella #${parent} reopened — child #${child}`);
  return true;
}

async function settleStep({ gh, root, child, childOpen, log }) {
  const parent = await parentOf(gh, child, log);
  if (parent === null) return null;
  const view = await readIssue(gh, parent);
  if (!names(view.labels).includes(UMBRELLA_LABEL) || held(view)) return null;
  if (childOpen) return view.state === "CLOSED" && (await reopenParent({ gh, parent, child, log })) ? { parent, open: true } : null;
  if (view.state !== "OPEN") return null;
  return (await settleClosed({ gh, root, parent, view, log })) ? { parent, open: false } : null;
}

export async function settleParentsOf({ gh, root, n, errOut = process.stderr }) {
  const log = (text) => errOut.write(`AFK parents: ${text}\n`);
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
  const rows = JSON.parse(await gh(["issue", "list", "--state", "all", "--label", UMBRELLA_LABEL, "--limit", "100", "--json", "number"]));
  for (const { number } of rows) {
    for (const child of await childrenOf(gh, number)) await settleParentsOf({ gh, root, n: child.number, errOut });
  }
}
