import assert from "node:assert/strict";
import { makeVerdict } from "./diffcovdiff.mjs";

export function noCaptureVerdict(lcovPath) {
  assert(typeof lcovPath === "string", `noCaptureVerdict names ${JSON.stringify(lcovPath)} as the capture that is missing, and earlyRefusal in diffcov.mjs hands it the --lcov path it resolved against the judged tree`);
  assert(lcovPath.length > 0, `noCaptureVerdict was asked to refuse a run whose capture path is empty, and the detail it prints would name no file for the operator to look for`);
  return makeVerdict(
    { verdict: "refuse", kind: "unmeasured", missingCapture: true, lines: [], unmeasuredFiles: [], shellFiles: [], exemptShell: [] },
    {
      repair: "the changed-line coverage gate is measured-only: the capture it scores is missing or unreadable, so it refuses, never passes. Re-run bin/afk.sh's end-of-run sync so the whole-tree gate produces a fresh capture for the judged tree.",
      detail: `no readable capture at ${lcovPath}`,
    },
  );
}

export function untraceableVerdict(shellFiles) {
  assert(Array.isArray(shellFiles), `untraceableVerdict lists ${typeof shellFiles} as the shell files no capture can measure, and its two callers take that list out of judgeDiff's answer`);
  assert(shellFiles.length > 0, `untraceableVerdict was asked to refuse a landing that touches no untraceable shell, and the repair it hands the human would name no file to land`);
  return makeVerdict(
    { verdict: "refuse", kind: "untraceable", missingCapture: false, lines: [], unmeasuredFiles: [], shellFiles, exemptShell: [] },
    {
      repair:
        `the landing touches hand-written shell outside bin/ that no boundary capture can measure (${shellFiles.join(", ")}): the whole-tree capture is node-V8, which cannot emit a .sh record, and the repo's shell tracer normalizes bin/ alone (harness/lib/bashcov.sh:100). A test cannot repair this — the line has no measured basis at the boundary at all. ` +
        `A human lands it: run \`bash bin/lib/afksync.sh --preflight\`, then merge \`afk/staging\` yourself (a human's merge never meets this launcher-only gate). If the file is gate wiring instead, widen SHELL_EXEMPT in afk-run/src/diffcovscope.mjs with its reason — a deliberate edit, never a bypass.`,
      detail: `untraceable: ${shellFiles.join(", ")} — no tracer for shell outside bin/ at the boundary (needs a human landing)`,
    },
  );
}

export function unmeasuredVerdict(unmeasuredFiles) {
  assert(Array.isArray(unmeasuredFiles), `unmeasuredVerdict lists ${typeof unmeasuredFiles} as the judged files the capture never measured, and scoredVerdict in diffcov.mjs hands it candidateAndUncovered's own list`);
  assert(unmeasuredFiles.every((p) => typeof p === "string" && p.length > 0), `unmeasuredVerdict was handed the unmeasured files ${JSON.stringify(unmeasuredFiles)}, and the repair names each one as the file a test must execute`);
  const why = [
    `the capture has no measured basis for ${unmeasuredFiles.join(", ")} — the file is absent from the lcov or its record has no DA rows, so the gate refuses instead of guessing`,
  ];
  return makeVerdict(
    { verdict: "refuse", kind: "unmeasured", missingCapture: false, lines: [], unmeasuredFiles, shellFiles: [], exemptShell: [] },
    {
      repair: `${why.join("; ")} — a did-not-run outcome is a failure at a gate, never a pass. The repair is a test whose run executes the file (it must appear in the capture with DA rows), committed to afk/staging.`,
      detail: `unmeasured: ${unmeasuredFiles.join(", ")}`,
    },
  );
}

export function uncoveredVerdict(uncovered) {
  assert(Array.isArray(uncovered), `uncoveredVerdict counts ${typeof uncovered} added lines the suite never executed, and scoredVerdict in diffcov.mjs hands it candidateAndUncovered's list of uncovered lines`);
  assert(uncovered.every((u) => /^[^\s]+:\d+$/.test(u)), `uncoveredVerdict was handed the uncovered lines ${JSON.stringify(uncovered)}, and the repair tells the operator to test each one by its "path:line"`);
  const n = uncovered.length;
  return makeVerdict(
    { verdict: "refuse", kind: "coverage", missingCapture: false, lines: uncovered, unmeasuredFiles: [], shellFiles: [], exemptShell: [] },
    {
      repair: `the changed-line coverage gate refuses (the rule is #640's): ${n} added candidate line${n === 1 ? "" : "s"} in the landing's diff never executed under the suite's capture: ${uncovered.join(", ")}. The repair is a test that executes the named lines, committed to afk/staging — the next boundary re-runs the gate and lands.`,
      detail: `${n} uncovered changed line${n === 1 ? "" : "s"}`,
    },
  );
}

export function foreignBasisVerdict({ foreignPaths, foreignContent, treeish }) {
  assert(Array.isArray(foreignPaths) && Array.isArray(foreignContent), `foreignBasisVerdict was handed the foreign basis as ${typeof foreignPaths} and ${typeof foreignContent}, and foreignBasisInTree in diffcovjudge.mjs answers both lists`);
  assert(foreignPaths.length + foreignContent.length > 0, `foreignBasisVerdict was asked to refuse the capture against ${JSON.stringify(treeish)} while naming nothing foreign, and the repair would tell the operator to re-run a sync for a basis that looks clean`);
  assert(typeof treeish === "string" && treeish.length > 0, `foreignBasisVerdict prints the refusal against ${JSON.stringify(treeish)}, and foreignRefusal in diffcov.mjs passes the --head treeish or the words for the working tree`);
  const named = [
    foreignPaths.length > 0 ? `SF path${foreignPaths.length === 1 ? "" : "s"} absent from the judged tree: ${foreignPaths.join(", ")}` : null,
    foreignContent.length > 0 ? `measured span${foreignContent.length === 1 ? "" : "s"} beyond the judged tree's own file: ${foreignContent.join("; ")}` : null,
  ]
    .filter(Boolean)
    .join("; ");
  return makeVerdict(
    { verdict: "refuse", kind: "unmeasured", missingCapture: false, lines: [], unmeasuredFiles: [] },
    {
      foreignPaths,
      foreignContent,
      shellFiles: [],
      exemptShell: [],
      repair:
        `the capture record is not the judged tree's own (${named}) — the #663 key-verify refuses to score a basis grown over a different tree or worktree. ` +
        `Re-run bin/afk.sh's end-of-run sync so the whole-tree gate produces a fresh capture for the judged tree in its own throwaway worktree; ` +
        `capture repros must run in a throwaway worktree with a scratch key, never at the host-tree root.`,
      detail: `foreign capture basis against ${treeish}`,
    },
  );
}
