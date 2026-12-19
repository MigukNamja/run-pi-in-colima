import assert from "node:assert/strict";
import { makeVerdict } from "./diffcovdiff.mjs";
import { untraceableVerdict } from "./diffcovrefuse.mjs";

export function emptyDiffVerdict(skipped, lcovReadable, exemptShell = []) {
  assert(typeof skipped === "object" && skipped !== null && Number.isInteger(skipped.outOfScope) && Number.isInteger(skipped.exemptShell ?? 0), `emptyDiffVerdict counted ${JSON.stringify(skipped?.outOfScope)} out-of-scope and ${JSON.stringify(skipped?.exemptShell ?? 0)} exempt lines out of the tally judgeDiff built, and the detail is the only record of what the diff did add`);
  assert(typeof lcovReadable === "boolean", `emptyDiffVerdict reports the capture as ${JSON.stringify(lcovReadable)}, and readLcovBasis answers whether the operator's --lcov could be read at all`);
  assert(Array.isArray(exemptShell), `emptyDiffVerdict lists ${typeof exemptShell} as the exempt wiring the diff touched, and judgeDiff collects those paths into an array`);
  const exempt = exemptShell.length > 0 ? `; ${exemptShell.join(", ")} is exempt wiring` : "";
  const outside = skipped.outOfScope + (skipped.exemptShell ?? 0);
  return makeVerdict(
    { verdict: "pass", kind: null, missingCapture: false, lines: [], unmeasuredFiles: [], shellFiles: [], exemptShell },
    {
      judged: { files: 0, lines: 0 },
      skipped,
      repair: null,
      detail: `the diff adds no in-scope file — ${outside} added line${outside === 1 ? "" : "s"} outside the judged set or exempt wiring (${lcovReadable ? "capture present" : "no capture"})${exempt}`,
    },
  );
}

export function passVerdict({ judgedSize, judgedCandidates, skipped, lcovPath, exemptShell }) {
  assert(Number.isInteger(judgedSize) && Number.isInteger(judgedCandidates), `passVerdict counted ${JSON.stringify(judgedSize)} files and ${JSON.stringify(judgedCandidates)} candidate lines as covered, and that pair is the whole evidence the pass rests on`);
  assert(typeof lcovPath === "string" && lcovPath.length > 0, `passVerdict says the added lines were measured covered by ${JSON.stringify(lcovPath)}, and a blank there names no capture for the operator to check`);
  assert(Array.isArray(exemptShell), `passVerdict lists ${typeof exemptShell} as the exempt wiring it passed over, and judgeDiff collects those paths into an array`);
  const exempt = exemptShell.length > 0 ? `; ${exemptShell.join(", ")} is exempt wiring` : "";
  return makeVerdict(
    { verdict: "pass", kind: null, missingCapture: false, lines: [], unmeasuredFiles: [], shellFiles: [], exemptShell },
    {
      judged: { files: judgedSize, lines: judgedCandidates },
      skipped,
      repair: null,
      detail: `${judgedCandidates} candidate line${judgedCandidates === 1 ? "" : "s"} across ${judgedSize} in-scope .mjs file${judgedSize === 1 ? "" : "s"} — every added line measured covered by ${lcovPath}${exempt}`,
    },
  );
}

export function scopeCheckVerdict({ shellFiles, exemptShell, judged }) {
  assert(Array.isArray(shellFiles) && Array.isArray(exemptShell), `scopeCheckVerdict was handed ${typeof shellFiles} shell files and ${typeof exemptShell} exempt ones, and scopeCheck in diffcov.mjs passes judgeDiff's own two lists`);
  assert(Number.isInteger(judged?.files), `scopeCheckVerdict reports ${JSON.stringify(judged?.files)} in-scope files needing a capture, and the scope check's only result is that count`);
  if (shellFiles.length > 0) return untraceableVerdict(shellFiles);
  const exempt = exemptShell.length > 0 ? `; ${exemptShell.join(", ")} is exempt wiring` : "";
  return makeVerdict(
    { verdict: "pass", kind: null, missingCapture: false, lines: [], unmeasuredFiles: [], shellFiles: [], exemptShell },
    {
      judged,
      skipped: { nonCandidates: 0, outOfScope: 0, twinsRemapped: 0, exemptShell: 0 },
      repair: null,
      detail: `scope check only (no capture scored): ${judged.files} in-scope .mjs file${judged.files === 1 ? "" : "s"} need a measured capture, no untraceable shell${exempt}`,
    },
  );
}
