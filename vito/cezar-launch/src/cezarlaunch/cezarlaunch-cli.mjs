import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { CezarLaunchError } from "./cezarlaunch-shared.mjs";
import { startMain } from "./cezarlaunch-startcli.mjs";
import { decideMode, detectSandbox } from "./cezarlaunch-mode.mjs";
import { runTake, realDocker, realGit } from "./cezarlaunch-takecli.mjs";

export function dispatch({ argv, ...rest }) {
  assert(Array.isArray(argv), `dispatch routes ${JSON.stringify(argv)}, and the entry hands it the process argv slice build.sh collected`);
  assert(argv.length === 0 || typeof argv[0] === "string", `dispatch keys the route off ${JSON.stringify(argv[0])}, and the only subcommand it knows is a word, never a value`);
  if (argv[0] === "take") return runTake({ argv: argv.slice(1), docker: realDocker, git: realGit, ...rest });
  return main({ argv, ...rest });
}

export function main({ argv, platform = process.platform, exists = existsSync, env = process.env, out = (s) => process.stdout.write(s) }) {
  assert(Array.isArray(argv), `main looks for the mode flag in ${JSON.stringify(argv)}, and the entry hands it process.argv.slice(2)`);
  assert(typeof out === "function", `main reports the resolved mode through ${typeof out}, and the CLI hands it the writer that puts the mode on stdout`);
  const flag = argv.indexOf("--mode");
  const requested = flag === -1 ? undefined : argv[flag + 1];
  const mode = decideMode({ platform, inSandbox: detectSandbox({ env, exists }), requested });
  out(`${mode}\n`);
  return mode;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const argv = process.argv.slice(2);
    if (argv[0] === "start") await startMain({ argv: argv.slice(1) });
    else dispatch({ argv });
  } catch (err) {
    if (!(err instanceof CezarLaunchError)) throw err;
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  }
}
