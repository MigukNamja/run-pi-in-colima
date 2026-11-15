#!/usr/bin/env node
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { main } from "./src/spawn-main.mjs";

export { DEFAULT_MODEL } from "./src/default-model.mjs";
export { DEFAULT_IMAGE, RUN_ID_PATTERN, SESSION_DIR_IN_SANDBOX, SpawnArgsError, parseSpawnArgs } from "./src/spawn-args.mjs";
export { CANCEL_SIGNALS, dropSignalHandlersAddedSince, installCancelHandlers, makeAbort, requestAbort, signalListenerSnapshot } from "./src/spawn-cancel.mjs";
export { BaseBranchError, branchExistsInRepo, captureSessionFile, resolveBaseBranch, runGit } from "./src/spawn-git.mjs";
export { extractSessionId, piPrintCommand } from "./src/spawn-pi.mjs";
export { runSpawn } from "./src/spawn-run.mjs";
export { makeProviderFactory } from "./src/spawn-cli.mjs";
export { main } from "./src/spawn-main.mjs";

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      console.error(e?.stack ?? String(e));
      process.exitCode = 1;
    },
  );
}
