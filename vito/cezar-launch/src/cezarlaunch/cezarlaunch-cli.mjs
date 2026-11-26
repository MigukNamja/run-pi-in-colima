import { existsSync } from "node:fs";
import { CezarLaunchError } from "./cezarlaunch-shared.mjs";
import { startMain } from "./cezarlaunch-startcli.mjs";
import { decideMode, detectSandbox } from "./cezarlaunch-mode.mjs";

export function main({ argv, platform = process.platform, exists = existsSync, env = process.env, out = (s) => process.stdout.write(s) }) {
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
    else main({ argv });
  } catch (err) {
    if (!(err instanceof CezarLaunchError)) throw err;
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  }
}
