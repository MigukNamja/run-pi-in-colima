#!/usr/bin/env node
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULT_MODEL } from "../../../orchestrator/src/default-model.mjs";
import { DEFAULT_IMAGE, parseSpawnArgs } from "../../../orchestrator/src/spawn-args.mjs";
import { makeRunId } from "../../../orchestrator/src/run-record.mjs";
import { runSandboxed } from "./run-session.mjs";

const CANCEL_SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"];

export async function main(argv = process.argv.slice(2), deps = {}) {
  const env = deps.env ?? process.env;
  const err = deps.err ?? process.stderr;
  const repoRoot = env.VITO_REPO_ROOT ?? resolve(import.meta.dirname, "..", "..", "..", "..");
  const runsDir = env.VITO_RUNS_DIR ?? join(repoRoot, "vito", "orchestrator", ".runs");
  let args;
  try {
    args = parseSpawnArgs(argv, { model: env.VITO_MODEL || DEFAULT_MODEL, image: env.VITO_IMAGE || DEFAULT_IMAGE });
  } catch (e) {
    err.write(`${e?.message ?? e}\n`);
    return 2;
  }
  let cancel = () => {};
  const onSignal = () => cancel();
  const signals = deps.signals ?? process;
  for (const s of CANCEL_SIGNALS) signals.on(s, onSignal);
  try {
    const { record } = await runSandboxed({
      ...args, runId: args.runId ?? makeRunId(), runsDir, repoRoot, modelsJson: join(repoRoot, ".sandcastle", "models.json"),
      uid: deps.uid ?? process.getuid(), gid: deps.gid ?? process.getgid(), steerPollMs: deps.steerPollMs,
    }, { ...deps, onCancelHandle: (fn) => (cancel = fn) });
    if (record.status === "failed") err.write(`run ${record.id} failed: ${record.exitReason}\n`);
    return 0;
  } finally {
    for (const s of CANCEL_SIGNALS) signals.off(s, onSignal);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then(
    (code) => void (process.exitCode = code),
    (e) => {
      console.error(e?.stack ?? String(e));
      process.exitCode = 1;
    },
  );
}
