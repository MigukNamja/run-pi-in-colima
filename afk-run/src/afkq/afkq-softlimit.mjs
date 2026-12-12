import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const COUNT_FORM = /^soft-limit: (?:(\d+) warnings?|(\d+) unacknowledged, (\d+) acknowledged)\s*$/;

export function parseSoftCount(output) {
  const lines = String(output ?? "").split("\n").filter((l) => l.startsWith("soft-limit: "));
  const m = COUNT_FORM.exec(lines[lines.length - 1] ?? "");
  if (!m) return null;
  const count = m[1] !== undefined ? { unacknowledged: Number(m[1]), acknowledged: 0 } : { unacknowledged: Number(m[2]), acknowledged: Number(m[3]) };
  assert(Number.isInteger(count.unacknowledged) && count.unacknowledged >= 0, `parseSoftCount read ${JSON.stringify(count.unacknowledged)} unacknowledged warnings out of the scanner's "soft-limit:" line, and the night report prints that count as the tickets a landing left behind, so a number the scanner never printed would be reported as one`);
  assert(Number.isInteger(count.acknowledged) && count.acknowledged >= 0, `parseSoftCount read ${JSON.stringify(count.acknowledged)} acknowledged warnings out of the same line, and the line it prints splits the total into acknowledged and unacknowledged, so a count that is not one would report a total that adds up to nothing`);
  return count;
}

export function softLimitLine(count) {
  if (!count || count.unacknowledged + count.acknowledged === 0) return null;
  assert(Number.isInteger(count.unacknowledged) && count.unacknowledged >= 0, `softLimitLine adds ${JSON.stringify(count.unacknowledged)} unacknowledged warnings into the total it prints for the landed tickets, and a count that is not one would print a total no run produced`);
  assert(Number.isInteger(count.acknowledged) && count.acknowledged >= 0, `softLimitLine adds ${JSON.stringify(count.acknowledged)} acknowledged warnings into the same total, and the split it prints has to add back up to that total`);
  const total = count.unacknowledged + count.acknowledged;
  return `soft-limit: ${total} warning${total === 1 ? "" : "s"} for the tickets landed (${count.unacknowledged} unacknowledged, ${count.acknowledged} acknowledged)`;
}

export function nightStartBase(night) {
  assert(night === undefined || night === null || Array.isArray(night.landings), `nightStartBase walks the night's landings to find the first commit it landed, and the report handed in carries ${typeof night?.landings} there, so there would be no first commit to base the soft-limit count on`);
  const first = night?.landings?.flatMap((l) => l.commits ?? []).find((c) => c.sha);
  if (!first) return null;
  assert(typeof first.sha === "string" && first.sha.trim().length > 0, `nightStartBase builds the scanner's --base as "${JSON.stringify(first.sha)}^" from the first landed commit, so a sha that is not a commit the scanner can resolve would count warnings against no base at all`);
  return `${first.sha}^`;
}

export function readSoftCount({ root, base, run = spawnSync }) {
  if (!base) return null;
  assert(typeof run === "function", `readSoftCount runs the soft-limit scanner through run(), and the caller handed it ${typeof run}, so the count would be read from a call that never ran`);
  assert(typeof root === "string" && root.length > 0, `readSoftCount runs the scanner with ${JSON.stringify(root)} as its working directory, and the scanner resolves scanners/src/ccnscan.py against it, so anything else looks for the scanner in the wrong tree`);
  const r = run("python3", ["scanners/src/ccnscan.py", ".", "--soft", "--base", base], { cwd: root, encoding: "utf8", timeout: 60000 });
  if (r.error || r.status !== 0) return null;
  return parseSoftCount(r.stdout);
}

export function softLimitReportLines({ root, night, run }) {
  assert(run === undefined || typeof run === "function", `softLimitReportLines hands run on to readSoftCount, which spawns the soft-limit scanner through it, and the caller handed it ${typeof run}, so the report would be built from a scanner that never ran`);
  assert(night === undefined || night === null || Array.isArray(night.landings), `softLimitReportLines derives the base it counts warnings against from the night's landed commits, and the report handed in carries ${typeof night?.landings} there, so the soft-limit section would be built from no base at all`);
  const line = softLimitLine(readSoftCount({ root, base: nightStartBase(night), run }));
  assert(line === null || (typeof line === "string" && line.length > 0), `softLimitReportLines carries the soft-limit count into the night report as one bullet, and the count answered it ${typeof line}, so the report would print a section with nothing in it`);
  return line ? [line, ""] : [];
}
