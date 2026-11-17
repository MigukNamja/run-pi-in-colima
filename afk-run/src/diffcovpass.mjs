import { untraceableVerdict } from "./diffcovrefuse.mjs";

export function emptyDiffVerdict(skipped, lcovReadable, lcovPath, exemptShell = []) {
  const exempt = exemptShell.length > 0 ? `; ${exemptShell.join(", ")} is exempt wiring (ADR-0061)` : "";
  const outside = skipped.outOfScope + (skipped.exemptShell ?? 0);
  return {
    verdict: "pass",
    kind: null,
    missingCapture: false,
    lines: [],
    unmeasuredFiles: [],
    shellFiles: [],
    exemptShell,
    judged: { files: 0, lines: 0 },
    skipped,
    repair: null,
    detail: `the diff adds no in-scope file — ${outside} added line${outside === 1 ? "" : "s"} outside the judged set or exempt wiring (${lcovReadable ? "capture present" : "no capture"})${exempt}`,
  };
}

export function passVerdict({ judgedSize, judgedCandidates, skipped, lcovPath, exemptShell }) {
  const exempt = exemptShell.length > 0 ? `; ${exemptShell.join(", ")} is exempt wiring (ADR-0061)` : "";
  return {
    verdict: "pass",
    kind: null,
    missingCapture: false,
    lines: [],
    unmeasuredFiles: [],
    shellFiles: [],
    exemptShell,
    judged: { files: judgedSize, lines: judgedCandidates },
    skipped,
    repair: null,
    detail: `${judgedCandidates} candidate line${judgedCandidates === 1 ? "" : "s"} across ${judgedSize} in-scope .mjs file${judgedSize === 1 ? "" : "s"} — every added line measured covered by ${lcovPath}${exempt}`,
  };
}

export function scopeCheckVerdict({ shellFiles, exemptShell, judged }) {
  if (shellFiles.length > 0) return untraceableVerdict(shellFiles);
  const exempt = exemptShell.length > 0 ? `; ${exemptShell.join(", ")} is exempt wiring (ADR-0061)` : "";
  return {
    verdict: "pass",
    kind: null,
    missingCapture: false,
    lines: [],
    unmeasuredFiles: [],
    shellFiles: [],
    exemptShell,
    judged,
    skipped: { nonCandidates: 0, outOfScope: 0, twinsRemapped: 0, exemptShell: 0 },
    repair: null,
    detail: `scope check only (no capture scored): ${judged.files} in-scope .mjs file${judged.files === 1 ? "" : "s"} need a measured capture, no untraceable shell${exempt}`,
  };
}
