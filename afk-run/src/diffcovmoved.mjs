export const MIN_RUN = 3;
export const MIN_ALNUM = 20;

const norm = (s) => s.trim();
const alnum = (s) => (s.match(/[A-Za-z0-9]/g) ?? []).length;

export function addedRuns(added) {
  const runs = [];
  for (const { line, text } of added) {
    const last = runs[runs.length - 1];
    if (last && last[last.length - 1].line === line - 1) last.push({ line, text: norm(text) });
    else runs.push([{ line, text: norm(text) }]);
  }
  return runs;
}

function longestMatch(run, p, src) {
  let best = { len: 0, q: -1 };
  for (const q of src.byText.get(run[p].text) ?? []) {
    let k = 0;
    while (p + k < run.length && q + k < src.lines.length && src.removed[q + k] && !src.claimed[q + k] && src.lines[q + k] === run[p + k].text) k++;
    if (k > best.len) best = { len: k, q };
  }
  return best;
}

export function makeSource(baseText, removedOldLines) {
  const lines = baseText.split("\n").map(norm);
  const removed = lines.map((_, i) => removedOldLines.has(i + 1));
  const byText = new Map();
  lines.forEach((t, i) => byText.set(t, [...(byText.get(t) ?? []), i]));
  return { lines, removed, claimed: lines.map(() => false), byText };
}

function bestSegment(run, p, sources) {
  let best = { len: 0, q: -1, src: null };
  for (const src of sources) {
    const m = longestMatch(run, p, src);
    if (m.len > best.len) best = { ...m, src };
  }
  return best;
}

function creditsRun(best, run, p) {
  const seg = best.len ? run.slice(p, p + best.len) : [];
  return best.len >= MIN_RUN && alnum(seg.map((l) => l.text).join("")) >= MIN_ALNUM ? seg : null;
}

function exemptRun(run, sources, into) {
  let p = 0;
  while (p < run.length) {
    const best = bestSegment(run, p, sources);
    const seg = creditsRun(best, run, p);
    if (!seg) {
      p += 1;
      continue;
    }
    for (let k = 0; k < best.len; k++) best.src.claimed[best.q + k] = true;
    for (const l of seg) into.add(l.line);
    p += best.len;
  }
}

export function exemptMoved({ addedByFile, sources }) {
  const exempt = new Map();
  for (const [path, added] of addedByFile) {
    const set = new Set();
    for (const run of addedRuns(added)) exemptRun(run, sources, set);
    if (set.size > 0) exempt.set(path, set);
  }
  return exempt;
}
