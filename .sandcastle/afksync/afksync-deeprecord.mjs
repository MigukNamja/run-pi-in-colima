import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "./afksync-base.mjs";

export function defaultDeepGate(env = process.env) {
  const min = Number.parseInt(env?.AFK_DEEP_MIN_TICKETS ?? "", 10);
  const secs = Number.parseInt(env?.AFK_DEEP_TIMEOUT_SECS ?? "", 10);
  assert(typeof env === "object", `defaultDeepGate reads AFK_DEEP_MIN_TICKETS and AFK_DEEP_TIMEOUT_SECS off the environment it was handed, and ${JSON.stringify(env)} is not one, so both thresholds would fall back to 5 tickets and 1800s whatever the environment says`);
  const gate = {
    argv: ["bash", "test/e2e/smoke.sh"],
    minTickets: Number.isFinite(min) && min > 0 ? min : 5,
    timeoutSecs: Number.isFinite(secs) && secs > 0 ? secs : 1800,
  };
  assert(Array.isArray(gate.argv) && gate.argv.length > 0, `defaultDeepGate hands gateDeepTest the command ${JSON.stringify(gate.argv)}, and deepGateMisconfigRefusal refuses a gate carrying no argv, so a default without one would refuse every threshold crossing instead of running the host system test`);
  return gate;
}

export function deepRequiredPath(root) {
  assert(typeof root === "string", `deepRequiredPath joins the marker's name onto ${JSON.stringify(root)}, and join stringifies what it is given, so a root that is not a path names a marker under a directory spelled after its stringified form`);
  assert(root.length > 0, `deepRequiredPath names the deepRequired marker that writeDeepRequired renames into place and clearDeepRequired deletes, and an empty root resolves it against the launcher's working directory instead of the tree`);
  return join(root, ".sandcastle", "deepRequired");
}

export function deepPassPath(root) {
  assert(typeof root === "string", `deepPassPath joins the recorded pass onto ${JSON.stringify(root)}, and join stringifies what it is given, so a root that is not a path names a pass under a directory spelled after its stringified form`);
  assert(root.length > 0, `deepPassPath names the last-deep-pass.json that writeDeepPass renames into place and readDeepPass compares against the tree's tip, and an empty root resolves it against the launcher's working directory instead of the tree`);
  return join(root, ".sandcastle", "last-deep-pass.json");
}

export const DEEP_MARKER_SCHEMA = 2;

export function readDeepRequired(root) {
  assert(typeof root === "string", `readDeepRequired parses the marker under ${JSON.stringify(root)} and keeps it only when writeDeepRequired stamped its schema, and a root that is not a path reads no marker at all, reporting the crossing as not required`);
  assert(root.length > 0, `readDeepRequired decides whether the crossing must run the host system test from the marker under root, and an empty root looks where no writer ever put one, so a standing marker would be missed`);
  try {
    const rec = JSON.parse(readFileSync(deepRequiredPath(root), "utf8"));
    return rec && typeof rec === "object" && rec.schema === DEEP_MARKER_SCHEMA ? rec : null;
  } catch {
    return null;
  }
}

export function readStaleDeepRequired(root) {
  assert(typeof root === "string", `readStaleDeepRequired reads the same marker to tell the human it is from an older schema, and a root that is not a path resolves to no marker, so a stale one would be reported as no marker at all`);
  assert(root.length > 0, `readStaleDeepRequired looks for a superseded marker under root, and an empty root looks in the launcher's working directory, where the marker was never written`);
  try {
    const rec = JSON.parse(readFileSync(deepRequiredPath(root), "utf8"));
    return rec && typeof rec === "object" && rec.schema !== DEEP_MARKER_SCHEMA ? rec : null;
  } catch {
    return null;
  }
}

export function writeDeepRequired(root, rec) {
  assert(typeof root === "string" && root.length > 0, `writeDeepRequired creates ${join(root, ".sandcastle")} and renames the temp marker into deepRequiredPath(root), and a root of ${JSON.stringify(root)} would persist a marker the boundary never reads back`);
  assert(rec !== null && typeof rec === "object", `writeDeepRequired spreads ${JSON.stringify(rec)} into the marker before stamping its schema, and a record that is not one would persist a marker with no landed count or threshold for deepGateRequired to compare`);
  mkdirSync(join(root, ".sandcastle"), { recursive: true });
  const tmp = `${deepRequiredPath(root)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ ...rec, schema: DEEP_MARKER_SCHEMA }, null, 2)}\n`);
  renameSync(tmp, deepRequiredPath(root));
}

