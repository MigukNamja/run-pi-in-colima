import assert from "node:assert/strict";

const MEASURED_EXT = ".mjs";

const EXCLUDED_SEGMENTS = ["node_modules/", "test/", "fixtures/", "dist/", "coverage/"];

const EXCLUDED_PREFIXES = ["harness/", "guards/", "payload/"];

export const MJS_RE = /\.mjs$/;

const SHELL_RE = /\.sh$/;

const OUT_OF_SCOPE_PREFIXES = ["bin/"];

export const SHELL_EXEMPT = new Map([
  [
    ".github/scripts/verify-local.sh",
    "the local mirror's own step list — every gate step is wired here, so refusing it would refuse the act of adding a gate; executed by .github/scripts/test/verifylocal.test.mjs at 33 invocation sites",
  ],
  [
    ".github/scripts/verifylocallib/registry.sh",
    "the step registry the mirror's entry sources, split out of verify-local.sh; executed by .github/scripts/test/verifylocal.test.mjs and guards/stepregistry.test.mjs on every run",
  ],
  [
    ".github/scripts/verifylocallib/lanes.sh",
    "the dispatch and lane machinery split out of verify-local.sh the same way; executed by .github/scripts/test/verifylocal.test.mjs, verifylocal-orchestration.test.mjs and verifylocal-lane.test.mjs on every run",
  ],
  [
    ".github/scripts/verifylocallib/steps.sh",
    "the step bodies the mirror's entry sources, split out of verify-local.sh by #666; executed by test/verifylocal.test.mjs wherever it runs a step",
  ],
  [
    ".github/scripts/verifylocallib/hints.sh",
    "the hint arms the mirror's entry sources, split out of verify-local.sh by #666; executed by test/verifylocal.test.mjs",
  ],
  [
    ".github/scripts/verifylocallib/deps.sh",
    "the deps step the mirror's entry sources, split out of verify-local.sh by #666; executed by test/verifylocal.test.mjs",
  ],
  [
    ".github/scripts/verifylocallib/tools.sh",
    "the tool lookups the mirror's entry sources, split out of verify-local.sh by #666; executed by test/verifylocal.test.mjs on every run",
  ],
  [
    ".github/scripts/verifylocallib/tmpdir.sh",
    "the TMPDIR resolution the mirror's entry sources before any step; executed by guards/verifylocal-tmpdir.test.mjs and every verify-local fixture run",
  ],
  [
    ".github/scripts/verifylocallib/prefixgroup.sh",
    "the prefixgroup step the mirror's entry sources; executed by guards/prefixgroupgate.test.mjs against a throwaway repo",
  ],
  [
    ".github/scripts/verifylocallib/zanity.sh",
    "the zanity step the mirror's entry sources; executed by .github/scripts/test/verifylocal-zanity.test.mjs against fake binaries",
  ],
  [
    ".github/scripts/verifylocallib/gatecopy.sh",
    "the gate copy the mirror's entry sources before the lane block; executed by .github/scripts/test/verifylocal-gatecopy.test.mjs",
  ],
  [
    ".github/scripts/suite-log-verdict.sh",
    "the suite log verdict the mirror reads; executed by test/suitelogverdict paths across citestjob, domainmap, pushgate and verifylocal",
  ],
  [
    ".github/scripts/straggler-close.sh",
    "the straggler closer the boundary's close path runs; executed by .github/scripts/test/straggler.test.mjs and commitmsg",
  ],
]);

export function isCandidateLine(line) {
  assert(typeof line === "string", `isCandidateLine judges ${JSON.stringify(line)} as a candidate line and strips its whitespace, and candidateLineSet in diffcovjudge.mjs hands it one entry of the file's own lines, so a non-string would strip as its own text and be judged a candidate`);
  assert(!line.includes("\n"), `isCandidateLine was handed ${JSON.stringify(line)}, which spans more than one source line; a run of lines judged as one candidate would charge the coverage of the whole block to the first of its line numbers`);
  const stripped = line.replace(/\s/g, "");
  return stripped !== "" && !/^[{}]*$/.test(stripped);
}

function excludedRel(rel) {
  assert(typeof rel === "string", `excludedRel was asked whether ${JSON.stringify(rel)} sits outside the judged set, and classifyPath hands it a repo-relative path it already normalized`);
  assert([...EXCLUDED_SEGMENTS, ...EXCLUDED_PREFIXES].every((s) => s.endsWith("/")), `excludedRel matches ${JSON.stringify([...EXCLUDED_SEGMENTS, ...EXCLUDED_PREFIXES])} against the path ${JSON.stringify(rel)}, and a listed segment without its trailing slash would exclude a file whose name merely continues that segment`);
  const norm = rel.replace(/\\/g, "/");
  if (EXCLUDED_SEGMENTS.some((s) => norm.includes(`/${s}`) || norm.startsWith(s))) return true;
  if (EXCLUDED_PREFIXES.some((p) => norm === p.replace(/\/$/, "") || norm.startsWith(p))) return true;
  return false;
}

export function classifyPath(rel) {
  assert(typeof rel === "string", `classifyPath was asked to classify ${JSON.stringify(rel)}, and judgeDiffPaths, judgedModules in freeids.mjs and the Moved-from shape checks all hand it one repo-relative path`);
  const norm = rel.replace(/\\/g, "/");
  let kind = "out";
  if (MJS_RE.test(norm)) {
    kind = excludedRel(norm) ? "excluded" : "mjs";
  } else if (SHELL_RE.test(norm)) {
    if (excludedRel(norm) || OUT_OF_SCOPE_PREFIXES.some((p) => norm.startsWith(p))) kind = "excluded";
    else kind = SHELL_EXEMPT.has(norm) ? "exempt-shell" : "shell";
  }
  assert(["mjs", "excluded", "shell", "exempt-shell", "out"].includes(kind), `classifyPath answered the kind ${JSON.stringify(kind)} for ${JSON.stringify(rel)}, and judgeDiffPaths, afkq-loop and the free-identifier tree walk each branch on the kind, so an unlisted name would drop the file from the judged set without a word`);
  return { kind };
}
