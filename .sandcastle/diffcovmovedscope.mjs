import assert from "node:assert/strict";
import { addedTexts, removedLinesByFile, sourcesFor } from "./diffcovremoved.mjs";
import { exemptMoved } from "./diffcovmoved.mjs";

export function movedExemption({ root, base, head, judged, paths }) {
  assert(Array.isArray(paths), `movedExemption looked for a moved-from source among ${typeof paths}, and scoreJudged in diffcov.mjs hands it the deduplicated Moved-from trailers of the landing`);
  assert(judged instanceof Map, `movedExemption compared the moved lines against ${typeof judged}, and judgeDiff builds that map of the diff's own added lines`);
  if (paths.length === 0 || judged.size === 0) return new Map();
  const sources = sourcesFor({ root, base, paths, removed: removedLinesByFile({ root, base, head }) });
  return exemptMoved({ addedByFile: addedTexts({ root, head, judged }), sources });
}

export function movedHint({ root, base, head, judged, uncovered }) {
  assert(Array.isArray(uncovered), `movedHint matched ${typeof uncovered} uncovered lines against the code the landing removed, and scoredVerdict in diffcov.mjs hands it candidateAndUncovered's list of "path:line" entries`);
  assert(judged instanceof Map, `movedHint read the added texts of ${typeof judged}, and judgeDiff builds that map of the diff's own added lines`);
  const removed = removedLinesByFile({ root, base, head });
  const sources = sourcesFor({ root, base, paths: [...removed.keys()].filter((p) => p.endsWith(".mjs") && !p.startsWith(".sandcastle/")), removed });
  if (sources.length === 0) return null;
  const exempt = exemptMoved({ addedByFile: addedTexts({ root, head, judged }), sources });
  const matching = uncovered.filter((u) => exempt.get(u.slice(0, u.lastIndexOf(":")))?.has(Number(u.slice(u.lastIndexOf(":") + 1))));
  if (matching.length === 0) return null;
  const used = sources.filter((s) => s.claimed.some(Boolean)).map((s) => s.path);
  return { matching: matching.length, uncovered: uncovered.length, sources: used };
}

export function hintText(hint) {
  assert(hint === null || hint === undefined || typeof hint === "object", `hintText renders ${JSON.stringify(hint)} as the repair the operator reads, and movedHint answers a hint object or null`);
  if (!hint) return "";
  assert(Number.isInteger(hint.matching) && Number.isInteger(hint.uncovered), `hintText wrote "${hint.matching} of the ${hint.uncovered} uncovered lines" from counts of type ${typeof hint.matching} and ${typeof hint.uncovered}, and a non-count there reads as a repair that names no line`);
  return ` ${hint.matching} of the ${hint.uncovered} uncovered lines match code this landing removed from ${hint.sources.join(", ")} — if the commit only moves that code, add a \`Moved-from: <path>\` trailer naming the source (one trailer per source) so the gate can exempt the moved lines; if the code changed, a test must cover it.`;
}
