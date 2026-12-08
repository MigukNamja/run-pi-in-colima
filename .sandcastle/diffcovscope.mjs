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
    ".github/scripts/suite-log-verdict.sh",
    "the suite log verdict the mirror reads; executed by test/suitelogverdict paths across citestjob, domainmap, pushgate and verifylocal",
  ],
  [
    ".github/scripts/straggler-close.sh",
    "the straggler closer the boundary's close path runs; executed by .github/scripts/test/straggler.test.mjs and commitmsg",
  ],
]);

export function isCandidateLine(line) {
  const stripped = line.replace(/\s/g, "");
  return stripped !== "" && !/^[{}]*$/.test(stripped);
}

function excludedRel(rel) {
  const norm = rel.replace(/\\/g, "/");
  if (EXCLUDED_SEGMENTS.some((s) => norm.includes(`/${s}`) || norm.startsWith(s))) return true;
  if (EXCLUDED_PREFIXES.some((p) => norm === p.replace(/\/$/, "") || norm.startsWith(p))) return true;
  return false;
}

export function classifyPath(rel) {
  const norm = rel.replace(/\\/g, "/");
  if (MJS_RE.test(norm)) {
    return { kind: excludedRel(norm) ? "excluded" : "mjs" };
  }
  if (SHELL_RE.test(norm)) {
    if (excludedRel(norm) || OUT_OF_SCOPE_PREFIXES.some((p) => norm.startsWith(p))) return { kind: "excluded" };
    return { kind: SHELL_EXEMPT.has(norm) ? "exempt-shell" : "shell" };
  }
  return { kind: "out" };
}
