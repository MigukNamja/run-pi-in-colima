import assert from "node:assert/strict";

function lineStarts(text) {
  assert(typeof text === "string", `lineStarts indexed ${JSON.stringify(text?.length)} characters of source for line lookup, and it scans that text for newlines — anything else throws before a single line is measured`);
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  assert(starts.every((s, i) => i === 0 || s > starts[i - 1]), `lineStarts indexed ${JSON.stringify(starts.length)} line start(s) in ${JSON.stringify(text.length)} characters, and lineOf binary-searches that list — an entry that is not past the one before it sends the search to a line that does not contain the offset it was asked about`);
  return starts;
}

function lineOf(starts, offset) {
  assert(starts?.length > 0, `lineOf located ${JSON.stringify(offset)} inside ${JSON.stringify(starts?.length)} line start(s), and the search runs between the first and last of them — an empty list answers line 1 for every offset and the whole file reports its first line as the one that ran`);
  assert(Number.isInteger(offset) && offset >= 0, `lineOf located ${JSON.stringify(offset)} inside the source's line starts, and it compares that offset against them — a fractional or negative offset answers a line number the report cannot point at`);
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function markSegmentLines(starts, marks, seg, count) {
  assert(starts?.length > 0, `markSegmentLines marked the lines of the segment ${JSON.stringify(seg.start)}..${JSON.stringify(seg.end)} against ${JSON.stringify(starts?.length)} line start(s), and it looks each end up in that list — an empty list reports every segment as line 1`);
  assert(seg.end > seg.start, `markSegmentLines marked the lines of the segment ${JSON.stringify(seg.start)}..${JSON.stringify(seg.end)}, and it converts both ends to line numbers and marks every line between them — a segment whose end is not past its start marks the coverage of a line it does not span`);
  const l1 = lineOf(starts, seg.start);
  const l2 = lineOf(starts, seg.end - 1);
  for (let l = l1; l <= l2; l++) {
    marks.found[l] = true;
    if (count > 0) marks.hit[l] = true;
  }
}

function consumeStack(valid, idx, stack, segStart) {
  assert(Array.isArray(stack), `consumeStack carried ${JSON.stringify(stack?.length)} open range(s) into the segment starting at ${JSON.stringify(segStart)}, and it pushes onto and pops from that list — anything else throws mid-walk and the whole file loses its coverage`);
  assert(Number.isInteger(idx) && idx >= 0, `consumeStack resumed the range list at ${JSON.stringify(idx)} while covering the segment starting at ${JSON.stringify(segStart)}, and it indexes that list with the value — a negative index reads past the end and the walk misses ranges it should carry`);
  while (idx < valid.length && valid[idx].s <= segStart) {
    stack.push(valid[idx]);
    idx++;
  }
  while (stack.length && stack[stack.length - 1].e <= segStart) stack.pop();
  return idx;
}

function segmentHits(starts, valid) {
  assert(Array.isArray(valid), `segmentHits resolved ${JSON.stringify(valid?.length)} range(s) of ${JSON.stringify(starts?.length)} line start(s), and it walks them in order against that list — anything else throws on the first flatMap and no line is marked`);
  const total = starts.length;
  const hit = new Array(total + 1).fill(false);
  const found = new Array(total + 1).fill(false);
  let idx = 0;
  const stack = [];
  const bounds = [...new Set(valid.flatMap((r) => [r.s, r.e]))].sort((a, b) => a - b);
  for (let bi = 0; bi < bounds.length - 1; bi++) {
    const segStart = bounds[bi];
    const segEnd = bounds[bi + 1];
    idx = consumeStack(valid, idx, stack, segStart);
    if (!stack.length) continue;
    const inner = stack.reduce((a, b) => (b.s >= a.s ? b : a));
    if (inner.e < segEnd) continue;
    markSegmentLines(starts, { hit, found }, { start: segStart, end: segEnd }, inner.c);
  }
  const hits = { hit, found };
  assert(hits.hit.length === total + 1, `segmentHits marked ${JSON.stringify(hits.hit.length)} of ${JSON.stringify(total + 1)} line slots for ${JSON.stringify(valid.length)} range(s), and the caller reads the arrays by line number — a shorter array answers undefined for the file's last lines and they read as never executed`);
  return hits;
}

function lineHits(text, ranges) {
  assert(typeof text === "string", `lineHits measured ${JSON.stringify(text?.length)} characters of source against ${JSON.stringify(ranges?.length)} range(s), and it indexes that text into lines before mapping any range — anything else throws before a line is measured`);
  assert(Array.isArray(ranges), `lineHits measured ${JSON.stringify(ranges?.length)} coverage range(s) against ${JSON.stringify(text?.length)} characters of source, and it filters and sorts that list before resolving it to lines — anything else throws and the file reports no coverage at all`);
  const starts = lineStarts(text);
  const valid = ranges
    .filter((r) => r.endOffset > r.startOffset)
    .map((r) => ({ s: r.startOffset, e: r.endOffset, c: r.count }))
    .sort((a, b) => a.s - b.s || b.e - a.e);
  const { hit, found } = segmentHits(starts, valid);
  const total = text.length > 0 && text.endsWith("\n") ? starts.length - 1 : starts.length;
  return { hit, found, total };
}

export { lineHits };
