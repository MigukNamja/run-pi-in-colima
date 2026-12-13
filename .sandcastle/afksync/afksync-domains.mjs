import assert from "node:assert/strict";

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
  assert(announced.every((name) => seen.has(name)), `domainAnnounced hands back the announced names and the set they were deduped into together, and domainStatusRows' canon() asks that set whether a name it read off an outcome line was announced, so a name in the list the set does not carry would be read back as never announced`);
  assert(new Set(announced).size === announced.length, `domainStatusTable prints one row per announced name, and a domain announced twice would be printed twice under two different states`);
  return { announced, seen };
}

export function domainOutcomes(stream, canon) {
  assert(typeof canon === "function", `domainOutcomes keys every outcome it reads by the canon()'d name, because the runner prints a domain's short name and the table looks it up by the name it announced, and the caller handed it ${typeof canon}, so no row would find its outcome`);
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
  assert([...outcomes.values()].every((o) => Object.keys(DOMAIN_STATES).includes(o)), `domainStatusRows turns each outcome into the state a domain was left in by looking it up in DOMAIN_STATES, and this run recorded ${JSON.stringify([...outcomes.values()].filter((o) => !Object.keys(DOMAIN_STATES).includes(o)))}, so a domain that did finish would be printed as still running at the kill`);
  return outcomes;
}

export function domainProgressMarks(stream, canon) {
  assert(typeof canon === "function", `domainProgressMarks keys each mark by the canon()'d name so the row for that domain finds it, and the caller handed it ${typeof canon}, so every progress mark would land under a name no row carries`);
  const marks = new Map();
  for (const line of String(stream ?? "").split("\n")) {
    const m = DOMAIN_PROGRESS_LINE.exec(line);
    if (m) marks.set(canon(m[1]), Number(m[2]));
  }
  assert([...marks.values()].every((s) => Number.isInteger(s) && s >= 0), `domainStatusRows prints a mark as the seconds elapsed the domains runner last reported, so a mark that is not a count of seconds would print a domain as having progressed for no time at all`);
  return marks;
}

export function domainStatusRows(stream) {
  const { announced, seen } = domainAnnounced(stream);
  const canon = (name) => {
    assert(typeof name === "string", `canon() matches a domain name as the runner printed it on an outcome or progress line against the names the runner announced, and a name that is not text would key an outcome no row of the table is looked up by`);
    if (seen.has(name)) return name;
    const prefixed = announced.filter((a) => a.startsWith(`${name} `));
    assert(announced.every((a) => typeof a === "string" && a.length > 0), `canon() answers with one of the announced names and the table looks a row up by the announced name, so an announced name that is not text would hand back a key no row is ever looked up by`);
    return prefixed.length === 1 ? prefixed[0] : name;
  };
  const outcomes = domainOutcomes(stream, canon);
  const marks = domainProgressMarks(stream, canon);
  const rows = announced.map((name) => {
    const outcome = outcomes.get(name);
    const mark = marks.get(name);
    const state = DOMAIN_STATES[outcome] ?? "still running at the kill";
    const markSuffix = Number.isFinite(mark) ? ` — last progress mark ${mark}s elapsed` : outcome ? "" : " — no progress mark yet";
    return { name, cell: `${state}${markSuffix}` };
  });
  assert(rows.length === announced.length, `domainStatusTable prints the state of every domain the runner announced when the run was killed, and canon()'s prefix matching collapsed the ${announced.length} announced names onto ${rows.length} rows, so a domain's state would go unprinted`);
  assert(rows.every((r) => typeof r.name === "string" && r.name.length > 0), `every row is padded out to the widest announced name and printed beside its state, and a row carrying ${JSON.stringify(rows.map((r) => r.name).find((n) => typeof n !== "string" || n.length === 0))} would print a column with no domain in it`);
  return rows;
}

export function domainStatusTable(stream) {
  const header = "Where each domain stood when the verify run was killed:";
  const rows = domainStatusRows(stream);
  assert(rows.every((r) => typeof r.name === "string"), `domainStatusTable pads every announced name out to the widest one with padEnd, and a row whose name is not text would throw where the state of one killed run was owed`);
  if (rows.length === 0) {
    return `${header}\n    (the captured output carries no domains-runner lines — the kill landed before the domains runner announced any domain)`;
  }
  const width = Math.max(...rows.map((r) => r.name.length));
  assert(rows.every((r) => typeof r.cell === "string" && r.cell.length > 0), `every row prints the state its domain was left in when the run was killed, and a row with no state would print a domain the reader has to guess at`);
  return `${header}\n${rows.map((r) => `    ${r.name.padEnd(width)}  ${r.cell}`).join("\n")}`;
}
