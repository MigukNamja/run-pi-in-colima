import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { SRC } from "./diffcov-fixture.mjs";

const { emptyDiffVerdict, passVerdict, scopeCheckVerdict } = await import(join(SRC, "diffcovpass.mjs"));
const { noCaptureVerdict, untraceableVerdict, unmeasuredVerdict, uncoveredVerdict, foreignBasisVerdict } = await import(join(SRC, "diffcovrefuse.mjs"));
const { invalidTrailerVerdict } = await import(join(SRC, "diffcovtrailers.mjs"));

const SKIPPED = { nonCandidates: 2, outOfScope: 1, twinsRemapped: 0 };
const SKIPPED_EXEMPT = { nonCandidates: 2, outOfScope: 1, twinsRemapped: 0, exemptShell: 3 };

const CASES = [
  [
    "emptyDiffVerdict with no exempt wiring and a readable capture",
    () => emptyDiffVerdict({"nonCandidates":2,"outOfScope":1,"twinsRemapped":0}, true, []),
    "{\"verdict\":\"pass\",\"kind\":null,\"missingCapture\":false,\"lines\":[],\"unmeasuredFiles\":[],\"shellFiles\":[],\"exemptShell\":[],\"judged\":{\"files\":0,\"lines\":0},\"skipped\":{\"nonCandidates\":2,\"outOfScope\":1,\"twinsRemapped\":0},\"repair\":null,\"detail\":\"the diff adds no in-scope file — 1 added line outside the judged set or exempt wiring (capture present)\"}",
  ],
  [
    "emptyDiffVerdict with exempt wiring and no capture",
    () => emptyDiffVerdict({"nonCandidates":2,"outOfScope":1,"twinsRemapped":0,"exemptShell":3}, false, [".github/scripts/verifylocallib/steps.sh"]),
    "{\"verdict\":\"pass\",\"kind\":null,\"missingCapture\":false,\"lines\":[],\"unmeasuredFiles\":[],\"shellFiles\":[],\"exemptShell\":[\".github/scripts/verifylocallib/steps.sh\"],\"judged\":{\"files\":0,\"lines\":0},\"skipped\":{\"nonCandidates\":2,\"outOfScope\":1,\"twinsRemapped\":0,\"exemptShell\":3},\"repair\":null,\"detail\":\"the diff adds no in-scope file — 4 added lines outside the judged set or exempt wiring (no capture); .github/scripts/verifylocallib/steps.sh is exempt wiring\"}",
  ],
  [
    "passVerdict over one judged file",
    () => passVerdict({ judgedSize: 1, judgedCandidates: 2, skipped: {"nonCandidates":2,"outOfScope":1,"twinsRemapped":0}, lcovPath: "capture.info", exemptShell: [] }),
    "{\"verdict\":\"pass\",\"kind\":null,\"missingCapture\":false,\"lines\":[],\"unmeasuredFiles\":[],\"shellFiles\":[],\"exemptShell\":[],\"judged\":{\"files\":1,\"lines\":2},\"skipped\":{\"nonCandidates\":2,\"outOfScope\":1,\"twinsRemapped\":0},\"repair\":null,\"detail\":\"2 candidate lines across 1 in-scope .mjs file — every added line measured covered by capture.info\"}",
  ],
  [
    "scopeCheckVerdict with no untraceable shell",
    () => scopeCheckVerdict({ shellFiles: [], exemptShell: [], judged: { files: 3, lines: 0 } }),
    "{\"verdict\":\"pass\",\"kind\":null,\"missingCapture\":false,\"lines\":[],\"unmeasuredFiles\":[],\"shellFiles\":[],\"exemptShell\":[],\"judged\":{\"files\":3,\"lines\":0},\"skipped\":{\"nonCandidates\":0,\"outOfScope\":0,\"twinsRemapped\":0,\"exemptShell\":0},\"repair\":null,\"detail\":\"scope check only (no capture scored): 3 in-scope .mjs files need a measured capture, no untraceable shell\"}",
  ],
  [
    "noCaptureVerdict naming the missing capture",
    () => noCaptureVerdict("nope/js-lcov.info"),
    "{\"verdict\":\"refuse\",\"kind\":\"unmeasured\",\"missingCapture\":true,\"lines\":[],\"unmeasuredFiles\":[],\"shellFiles\":[],\"exemptShell\":[],\"repair\":\"the changed-line coverage gate is measured-only: the capture it scores is missing or unreadable, so it refuses, never passes. Re-run bin/afk.sh's end-of-run sync so the whole-tree gate produces a fresh capture for the judged tree.\",\"detail\":\"no readable capture at nope/js-lcov.info\"}",
  ],
  [
    "untraceableVerdict over a hand-written shell file",
    () => untraceableVerdict(["scripts/run.sh"]),
    "{\"verdict\":\"refuse\",\"kind\":\"untraceable\",\"missingCapture\":false,\"lines\":[],\"unmeasuredFiles\":[],\"shellFiles\":[\"scripts/run.sh\"],\"exemptShell\":[],\"repair\":\"the landing touches hand-written shell outside bin/ that no boundary capture can measure (scripts/run.sh): the whole-tree capture is node-V8, which cannot emit a .sh record, and the repo's shell tracer normalizes bin/ alone (harness/lib/bashcov.sh:100). A test cannot repair this — the line has no measured basis at the boundary at all. A human lands it: run `bash bin/lib/afksync.sh --preflight`, then merge `afk/staging` yourself (a human's merge never meets this launcher-only gate). If the file is gate wiring instead, widen SHELL_EXEMPT in afk-run/src/diffcovscope.mjs with its reason — a deliberate edit, never a bypass.\",\"detail\":\"untraceable: scripts/run.sh — no tracer for shell outside bin/ at the boundary (needs a human landing)\"}",
  ],
  [
    "unmeasuredVerdict over one judged file",
    () => unmeasuredVerdict(["src/mod7.mjs"]),
    "{\"verdict\":\"refuse\",\"kind\":\"unmeasured\",\"missingCapture\":false,\"lines\":[],\"unmeasuredFiles\":[\"src/mod7.mjs\"],\"shellFiles\":[],\"exemptShell\":[],\"repair\":\"the capture has no measured basis for src/mod7.mjs — the file is absent from the lcov or its record has no DA rows, so the gate refuses instead of guessing — a did-not-run outcome is a failure at a gate, never a pass. The repair is a test whose run executes the file (it must appear in the capture with DA rows), committed to afk/staging.\",\"detail\":\"unmeasured: src/mod7.mjs\"}",
  ],
  [
    "uncoveredVerdict over two uncovered lines",
    () => uncoveredVerdict(["src/mod5.mjs:2", "src/mod5.mjs:3"]),
    "{\"verdict\":\"refuse\",\"kind\":\"coverage\",\"missingCapture\":false,\"lines\":[\"src/mod5.mjs:2\",\"src/mod5.mjs:3\"],\"unmeasuredFiles\":[],\"shellFiles\":[],\"exemptShell\":[],\"repair\":\"the changed-line coverage gate refuses (the rule is #640's): 2 added candidate lines in the landing's diff never executed under the suite's capture: src/mod5.mjs:2, src/mod5.mjs:3. The repair is a test that executes the named lines, committed to afk/staging — the next boundary re-runs the gate and lands.\",\"detail\":\"2 uncovered changed lines\"}",
  ],
  [
    "uncoveredVerdict over one uncovered line",
    () => uncoveredVerdict(["src/mod6.mjs:3"]),
    "{\"verdict\":\"refuse\",\"kind\":\"coverage\",\"missingCapture\":false,\"lines\":[\"src/mod6.mjs:3\"],\"unmeasuredFiles\":[],\"shellFiles\":[],\"exemptShell\":[],\"repair\":\"the changed-line coverage gate refuses (the rule is #640's): 1 added candidate line in the landing's diff never executed under the suite's capture: src/mod6.mjs:3. The repair is a test that executes the named lines, committed to afk/staging — the next boundary re-runs the gate and lands.\",\"detail\":\"1 uncovered changed line\"}",
  ],
  [
    "foreignBasisVerdict over foreign SF paths only",
    () => foreignBasisVerdict({ foreignPaths: ["elsewhere/ghost.mjs"], foreignContent: [], treeish: "abc1234" }),
    "{\"verdict\":\"refuse\",\"kind\":\"unmeasured\",\"missingCapture\":false,\"lines\":[],\"unmeasuredFiles\":[],\"foreignPaths\":[\"elsewhere/ghost.mjs\"],\"foreignContent\":[],\"shellFiles\":[],\"exemptShell\":[],\"repair\":\"the capture record is not the judged tree's own (SF path absent from the judged tree: elsewhere/ghost.mjs) — the #663 key-verify refuses to score a basis grown over a different tree or worktree. Re-run bin/afk.sh's end-of-run sync so the whole-tree gate produces a fresh capture for the judged tree in its own throwaway worktree; capture repros must run in a throwaway worktree with a scratch key, never at the host-tree root.\",\"detail\":\"foreign capture basis against abc1234\"}",
  ],
  [
    "foreignBasisVerdict over foreign measured spans only",
    () => foreignBasisVerdict({ foreignPaths: [], foreignContent: ["src/mod5.mjs lines 1-9"], treeish: "the working tree" }),
    "{\"verdict\":\"refuse\",\"kind\":\"unmeasured\",\"missingCapture\":false,\"lines\":[],\"unmeasuredFiles\":[],\"foreignPaths\":[],\"foreignContent\":[\"src/mod5.mjs lines 1-9\"],\"shellFiles\":[],\"exemptShell\":[],\"repair\":\"the capture record is not the judged tree's own (measured span beyond the judged tree's own file: src/mod5.mjs lines 1-9) — the #663 key-verify refuses to score a basis grown over a different tree or worktree. Re-run bin/afk.sh's end-of-run sync so the whole-tree gate produces a fresh capture for the judged tree in its own throwaway worktree; capture repros must run in a throwaway worktree with a scratch key, never at the host-tree root.\",\"detail\":\"foreign capture basis against the working tree\"}",
  ],
  [
    "invalidTrailerVerdict over one invalid trailer",
    () => invalidTrailerVerdict([{ path: "src/mod5.mjs", why: "not present at the landing base" }]),
    "{\"verdict\":\"refuse\",\"kind\":\"coverage\",\"missingCapture\":false,\"lines\":[],\"unmeasuredFiles\":[],\"shellFiles\":[],\"exemptShell\":[],\"invalidMovedFrom\":[{\"path\":\"src/mod5.mjs\",\"why\":\"not present at the landing base\"}],\"repair\":\"the landing carries a Moved-from trailer the gate cannot honour: \\\"src/mod5.mjs\\\" (not present at the landing base). A trailer names one repo-relative path of a judged .mjs file that exists at the landing base — no glob, no absolute path, no directory — and it passes nothing by itself: only lines that equal lines removed from that file in the same landing are exempt. Fix or drop the trailer, commit, and the next boundary re-runs the gate.\",\"detail\":\"invalid Moved-from trailer: src/mod5.mjs\"}",
  ],
];

test("#2216 every verdict constructor serializes byte-for-byte as its golden record — keys, order and values", () => {
  for (const [name, build, golden] of CASES) {
    assert.equal(JSON.stringify(build()), golden, `${name} drifted from its golden record`);
  }
});
