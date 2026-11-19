

export const DOMAIN_RUN_LINE = /^\s*RUN\s+(.+?)\s+—/;

export const DOMAIN_OUTCOME_LINE = /^\s*(PASS|FAIL|SKIP)\s+(.+?)\s+—/;

export const DOMAIN_SUMMARY_LINE = /^\s*contract group:\s*(PASS|FAIL)\s+—/;

export const DOMAIN_PROGRESS_LINE = /^domains:\s*(.+?)\s+(?:progressing|still running)\s+—\s+(\d+)s elapsed/;

export const DOMAIN_OUTCOMES = { PASS: "pass", FAIL: "fail", SKIP: "skipped" };

export const DOMAIN_STATES = { pass: "finished — PASS", fail: "finished — FAIL", skipped: "did not run (skipped)" };

export function domainAnnounced(stream) {
  const announced = [];
  const seen = new Set();
  for (const line of String(stream ?? "").split("\n")) {
    const m = DOMAIN_RUN_LINE.exec(line);
    if (m && !seen.has(m[1])) {
      seen.add(m[1]);
      announced.push(m[1]);
    }
  }
  return { announced, seen };
}

export function domainOutcomes(stream, canon) {
  const outcomes = new Map();
  for (const line of String(stream ?? "").split("\n")) {
    const m = DOMAIN_OUTCOME_LINE.exec(line);
    if (m) {
      outcomes.set(canon(m[2]), DOMAIN_OUTCOMES[m[1]]);
      continue;
    }
    const s = DOMAIN_SUMMARY_LINE.exec(line);
    if (s) outcomes.set(canon("contract group"), s[1] === "PASS" ? "pass" : "fail");
  }
  return outcomes;
}

export function domainProgressMarks(stream, canon) {
  const marks = new Map();
  for (const line of String(stream ?? "").split("\n")) {
    const m = DOMAIN_PROGRESS_LINE.exec(line);
    if (m) marks.set(canon(m[1]), Number(m[2]));
  }
  return marks;
}

export function domainStatusRows(stream) {
  const { announced, seen } = domainAnnounced(stream);
  const canon = (name) => {
    if (seen.has(name)) return name;
    const prefixed = announced.filter((a) => a.startsWith(`${name} `));
    return prefixed.length === 1 ? prefixed[0] : name;
  };
  const outcomes = domainOutcomes(stream, canon);
  const marks = domainProgressMarks(stream, canon);
  return announced.map((name) => {
    const outcome = outcomes.get(name);
    const mark = marks.get(name);
    const state = DOMAIN_STATES[outcome] ?? "still running at the kill";
    const markSuffix = Number.isFinite(mark) ? ` — last progress mark ${mark}s elapsed` : outcome ? "" : " — no progress mark yet";
    return { name, cell: `${state}${markSuffix}` };
  });
}

export function domainStatusTable(stream) {
  const header = "Where each domain stood when the verify run was killed:";
  const rows = domainStatusRows(stream);
  if (rows.length === 0) {
    return `${header}\n    (the captured output carries no domains-runner lines — the kill landed before the domains runner announced any domain)`;
  }
  const width = Math.max(...rows.map((r) => r.name.length));
  return `${header}\n${rows.map((r) => `    ${r.name.padEnd(width)}  ${r.cell}`).join("\n")}`;
}
