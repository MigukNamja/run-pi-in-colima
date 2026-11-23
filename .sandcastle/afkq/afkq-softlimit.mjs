import { spawnSync } from "node:child_process";

const COUNT_FORM = /^soft-limit: (?:(\d+) warnings?|(\d+) unacknowledged, (\d+) acknowledged)\s*$/;

export function parseSoftCount(output) {
  const lines = String(output ?? "").split("\n").filter((l) => l.startsWith("soft-limit: "));
  const m = COUNT_FORM.exec(lines[lines.length - 1] ?? "");
  if (!m) return null;
  if (m[1] !== undefined) return { unacknowledged: Number(m[1]), acknowledged: 0 };
  return { unacknowledged: Number(m[2]), acknowledged: Number(m[3]) };
}

export function softLimitLine(count) {
  if (!count || count.unacknowledged + count.acknowledged === 0) return null;
  const total = count.unacknowledged + count.acknowledged;
  return `soft-limit: ${total} warning${total === 1 ? "" : "s"} for the tickets landed (${count.unacknowledged} unacknowledged, ${count.acknowledged} acknowledged)`;
}

export function nightStartBase(night) {
  const first = night?.landings?.flatMap((l) => l.commits ?? []).find((c) => c.sha);
  return first ? `${first.sha}^` : null;
}

export function readSoftCount({ root, base, run = spawnSync }) {
  if (!base) return null;
  const r = run("python3", ["scanners/src/ccnscan.py", ".", "--soft", "--base", base], { cwd: root, encoding: "utf8", timeout: 60000 });
  if (r.error || r.status !== 0) return null;
  return parseSoftCount(r.stdout);
}

export function softLimitReportLines({ root, night, run }) {
  const line = softLimitLine(readSoftCount({ root, base: nightStartBase(night), run }));
  return line ? [line, ""] : [];
}
