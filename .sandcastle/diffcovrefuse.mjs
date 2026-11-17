export function noCaptureVerdict(lcovPath) {
  return {
    verdict: "refuse",
    kind: "unmeasured",
    missingCapture: true,
    lines: [],
    unmeasuredFiles: [],
    shellFiles: [],
    exemptShell: [],
    repair: "the changed-line coverage gate is measured-only (ADR-0060): the capture it scores is missing or unreadable, so it refuses, never passes. Re-run bin/afk.sh's end-of-run sync so the whole-tree gate produces a fresh capture for the judged tree.",
    detail: `no readable capture at ${lcovPath}`,
  };
}

export function untraceableVerdict(shellFiles) {
  return {
    verdict: "refuse",
    kind: "untraceable",
    missingCapture: false,
    lines: [],
    unmeasuredFiles: [],
    shellFiles,
    exemptShell: [],
    repair:
      `the landing touches hand-written shell outside bin/ that no boundary capture can measure (${shellFiles.join(", ")}): the whole-tree capture is node-V8, which cannot emit a .sh record, and the repo's shell tracer normalizes bin/ alone (test/lib/bashcov.sh:100). A test cannot repair this — the line has no measured basis at the boundary at all (ADR-0061). ` +
      `A human lands it: run \`bash bin/lib/afksync.sh --preflight\`, then merge \`afk/staging\` yourself (a human's merge never meets this launcher-only gate, ADR-0060 decision 5). If the file is gate wiring instead, widen SHELL_EXEMPT in afk-run/src/diffcov.mjs with its reason — a deliberate edit, never a bypass.`,
    detail: `untraceable: ${shellFiles.join(", ")} — no tracer for shell outside bin/ at the boundary (needs a human landing)`,
  };
}

export function unmeasuredVerdict(unmeasuredFiles) {
  const why = [
    `the capture has no measured basis for ${unmeasuredFiles.join(", ")} — the file is absent from the lcov or its record has no DA rows, so the gate refuses instead of guessing`,
  ];
  return {
    verdict: "refuse",
    kind: "unmeasured",
    missingCapture: false,
    lines: [],
    unmeasuredFiles,
    shellFiles: [],
    exemptShell: [],
    repair: `${why.join("; ")} — a did-not-run outcome is a failure at a gate, never a pass (ADR-0047). The repair is a test whose run executes the file (it must appear in the capture with DA rows), committed to afk/staging.`,
    detail: `unmeasured: ${unmeasuredFiles.join(", ")}`,
  };
}

export function uncoveredVerdict(uncovered) {
  const n = uncovered.length;
  return {
    verdict: "refuse",
    kind: "coverage",
    missingCapture: false,
    lines: uncovered,
    unmeasuredFiles: [],
    shellFiles: [],
    exemptShell: [],
    repair: `the changed-line coverage gate refuses (the rule is #640's, ADR-0060): ${n} added candidate line${n === 1 ? "" : "s"} in the landing's diff never executed under the suite's capture: ${uncovered.join(", ")}. The repair is a test that executes the named lines, committed to afk/staging — the next boundary re-runs the gate and lands.`,
    detail: `${n} uncovered changed line${n === 1 ? "" : "s"}`,
  };
}

export function foreignBasisVerdict({ foreignPaths, foreignContent, treeish }) {
  const named = [
    foreignPaths.length > 0 ? `SF path${foreignPaths.length === 1 ? "" : "s"} absent from the judged tree: ${foreignPaths.join(", ")}` : null,
    foreignContent.length > 0 ? `measured span${foreignContent.length === 1 ? "" : "s"} beyond the judged tree's own file: ${foreignContent.join("; ")}` : null,
  ]
    .filter(Boolean)
    .join("; ");
  return {
    verdict: "refuse",
    kind: "unmeasured",
    missingCapture: false,
    lines: [],
    unmeasuredFiles: [],
    foreignPaths,
    foreignContent,
    shellFiles: [],
    exemptShell: [],
    repair:
      `the capture record is not the judged tree's own (${named}) — the #663 key-verify refuses to score a basis grown over a different tree or worktree. ` +
      `Re-run bin/afk.sh's end-of-run sync so the whole-tree gate produces a fresh capture for the judged tree in its own throwaway worktree; ` +
      `capture repros must run in a throwaway worktree with a scratch key, never at the host-tree root.`,
    detail: `foreign capture basis against ${treeish}`,
  };
}
