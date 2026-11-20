import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "./afksync-base.mjs";

export function defaultDeepGate(env = process.env) {
  const min = Number.parseInt(env?.AFK_DEEP_MIN_TICKETS ?? "", 10);
  const secs = Number.parseInt(env?.AFK_DEEP_TIMEOUT_SECS ?? "", 10);
  return {
    argv: ["bash", "test/e2e/smoke.sh"],
    minTickets: Number.isFinite(min) && min > 0 ? min : 5,
    timeoutSecs: Number.isFinite(secs) && secs > 0 ? secs : 1800,
  };
}

export function deepRequiredPath(root) {
  return join(root, ".sandcastle", "deepRequired");
}

export function deepPassPath(root) {
  return join(root, ".sandcastle", "last-deep-pass.json");
}

export const DEEP_MARKER_SCHEMA = 2;

export function readDeepRequired(root) {
  try {
    const rec = JSON.parse(readFileSync(deepRequiredPath(root), "utf8"));
    return rec && typeof rec === "object" && rec.schema === DEEP_MARKER_SCHEMA ? rec : null;
  } catch {
    return null;
  }
}

export function readStaleDeepRequired(root) {
  try {
    const rec = JSON.parse(readFileSync(deepRequiredPath(root), "utf8"));
    return rec && typeof rec === "object" && rec.schema !== DEEP_MARKER_SCHEMA ? rec : null;
  } catch {
    return null;
  }
}

export function writeDeepRequired(root, rec) {
  mkdirSync(join(root, ".sandcastle"), { recursive: true });
  const tmp = `${deepRequiredPath(root)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ ...rec, schema: DEEP_MARKER_SCHEMA }, null, 2)}\n`);
  renameSync(tmp, deepRequiredPath(root));
}

export function deepGateRequired({ root, branch, gate, landedTickets = null, extraTickets = 0 }) {
  const landed = landedTickets instanceof Set ? new Set(landedTickets) : landedTicketNumbers(root);
  for (const n of pendingTicketNumbers(root, branch)) landed.add(n);
  return landed.size + extraTickets >= gate.minTickets || readDeepRequired(root) !== null;
}

export function clearDeepRequired(root) {
  try {
    rmSync(deepRequiredPath(root), { force: true });
  } catch {}
}

export function readDeepPass(root) {
  try {
    const rec = JSON.parse(readFileSync(deepPassPath(root), "utf8"));
    return rec && typeof rec === "object" ? rec : null;
  } catch {
    return null;
  }
}

export function writeDeepPass(root, rec) {
  mkdirSync(join(root, ".sandcastle"), { recursive: true });
  const tmp = `${deepPassPath(root)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(rec, null, 2)}\n`);
  renameSync(tmp, deepPassPath(root));
}

export const TICKET_SUBJECT_LIMIT = 500;

export function ticketNumbersIn(root, gitArgs) {
  const log = git(["log", "--format=%s", ...gitArgs], root);
  const out = new Set();
  if (log.status !== 0) return out;
  for (const m of (log.stdout || "").matchAll(/^#(\d+):/gm)) out.add(Number(m[1]));
  return out;
}

export function landedTicketNumbers(root) {
  return ticketNumbersIn(root, [`-n${TICKET_SUBJECT_LIMIT}`, "HEAD"]);
}

export function pendingTicketNumbers(root, branch) {
  return ticketNumbersIn(root, [`HEAD..${branch}`]);
}
