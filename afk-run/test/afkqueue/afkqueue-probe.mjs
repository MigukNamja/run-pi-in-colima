/**
 * Seam: the container probe's fixtures — the whole-tree output the sandbox
 * replays line by line, green and red, and the readers for the probe's record
 * and artifact.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const PROBE_GREEN_OUTPUT = [
  "== deps", "   PASS deps",
  "== comments", "   PASS comments",
  "== secrets", "   PASS secrets",
  "== workflows", "   PASS workflows",
  "== health", "   PASS health",
  "== complexity", "   PASS complexity",
  "== suite", "   PASS suite",
  "contract group: PASS — 10 cross-domain pins",
].join("\n");
const PROBE_RED_OUTPUT = [
  "== deps", "   PASS deps",
  "== comments", "   PASS comments",
  "== secrets", "   PASS secrets",
  "== workflows", "   PASS workflows",
  "== health", "   PASS health",
  "== complexity", "   PASS complexity",
  "== suite", "   FAIL suite",
  "   FAIL vito/back-end — cmd exited 1 (verdict null)",
  "contract group: PASS — 10 cross-domain pins",
].join("\n");
const replaySandbox = (lines, exitCode, onCommand) => ({
  exec: async (command, { onLine } = {}) => {
    if (onCommand) onCommand(command);
    if (onLine) for (const line of lines) onLine(line);
    return { stdout: "", stderr: "", exitCode };
  },
  close: async () => ({}),
});
const greenProbeSandbox = (log) => async () => replaySandbox(PROBE_GREEN_OUTPUT.split("\n"), 0, log && ((command) => log.push(command)));
const localExecProbeSandbox = (root) => async (opts) => {
  const { execFile } = await import("node:child_process");
  return {
    worktreePath: root,
    exec: async (command, { onLine } = {}) =>
      new Promise((res) => {
        execFile("bash", ["-c", command], { cwd: root, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
          const text = `${stdout}${stderr}`;
          if (onLine) for (const line of text.split("\n")) if (line !== "") onLine(line);
          res({ stdout, stderr, exitCode: err?.code ?? 0 });
        });
      }),
    close: async () => ({}),
  };
};
const probeRecordOf = (h) => JSON.parse(readFileSync(join(h.dir, ".sandcastle", "container-probe.json"), "utf8"));
const probeArtifactOf = (h) => readFileSync(join(h.dir, ".sandcastle", "outbox", "probe.md"), "utf8");
const probeLines = (err) => err.match(/^==> AFK probe: .*$/gm) ?? [];

export { PROBE_GREEN_OUTPUT, PROBE_RED_OUTPUT, replaySandbox, greenProbeSandbox, localExecProbeSandbox, probeRecordOf, probeArtifactOf, probeLines };
