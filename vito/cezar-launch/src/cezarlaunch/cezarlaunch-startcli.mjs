import { execFileSync } from "node:child_process";
import * as nodeFs from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { CezarLaunchError } from "./cezarlaunch-shared.mjs";
import { withProxyCa as realWithProxyCa } from "../../../credential-proxy/src/vitoproxy/vitoproxy-run.mjs";
import { parseGrants } from "../../../credential-proxy/src/vitoproxy/vitoproxy-policy.mjs";
import { startCockpit } from "./cezarlaunch-start.mjs";
import { decideMode, detectSandbox } from "./cezarlaunch-mode.mjs";

const USAGE = "usage: launch.sh start <repo> [--sha <fork-sha>] [--proxy-options <file>]";

export function parseStart(argv, env = {}) {
  const rest = [];
  const opts = { sha: env.VITO_CEZAR_SHA, proxyFile: env.VITO_PROXY_OPTIONS };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--sha") opts.sha = argv[++i];
    else if (argv[i] === "--proxy-options") opts.proxyFile = argv[++i];
    else rest.push(argv[i]);
  }
  if (rest.length !== 1) throw new CezarLaunchError(USAGE);
  if (!opts.sha) throw new CezarLaunchError(`no pinned fork sha: pass --sha or set VITO_CEZAR_SHA\n${USAGE}`);
  if (!opts.proxyFile) throw new CezarLaunchError(`no proxy options: pass --proxy-options or set VITO_PROXY_OPTIONS\n${USAGE}`);
  return { repo: rest[0], sha: opts.sha, proxyFile: opts.proxyFile };
}

export function loadProxyFile({ file, docker, read = (p) => nodeFs.readFileSync(p, "utf8") }) {
  let json;
  try { json = JSON.parse(read(file)); } catch (err) { throw new CezarLaunchError(`cannot read proxy options ${file}: ${err.message}`); }
  return { ...json, grants: parseGrants(json.grants ?? []), docker };
}

const run = (cmd) => (args, opts = {}) => execFileSync(cmd, args, { encoding: "utf8", input: opts.input, cwd: opts.cwd, stdio: ["pipe", "pipe", "inherit"] });

export async function startMain({ argv, platform = process.platform, env = process.env, exists = nodeFs.existsSync, fs = nodeFs, home = homedir(), vitoRoot = resolve(import.meta.dirname, "../../../.."), loadProxy = loadProxyFile, withProxyCa = realWithProxyCa, docker = run("docker"), git = run("git"), now = Date.now }) {
  decideMode({ platform, inSandbox: detectSandbox({ env, exists }), requested: "container" });
  const { repo, sha, proxyFile } = parseStart(argv, env);
  const proxyOptions = loadProxy({ file: resolve(proxyFile), docker });
  return startCockpit({
    repo, sha, home, vitoRoot, docker, git, fs, withProxyCa, proxyOptions,
    runId: `r${now()}`,
  });
}
