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

export const normalizePath = (p) => String(p).trim().replace(/^\.\//, "").replace(/\/+$/, "");

export function scopeParts(body) {
  const lines = String(body ?? "").split("\n");
  const start = lines.findIndex((line) => FENCE_OPEN.test(line.trim()));
  if (start < 0) return null;
  const closeAt = lines.findIndex((line, i) => i > start && FENCE_ANY.test(line.trim()));
  const parts = { paths: [], excludes: [] };
  for (const raw of lines.slice(start + 1, closeAt < 0 ? lines.length : closeAt)) {
    const line = raw.trim();
    const exclude = EXCLUDES.exec(line);
    if (exclude) parts.excludes.push(exclude[1].trim());
    else if (line !== "" && !line.startsWith("#")) parts.paths.push(line);
  }
  return parts;
}

const under = (child, folder) => child.startsWith(`${folder}/`);

function hitsFor(declared, locked) {
  const hits = [];
  for (const d of declared) {
    for (const l of locked) {
      if (d === l) hits.push({ locked: l, subtractable: false });
      else if (under(d, l)) hits.push({ locked: l, subtractable: false });
      else if (under(l, d)) hits.push({ locked: l, subtractable: true });
    }
  }
  return hits;
}

function excludeErrors(excludes, declared, locked) {
  const errors = [];
  for (const e of excludes) {
    const lockedHere = locked.includes(e);
    if (!lockedHere || !declared.some((d) => under(e, d))) errors.push(`excludes: ${e} is not a locked path under a declared folder`);
  }
  return errors;
}

export function scopeOverlap({ paths, excludes = [] }, locked) {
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
  return { overlap: [...new Set(overlap)].sort(), errors };
}

export function refusalOf(body, locked) {
  const parts = scopeParts(body);
  if (parts === null) return null;
  const { overlap, errors } = scopeOverlap(parts, locked);
  return overlap.length === 0 && errors.length === 0 ? null : { overlap, errors };
}

export function refusalComment({ overlap, errors }) {
  const key = [...overlap, ...errors].sort().join(" | ");
  const lines = [`<!-- ${MARKER_TAG}: ${key} -->`, "The human-only lock is ON, so the AFK night will not pick this ticket: its declared `## Scope` meets the locked paths. Relabeled `ready-for-human`."];
  if (overlap.length > 0) lines.push("", "Overlapping human-only paths:", ...overlap.map((p) => `- \`${p}\``));
  if (errors.length > 0) lines.push("", "Scope problems:", ...errors.map((e) => `- ${e}`));
  lines.push("", "Narrow the scope to literal paths clear of the locked set (a `# excludes: <locked path>` line may subtract a locked file under a declared folder), then set `ready-for-agent` again.");
  return lines.join("\n");
}

export function dependencyRefusalComment({ overlap }) {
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

export function lockedSet(repoRoot, errOut) {
  try {
    return declaredHumanOnlyPaths(repoRoot);
  } catch (e) {
    errOut.write(`AFK queue: the human-only set is unreadable (${e?.message ?? e}) — no scoped ticket is picked in this listing.\n`);
    return null;
  }
}

async function postRefusal({ gh, number, comments, body, tag = MARKER_TAG }) {
  const prior = comments.find((c) => String(c.body ?? "").startsWith(`<!-- ${tag}:`));
  if (!prior) return gh(["issue", "comment", String(number), "--body", body]);
  const id = /issuecomment-(\d+)/.exec(String(prior.url ?? ""))?.[1];
  if (prior.body === body || !id) return null;
  return gh(["api", "-X", "PATCH", `repos/{owner}/{repo}/issues/comments/${id}`, "-f", `body=${body}`]);
}

export async function refuseTicket({ gh, issue, refusal, errOut, dependency = false }) {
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
  const parts = scopeParts(issue.body);
  if (parts === null) return false;
  if (locked === null) return true;
  const refusal = refusalOf(issue.body, locked);
  if (refusal === null) return false;
  tried.add(issue.number);
  await refuseTicket({ gh, issue, refusal, errOut });
  return true;
}

function dependencySet(repoRoot, errOut) {
  try {
    return dependencySurfacePaths(repoRoot);
  } catch (e) {
    errOut.write(`AFK queue: the dependency surface is unreadable (${e?.message ?? e}) — no scoped ticket is picked in this listing.\n`);
    return null;
  }
}

async function dependencyGuard({ gh, issue, surface, tried, errOut }) {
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
  const surface = dependencySet(repoRoot, errOut);
  const lockedGuard = humanOnly
    ? ((locked) => (issue) => scopeGuard({ gh, issue, locked, tried, errOut }))(lockedSet(repoRoot, errOut))
    : async () => false;
  return async (issue) => (await dependencyGuard({ gh, issue, surface, tried, errOut })) || lockedGuard(issue);
}
