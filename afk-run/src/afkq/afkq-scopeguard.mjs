import assert from "node:assert/strict";
import { declaredHumanOnlyPaths } from "../humanonlymounts.mjs";
import { dependencySurfacePaths } from "./afkq-settings.mjs";
import { HUMAN_LABEL, READY_LABEL, labelNames } from "./afkq-labels.mjs";

const FENCE_OPEN = /^```paths[ \t]*$/;
const FENCE_ANY = /^```/;
const EXCLUDES = /^#\s*excludes:\s*(.*)$/i;
const GLOB = /[*?[\]]/;
const MARKER_TAG = "afk-scope-refusal";
const DEP_MARKER_TAG = "afk-dependency-refusal";
export const GLOB_REASON = "unsupported glob — declare literal paths";

export const normalizePath = (p) => {
  assert(typeof p === "string", `normalizePath was handed ${JSON.stringify(p)}, a declared scope line, and a declared path that is not a string would compare against the locked set as its stringified form, so an overlap the ticket actually declares goes unreported`);
  assert(p.trim().length > 0, `normalizePath was handed a blank declared scope line, and a blank path matches no locked path, so a scope that names nothing would still be judged as scoped`);
  return String(p).trim().replace(/^\.\//, "").replace(/\/+$/, "");
};

function declareLine(line, parts) {
  assert(typeof line === "string", `declareLine read ${JSON.stringify(line)} as a scope line and matches it against the excludes and comment forms, and a line that is not text would be classified against patterns it never was`);
  assert(Array.isArray(parts.paths) && Array.isArray(parts.excludes), `declareLine pushed ${JSON.stringify(line)} into the declared parts ${JSON.stringify(parts)}, and a parts missing either list would collect the ticket's scope where nothing reads it back`);
  const exclude = EXCLUDES.exec(line);
  if (exclude) {
    const excluded = exclude[1].trim();
    if (excluded !== "") parts.excludes.push(excluded);
  } else if (line !== "" && !line.startsWith("#")) {
    parts.paths.push(line);
  }
}

export function scopeParts(body) {
  assert(typeof body === "string" || body == null, `scopeParts reads ${JSON.stringify(body)} as a ticket body and splits it into lines, and anything else stringified here would be parsed as a scope block the ticket never wrote`);
  const lines = String(body ?? "").split("\n");
  const start = lines.findIndex((line) => FENCE_OPEN.test(line.trim()));
  if (start < 0) return null;
  const closeAt = lines.findIndex((line, i) => i > start && FENCE_ANY.test(line.trim()));
  const parts = { paths: [], excludes: [] };
  for (const raw of lines.slice(start + 1, closeAt < 0 ? lines.length : closeAt)) declareLine(raw.trim(), parts);
  assert(parts.paths.every((p) => p.length > 0), `scopeParts collected ${JSON.stringify(parts.paths)} as the paths the ticket declares, and a blank line among them would be matched against the human-only lock as a path the ticket never named`);
  return parts;
}

const under = (child, folder) => {
  assert(typeof child === "string" && typeof folder === "string", `under compared ${JSON.stringify(child)} against the folder ${JSON.stringify(folder)}, and startsWith on a non-string matches nothing, so an overlap would be reported as none`);
  assert(folder.length > 0, `under asked whether ${JSON.stringify(child)} sits under an empty folder, and every repo path starts with a character rather than "/", so that comparison is false for every locked folder`);
  return child.startsWith(`${folder}/`);
};

function hitsFor(declared, locked) {
  assert(Array.isArray(declared) && Array.isArray(locked), `hitsFor crossed the declared paths ${JSON.stringify(declared)} with the locked set ${JSON.stringify(locked)}, and it iterates both, so a non-array would throw inside the refusal check of a scoped ticket`);
  const hits = [];
  for (const d of declared) {
    for (const l of locked) {
      if (d === l) hits.push({ locked: l, subtractable: false });
      else if (under(d, l)) hits.push({ locked: l, subtractable: false });
      else if (under(l, d)) hits.push({ locked: l, subtractable: true });
    }
  }
  assert(hits.every((h) => locked.includes(h.locked)), `hitsFor returned ${JSON.stringify(hits)}, and every hit names a locked path — refuseTicket prints the overlap to the human as the human-only paths the ticket meets, and a declared path among them would name a path the human does not own`);
  return hits;
}

function excludeErrors(excludes, declared, locked) {
  assert(Array.isArray(excludes) && Array.isArray(declared) && Array.isArray(locked), `excludeErrors walked the excludes ${JSON.stringify(excludes)} against the declared paths ${JSON.stringify(declared)} and the locked set ${JSON.stringify(locked)}, and it iterates all three`);
  const errors = [];
  for (const e of excludes) {
    const lockedHere = locked.includes(e);
    if (!lockedHere || !declared.some((d) => under(e, d))) errors.push(`excludes: ${e} is not a locked path under a declared folder`);
  }
  assert(errors.every((msg) => excludes.some((e) => msg.includes(e))), `excludeErrors returned ${JSON.stringify(errors)}, and each one names the exclude it is about — refuseTicket prints them to the human as the scope problems that got the ticket refused`);
  return errors;
}

export function scopeOverlap({ paths, excludes = [] }, locked) {
  assert(Array.isArray(paths) && Array.isArray(locked), `scopeOverlap read the declared paths ${JSON.stringify(paths)} and the locked set ${JSON.stringify(locked)}, and it iterates both`);
  const errors = [];
  const declared = [];
  for (const p of paths) {
    if (GLOB.test(p)) errors.push(`${p}: ${GLOB_REASON}`);
    else declared.push(normalizePath(p));
  }
  const skip = excludes.map(normalizePath);
  errors.push(...excludeErrors(skip, declared, locked));
  const overlap = hitsFor(declared, locked)
    .filter((h) => !(h.subtractable && skip.includes(h.locked)))
    .map((h) => h.locked);
  const overlapList = [...new Set(overlap)].sort();
  assert(overlapList.every((p) => locked.includes(p)), `scopeOverlap returned the overlap ${JSON.stringify(overlapList)}, and every entry is a path the human-only set declares — the refusal comment lists them as the locked paths the ticket meets`);
  return { overlap: overlapList, errors };
}

export function refusalOf(body, locked) {
  assert(Array.isArray(locked), `refusalOf compares the ticket's declared paths against ${JSON.stringify(locked)}, which is the human-only set or null — every caller rules null out first, and a set that is not an array would compare as no overlap at all`);
  const parts = scopeParts(body);
  if (parts === null) return null;
  const { overlap, errors } = scopeOverlap(parts, locked);
  assert(locked.every((p) => typeof p === "string" && p.length > 0), `refusalOf was handed the locked set ${JSON.stringify(locked)}, and the human-only module refuses to build one with a blank or non-string entry`);
  return overlap.length === 0 && errors.length === 0 ? null : { overlap, errors };
}

export function refusalComment({ overlap, errors }) {
  assert(Array.isArray(overlap) && Array.isArray(errors), `refusalComment sorted ${JSON.stringify(overlap)} together with ${JSON.stringify(errors)} into the marker key, and it spreads both`);
  assert(overlap.length + errors.length > 0, `refusalComment was asked to write a refusal naming nothing, and the marker key it stamps on the ticket would be empty with no reason for the human to act on`);
  const key = [...overlap, ...errors].sort().join(" | ");
  const lines = [`<!-- ${MARKER_TAG}: ${key} -->`, "The human-only lock is ON, so the AFK night will not pick this ticket: its declared `## Scope` meets the locked paths. Relabeled `ready-for-human`."];
  if (overlap.length > 0) lines.push("", "Overlapping human-only paths:", ...overlap.map((p) => `- \`${p}\``));
  if (errors.length > 0) lines.push("", "Scope problems:", ...errors.map((e) => `- ${e}`));
  lines.push("", "Narrow the scope to literal paths clear of the locked set (a `# excludes: <locked path>` line may subtract a locked file under a declared folder), then set `ready-for-agent` again.");
  return lines.join("\n");
}

export function dependencyRefusalComment({ overlap }) {
  assert(Array.isArray(overlap), `dependencyRefusalComment listed ${JSON.stringify(overlap)} as the dependency-surface paths the ticket declares, and it maps over them into the comment`);
  assert(overlap.length > 0, `dependencyRefusalComment was asked to refuse a ticket for the dependency surface and was handed no overlapping path, so the comment would name nothing for the human to install`);
  return [
    `<!-- ${DEP_MARKER_TAG}: ${overlap.join(" | ")} -->`,
    "No unattended session changes what gets installed, so the AFK night will not pick this ticket: its declared `## Scope` names the dependency surface. Relabeled `ready-for-human`.",
    "",
    "Overlapping dependency-surface paths:",
    ...overlap.map((p) => `- \`${p}\``),
    "",
    "Land the dependency change as a human install ticket first, then unblock this story with Blocked by.",
  ].join("\n");
}

function setReadOf({ name, noun, reports, consequence, reader }) {
  return (repoRoot, errOut) => {
    assert(typeof repoRoot === "string" && repoRoot.length > 0, `${name} read ${noun} out of ${JSON.stringify(repoRoot)}, and an empty root would look for it relative to the launcher's working directory rather than the tree`);
    assert(typeof errOut?.write === "function", `${name} ${reports} by writing to errOut, and errOut arrived as ${typeof errOut}, so ${consequence}`);
    try {
      return reader(repoRoot);
    } catch (e) {
      errOut.write(`AFK queue: ${noun} is unreadable (${e?.message ?? e}) — no scoped ticket is picked in this listing.\n`);
      return null;
    }
  };
}

export const lockedSet = setReadOf({ name: "lockedSet", noun: "the human-only set", reports: "reports an unreadable set", consequence: "the failure would be lost and the listing would print no lock at all", reader: declaredHumanOnlyPaths });

async function postRefusal({ gh, number, comments, body, tag = MARKER_TAG }) {
  assert(Array.isArray(comments), `postRefusal looked for a prior ${MARKER_TAG} comment among ${JSON.stringify(comments)}, and it searches that array for one`);
  assert(typeof body === "string" && body.length > 0, `postRefusal was handed the comment body ${JSON.stringify(body)} for ticket ${number}, and an empty body would post a refusal to the ticket that names no overlapping path`);
  const prior = comments.find((c) => String(c.body ?? "").startsWith(`<!-- ${tag}:`));
  if (!prior) return gh(["issue", "comment", String(number), "--body", body]);
  const id = /issuecomment-(\d+)/.exec(String(prior.url ?? ""))?.[1];
  if (prior.body === body || !id) return null;
  return gh(["api", "-X", "PATCH", `repos/{owner}/{repo}/issues/comments/${id}`, "-f", `body=${body}`]);
}

export async function refuseTicket({ gh, issue, refusal, errOut, dependency = false }) {
  assert(Number.isInteger(issue.number), `refuseTicket addressed gh issue ${JSON.stringify(issue.number)} to relabel and comment on, and a ticket number that is not an integer is no GitHub issue the tracker holds`);
  assert(Array.isArray(refusal.errors), `refuseTicket joined the scope problems ${JSON.stringify(refusal.errors)} into the line it prints for the skipped ticket, and a refusal built without an errors list would throw before the relabel`);
  const number = issue.number;
  let view;
  try {
    view = JSON.parse(await gh(["issue", "view", String(number), "--json", "labels,comments"]));
  } catch (e) {
    errOut.write(`AFK queue: reading #${number} for the scope refusal failed (${e?.message ?? e}) — skipped, not relabeled.\n`);
    return;
  }
  const labels = labelNames(view);
  if (labels.includes(HUMAN_LABEL)) return;
  errOut.write(`AFK queue: #${number} skipped — its declared scope meets the ${dependency ? "dependency surface" : "human-only lock"} (${[...refusal.overlap, ...refusal.errors].join("; ")})\n`);
  try {
    await gh(["issue", "edit", String(number), "--add-label", HUMAN_LABEL, "--remove-label", READY_LABEL]);
    await postRefusal({
      gh,
      number,
      comments: view.comments ?? [],
      body: dependency ? dependencyRefusalComment(refusal) : refusalComment(refusal),
      tag: dependency ? DEP_MARKER_TAG : MARKER_TAG,
    });
  } catch (e) {
    errOut.write(`AFK queue: relabeling or commenting on #${number} for the scope refusal failed (${e?.message ?? e}) — skipped anyway.\n`);
  }
}

export async function scopeGuard({ gh, issue, locked, tried, errOut }) {
  assert(tried instanceof Set, `scopeGuard records the refused ticket with tried.add(), and tried arrived as ${JSON.stringify(tried)}, which the pick then reads back to skip the same ticket`);
  assert(Array.isArray(locked) || locked === null, `scopeGuard was handed the human-only set ${JSON.stringify(locked)}; it is the declared set or null, and anything else would compare as no overlap and pick a locked ticket`);
  const parts = scopeParts(issue.body);
  if (parts === null) return false;
  if (locked === null) return true;
  const refusal = refusalOf(issue.body, locked);
  if (refusal === null) return false;
  tried.add(issue.number);
  await refuseTicket({ gh, issue, refusal, errOut });
  return true;
}

const dependencySet = setReadOf({ name: "dependencySet", noun: "the dependency surface", reports: "reports an unreadable surface", consequence: "the failure would be lost and no scope would be refused", reader: dependencySurfacePaths });

async function dependencyGuard({ gh, issue, surface, tried, errOut }) {
  assert(tried instanceof Set, `dependencyGuard records the refused ticket with tried.add(), and tried arrived as ${JSON.stringify(tried)}, which the pick then reads back to skip the same ticket`);
  assert(Array.isArray(surface) || surface === null, `dependencyGuard was handed the dependency surface ${JSON.stringify(surface)}; it is the declared surface or null, and anything else would compare as no overlap and pick a ticket that changes what gets installed`);
  const parts = scopeParts(issue.body);
  if (parts === null) return false;
  if (surface === null) return true;
  const overlap = scopeOverlap({ paths: parts.paths }, surface).overlap;
  if (overlap.length === 0) return false;
  tried.add(issue.number);
  await refuseTicket({ gh, issue, refusal: { overlap, errors: [] }, errOut, dependency: true });
  return true;
}

export function scopeFilter({ gh, humanOnly, repoRoot, tried, errOut }) {
  assert(typeof humanOnly === "boolean", `scopeFilter runs the human-only lock only when humanOnly is on, and it was handed ${JSON.stringify(humanOnly)}, so a non-boolean would decide the lock's state by truthiness`);
  assert(tried instanceof Set, `scopeFilter hands tried to the guards that record a refused ticket with .add(), and it arrived as ${JSON.stringify(tried)}`);
  const surface = dependencySet(repoRoot, errOut);
  const lockedGuard = humanOnly
    ? ((locked) => (issue) => scopeGuard({ gh, issue, locked, tried, errOut }))(lockedSet(repoRoot, errOut))
    : async () => false;
  return async (issue) => (await dependencyGuard({ gh, issue, surface, tried, errOut })) || lockedGuard(issue);
}
