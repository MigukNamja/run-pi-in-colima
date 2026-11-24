#!/usr/bin/env node
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULT_MODEL } from "../../../orchestrator/src/default-model.mjs";
import { DEFAULT_IMAGE, parseSpawnArgs } from "../../../orchestrator/src/spawn-args.mjs";
import { makeRunId } from "../../../orchestrator/src/run-record.mjs";
import { runSandboxed } from "./run-session.mjs";

const CANCEL_SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"];

function parseArgs(argv, env, err) {
  try {
    return parseSpawnArgs(argv, { model: env.VITO_MODEL || DEFAULT_MODEL, image: env.VITO_IMAGE || DEFAULT_IMAGE });
  } catch (e) {
    err.write(`${e?.message ?? e}\n`);
    return null;
  }
}

function locate(env) {
  const repoRoot = env.VITO_REPO_ROOT ?? resolve(import.meta.dirname, "..", "..", "..", "..");
  return { repoRoot, runsDir: env.VITO_RUNS_DIR ?? join(repoRoot, "vito", "orchestrator", ".runs") };
}

function watchCancel(signals) {
  const handle = { cancel: () => {} };
  const onSignal = () => handle.cancel();
  for (const s of CANCEL_SIGNALS) signals.on(s, onSignal);
  return { handle, detach: () => CANCEL_SIGNALS.forEach((s) => signals.off(s, onSignal)) };
}

function runOptions(args, where, deps) {
  return {
    ...args, runId: args.runId ?? makeRunId(), ...where, modelsJson: join(where.repoRoot, ".sandcastle", "models.json"),
    uid: deps.uid ?? process.getuid(), gid: deps.gid ?? process.getgid(), steerPollMs: deps.steerPollMs,
  };
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const env = deps.env ?? process.env;
  const err = deps.err ?? process.stderr;
  const args = parseArgs(argv, env, err);
  if (!args) return 2;
  const watch = watchCancel(deps.signals ?? process);
  try {
    const { record } = await runSandboxed(runOptions(args, locate(env), deps), { ...deps, onCancelHandle: (fn) => (watch.handle.cancel = fn) });
    if (record.status === "failed") err.write(`run ${record.id} failed: ${record.exitReason}\n`);
    return 0;
  } finally {
    watch.detach();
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
