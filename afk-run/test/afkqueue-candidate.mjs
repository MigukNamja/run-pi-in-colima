/**
 * Seam: the landing candidate's fixtures — the record/artifact readers, the
 * once-red shape gate, the host suite gate that counts executions, and the
 * census sandbox that routes probe/candidate output by branch name.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROBE_GREEN_OUTPUT, PROBE_RED_OUTPUT } from "./afkqueue-probe.mjs";

const candidateRecordOf = (h) => JSON.parse(readFileSync(join(h.dir, ".sandcastle", "landing-candidate.json"), "utf8"));

function plantCapture(h, tree) {
  const dir = join(h.dir, ".sandcastle", "logs", "coverage-capture");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${tree}.info`), "");
  writeFileSync(join(dir, `${tree}.json`), JSON.stringify({ tree, tip: tree, head: null, testedAt: "2026-01-01T00:00:00.000Z" }));
}
const candidateArtifactOf = (h) => readFileSync(join(h.dir, ".sandcastle", "outbox", "candidate.md"), "utf8");
const candidateLines = (err) => err.match(/^==> AFK candidate: .*$/gm) ?? [];

const onceRedShapeGate = {
  argv: ["bash", "-c", "if [ -f .sandcastle/logs/shape-flag ]; then exit 0; else mkdir -p .sandcastle/logs && touch .sandcastle/logs/shape-flag && echo 'CRITICAL src/hotspot.mjs:12 fn_ccn CCN 25 (was 20)' >&2; exit 1; fi"],
  timeoutSecs: 5,
};

const censusHostGate = (h) => ({
  gitVersion: "git version 2.39.5",
  bashVersion: "4.4",
  installArgv: [],
  testArgv: ["bash", "-c", `echo executed >> "${h.dir}/.sandcastle/logs/suite-count"; printf '${PROBE_GREEN_OUTPUT.replace(/\n/g, "\\n")}\\n'`],
  timeoutSecs: 5,
});

const routedCensusSandbox = (probeText, candidateText) => async (opts) => ({
  exec: async (command, { onLine } = {}) => {
    const text = opts.branch.startsWith("afk/candidate-") ? candidateText : probeText;
    if (onLine) for (const line of text.split("\n")) onLine(line);
    return { stdout: "", stderr: "", exitCode: text.includes("FAIL") ? 1 : 0 };
  },
  close: async () => ({}),
});

export { candidateRecordOf, plantCapture, candidateArtifactOf, candidateLines, onceRedShapeGate, censusHostGate, routedCensusSandbox };