export function deepGateRequired({ root, branch, gate, landedTickets = null, extraTickets = 0 }) {
  assert(Number.isFinite(gate.minTickets) && gate.minTickets >= 0, `deepGateRequired compares the run's distinct landed tickets plus ${extraTickets} against a threshold of ${JSON.stringify(gate.minTickets)}, and a threshold that is not a finite number compares false every time, so the crossing never runs the host system test`);
  assert(Number.isInteger(extraTickets) && extraTickets >= 0, `deepGateRequired counts ${JSON.stringify(extraTickets)} extra ticket(s) toward the threshold — the session about to run — and a count that is not a whole number would put the crossing over or under the deep test by a fraction of a ticket`);
  const landed = landedTickets instanceof Set ? new Set(landedTickets) : landedTicketNumbers(root);
  for (const n of pendingTicketNumbers(root, branch)) landed.add(n);
  return landed.size + extraTickets >= gate.minTickets || readDeepRequired(root) !== null;
}

export function clearDeepRequired(root) {
  assert(typeof root === "string", `clearDeepRequired removes the marker deepGateRequired reads back, and a root that is not a path leaves a standing marker under a directory spelled after its stringified form`);
  assert(root.length > 0, `clearDeepRequired clears the marker after a pass, and an empty root would delete a marker in the launcher's working directory while the tree's own marker still forces the deep test`);
  try {
    rmSync(deepRequiredPath(root), { force: true });
  } catch {}
}

export function readDeepPass(root) {
  assert(typeof root === "string", `readDeepPass parses the recorded pass under ${JSON.stringify(root)} so deepFreshPass can compare its tip, head and tree, and a root that is not a path finds no pass, so a fresh one is re-run`);
  assert(root.length > 0, `readDeepPass reads the pass writeDeepPass renamed into place under root, and an empty root reads the launcher's working directory, where no pass was ever recorded`);
  try {
    const rec = JSON.parse(readFileSync(deepPassPath(root), "utf8"));
    return rec && typeof rec === "object" ? rec : null;
  } catch {
    return null;
  }
}

export function writeDeepPass(root, rec) {
  assert(typeof root === "string" && root.length > 0, `writeDeepPass creates ${join(root, ".sandcastle")} and renames the temp pass into deepPassPath(root), and a root of ${JSON.stringify(root)} would record a pass the next boundary never reuses`);
  assert(rec !== null && typeof rec === "object", `writeDeepPass stores ${JSON.stringify(rec)} as the pass, and passStillFresh reads .tip, .head and .tree off the record it reads back, so a record that is not one can never match a fresh key set`);
  mkdirSync(join(root, ".sandcastle"), { recursive: true });
  const tmp = `${deepPassPath(root)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(rec, null, 2)}\n`);
  renameSync(tmp, deepPassPath(root));
}

export const TICKET_SUBJECT_LIMIT = 500;

export function ticketNumbersIn(root, gitArgs) {
  assert(typeof root === "string" && root.length > 0, `ticketNumbersIn runs git log with cwd ${JSON.stringify(root)}, and a root that is not this run's tree counts the tickets some other repository landed`);
  assert(Array.isArray(gitArgs) && gitArgs.length > 0, `ticketNumbersIn appends ${JSON.stringify(gitArgs)} to git log --format=%s as the revision range it reads, and a range that is missing or not a list asks git for every subject in the tree instead of the ones this run owns`);
  const log = git(["log", "--format=%s", ...gitArgs], root);
  const out = new Set();
  if (log.status !== 0) return out;
  for (const m of (log.stdout || "").matchAll(/^#(\d+):/gm)) out.add(Number(m[1]));
  return out;
}

export function landedTicketNumbers(root) {
  assert(typeof root === "string", `landedTicketNumbers re-derives the run's landed tickets from ${JSON.stringify(root)}'s history when the caller has no set to hand over, and a root that is not a path counts tickets landed elsewhere`);
  assert(root.length > 0, `landedTicketNumbers reads the last ${TICKET_SUBJECT_LIMIT} subjects at HEAD under root, and an empty root reads the launcher's working directory, so the threshold would be judged on the wrong tree`);
  return ticketNumbersIn(root, [`-n${TICKET_SUBJECT_LIMIT}`, "HEAD"]);
}

export function pendingTicketNumbers(root, branch) {
  assert(typeof root === "string" && root.length > 0, `pendingTicketNumbers asks git for the commits between HEAD and ${branch} at ${JSON.stringify(root)}, and a root that is not this run's tree counts tickets another repository has not landed yet`);
  assert(typeof branch === "string" && branch.length > 0, `pendingTicketNumbers builds the revision range HEAD..${JSON.stringify(branch)}, and a branch that is empty or not a name would ask git for a range it cannot resolve, reporting every pending ticket as none`);
  return ticketNumbersIn(root, [`HEAD..${branch}`]);
}
