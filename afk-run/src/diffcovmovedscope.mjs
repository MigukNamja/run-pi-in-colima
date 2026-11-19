import { addedTexts, removedLinesByFile, sourcesFor } from "./diffcovremoved.mjs";
import { exemptMoved } from "./diffcovmoved.mjs";

export function movedExemption({ root, base, head, judged, paths }) {
  if (paths.length === 0 || judged.size === 0) return new Map();
  const sources = sourcesFor({ root, base, paths, removed: removedLinesByFile({ root, base, head }) });
  return exemptMoved({ addedByFile: addedTexts({ root, head, judged }), sources });
}

export function movedHint({ root, base, head, judged, uncovered }) {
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
  if (!hint) return "";
  return ` ${hint.matching} of the ${hint.uncovered} uncovered lines match code this landing removed from ${hint.sources.join(", ")} — if the commit only moves that code, add a \`Moved-from: <path>\` trailer naming the source (one trailer per source) so the gate can exempt the moved lines; if the code changed, a test must cover it.`;
}
