import assert from "node:assert/strict";

export const MIN_RUN = 3;
export const MIN_ALNUM = 20;

const norm = (s) => {
  assert(typeof s === "string", `norm trims ${JSON.stringify(s)} before it is compared with a base line, and addedRuns and makeSource both normalize their side through it`);
  assert(!s.includes("\n"), `norm was handed ${JSON.stringify(s)}, which spans more than one source line; a line of two would be compared against a base line and could credit a move that never happened`);
  return s.trim();
};
const alnum = (s) => {
  assert(typeof s === "string", `alnum counts ${JSON.stringify(s)} against the alphanumeric floor, and creditsRun joins the credited segment's own lines into one string to count it`);
  const count = (s.match(/[A-Za-z0-9]/g) ?? []).length;
  assert(count <= s.length, `alnum counted ${count} alphanumeric characters in the ${s.length} characters of ${JSON.stringify(s)}, and a count above the text's own length would clear the ${MIN_ALNUM}-character floor on boilerplate`);
  return count;
};

export function addedRuns(added) {
  assert(Array.isArray(added), `addedRuns groups ${typeof added} into consecutive runs, and exemptMoved hands it the rows addedTexts recorded for one file`);
  const runs = [];
  for (const { line, text } of added) {
    assert(Number.isInteger(line), `addedRuns grouped the added line ${JSON.stringify(line)} into a run, and it decides whether the next row continues that run by comparing line numbers`);
    const last = runs[runs.length - 1];
    if (last && last[last.length - 1].line === line - 1) last.push({ line, text: norm(text) });
    else runs.push([{ line, text: norm(text) }]);
  }
  return runs;
}

function longestMatch(run, p, src) {
  assert(src.byText instanceof Map, `longestMatch looked the added text up in ${typeof src.byText}, and makeSource indexes the base file's lines by text into that map`);
  assert(p >= 0 && p < run.length, `longestMatch started the match at the offset ${JSON.stringify(p)} of a ${run.length}-line run, and exemptRun only asks it while the run still has a line left to credit`);
  let best = { len: 0, q: -1 };
  for (const q of src.byText.get(run[p].text) ?? []) {
    let k = 0;
    while (p + k < run.length && q + k < src.lines.length && src.removed[q + k] && !src.claimed[q + k] && src.lines[q + k] === run[p + k].text) k++;
    if (k > best.len) best = { len: k, q };
  }
  return best;
}

export function makeSource(baseText, removedOldLines) {
  assert(typeof baseText === "string", `makeSource splits ${typeof baseText} into the base file's lines, and sourcesFor hands it the text of one source lineTexts read at the landing base`);
  assert(removedOldLines instanceof Set, `makeSource marks ${typeof removedOldLines} as the removed old lines, and sourcesFor takes that set out of removedLinesByFile's map`);
  const lines = baseText.split("\n").map(norm);
  const removed = lines.map((_, i) => removedOldLines.has(i + 1));
  const byText = new Map();
  lines.forEach((t, i) => byText.set(t, [...(byText.get(t) ?? []), i]));
  const claimed = lines.map(() => false);
  assert(removed.length === lines.length && claimed.length === lines.length, `makeSource built ${lines.length} base lines with ${removed.length} removed flags and ${claimed.length} claims, and longestMatch and exemptRun index all three by the same line number`);
  return { lines, removed, claimed, byText };
}

function bestSegment(run, p, sources) {
  assert(Array.isArray(sources), `bestSegment looked for the longest match across ${typeof sources}, and exemptRun walks the sources the moved exemption was built from`);
  let best = { len: 0, q: -1, src: null };
  for (const src of sources) {
    const m = longestMatch(run, p, src);
    if (m.len > best.len) best = { ...m, src };
  }
  assert(best.src === null || sources.includes(best.src), `bestSegment took its best match from a source that is not among the ${sources.length} it was given, and the caller claims lines in that source's own arrays`);
  return best;
}

function creditsRun(best, run, p) {
  assert(Number.isInteger(best.len) && best.len >= 0, `creditsRun weighed a match of ${JSON.stringify(best.len)} lines against the ${MIN_RUN}-line floor, and longestMatch counts that length`);
  const seg = best.len ? run.slice(p, p + best.len) : [];
  assert(seg === null || seg.length === best.len, `creditsRun took ${seg.length} lines from a match it counted at ${best.len}, and exemptRun claims exactly best.len base lines for it — a short segment would claim lines that were never matched`);
  return best.len >= MIN_RUN && alnum(seg.map((l) => l.text).join("")) >= MIN_ALNUM ? seg : null;
}

function exemptRun(run, sources, into) {
  assert(Array.isArray(run), `exemptRun walks ${typeof run} line by line, and addedRuns answers one array of runs per file`);
  assert(into instanceof Set, `exemptRun credits ${typeof into} with the exempted lines, and exemptMoved builds one set per file to answer`);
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
  assert(addedByFile instanceof Map, `exemptMoved walks ${typeof addedByFile} as the added lines per file, and both callers hand it addedTexts' answer`);
  assert(Array.isArray(sources), `exemptMoved credits ${typeof sources} as the base sources, and sourcesFor answers that array for the paths the landing removed lines from`);
  const exempt = new Map();
  for (const [path, added] of addedByFile) {
    const set = new Set();
    for (const run of addedRuns(added)) exemptRun(run, sources, set);
    if (set.size > 0) exempt.set(path, set);
  }
  return exempt;
}
