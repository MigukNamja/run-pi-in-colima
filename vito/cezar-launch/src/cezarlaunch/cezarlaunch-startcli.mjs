import { execFileSync } from "node:child_process";
import * as nodeFs from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { CezarLaunchError } from "./cezarlaunch-shared.mjs";
import { withProxyCa as realWithProxyCa } from "../../../credential-proxy/src/vitoproxy/vitoproxy-run.mjs";
import { parseGrants } from "../../../credential-proxy/src/vitoproxy/vitoproxy-policy.mjs";
import { startCockpit } from "./cezarlaunch-start.mjs";
import { imageTag } from "./cezarlaunch-image.mjs";
import { FORK_BRANCH } from "../../../cezar-image/src/cezarimage/cezarimage-shared.mjs";
import { forkTree, resolveSha, resolveGrants, proxyDefaults, requireProxyImage } from "./cezarlaunch-inputs.mjs";
import { decideMode, detectSandbox } from "./cezarlaunch-mode.mjs";

const USAGE = "usage: launch.sh start <repo> [--sha <fork-sha>] [--proxy-options <file>] [--grant <secret>]...";

export function parseStart(argv, env = {}) {
  const rest = [];
  const grants = (env.VITO_GRANTS ?? "").split(",").filter(Boolean);
  const opts = { sha: env.VITO_CEZAR_SHA, proxyFile: env.VITO_PROXY_OPTIONS };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--sha") opts.sha = argv[++i];
    else if (argv[i] === "--proxy-options") opts.proxyFile = argv[++i];
    else if (argv[i] === "--grant") grants.push(argv[++i]);
    else rest.push(argv[i]);
  }
  if (rest.length !== 1) throw new CezarLaunchError(USAGE);
  return { repo: rest[0], sha: opts.sha, proxyFile: opts.proxyFile, grants };
}

export function loadProxyFile({ file, docker, read = (p) => nodeFs.readFileSync(p, "utf8") }) {
  let json;
  try { json = JSON.parse(read(file)); } catch (err) { throw new CezarLaunchError(`cannot read proxy options ${file}: ${err.message}`); }
  return { ...json, grants: parseGrants(json.grants ?? []), docker };
}

const run = (cmd) => (args, opts = {}) => execFileSync(cmd, args, { encoding: "utf8", input: opts.input, cwd: opts.cwd, stdio: ["pipe", "pipe", "inherit"] });

export function defaultProxyOptions({ docker, home, runId, tree, grants, fs, hostRun }) {
  return () => {
    requireProxyImage({ docker });
    const entry = join(tree, "packages", "cezar", "dist", "index.js");
    const resolved = resolveGrants({
      requested: grants,
      readFile: (n) => fs.readFileSync(join(home, ".cezar", "secrets", n), "utf8"),
      runCezar: (args) => hostRun([entry, ...args]),
    });
    return { ...proxyDefaults({ home, runId, mkdir: fs.mkdirSync }), grants: parseGrants(resolved), docker };
  };
}

export async function startMain({ argv, platform = process.platform, env = process.env, exists = nodeFs.existsSync, fs = nodeFs, home = homedir(), vitoRoot = resolve(import.meta.dirname, "../../../.."), loadProxy = loadProxyFile, withProxyCa = realWithProxyCa, docker = run("docker"), git = run("git"), hostRun = run("node"), now = Date.now, log = (m) => process.stderr.write(`${m}\n`) }) {
  decideMode({ platform, inSandbox: detectSandbox({ env, exists }), requested: "container" });
  const { repo, sha: given, proxyFile, grants } = parseStart(argv, env);
  const tree = forkTree({ env, vitoRoot });
  const sha = given ?? resolveSha({ tree, git });
  log(`cockpit image ${imageTag(sha)} (fork ${FORK_BRANCH} ${sha})`);
  const runId = `r${now()}`;
  const proxyOptions = proxyFile ? () => loadProxy({ file: resolve(proxyFile), docker }) : defaultProxyOptions({ docker, home, runId, tree, grants, fs, hostRun });
  return startCockpit({ repo, sha, home, vitoRoot, docker, git, fs, withProxyCa, proxyOptions, runId });
}
