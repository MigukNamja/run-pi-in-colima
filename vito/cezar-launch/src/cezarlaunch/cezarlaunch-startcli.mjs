import { execFileSync, spawn } from "node:child_process";
import * as nodeFs from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { CezarLaunchError } from "./cezarlaunch-shared.mjs";
import { withProxyCa as realWithProxyCa } from "../../../credential-proxy/src/vitoproxy/vitoproxy-run.mjs";
import { parseGrants } from "../../../credential-proxy/src/vitoproxy/vitoproxy-policy.mjs";
import { startCockpit } from "./cezarlaunch-start.mjs";
import { forkTree, resolveSha, resolveGrants, proxyDefaults, storePins } from "./cezarlaunch-inputs.mjs";
import { decideMode, detectSandbox } from "./cezarlaunch-mode.mjs";
import { acquireStartLock, ensureImage, ensureProxyImage, requireCleanFork, sweepWorkDirs } from "./cezarlaunch-guard.mjs";
import { clearStaleLeases } from "./cezarlaunch-lease.mjs";
import { requireKeyringPackage } from "./cezarlaunch-keyring.mjs";
import { buildImage } from "../../../cezar-image/src/cezarimage/cezarimage-build.mjs";

const USAGE = "usage: launch.sh start <repo> [--sha <fork-sha>] [--proxy-options <file>] [--grant <secret>]... [--web] [--tailnet] [--embed <host:port>] [--systemone <host:port>]";

const VALUE_FLAGS = { "--sha": "sha", "--proxy-options": "proxyFile", "--embed": "embed", "--systemone": "systemOne" };
const SWITCH_FLAGS = { "--web": "web", "--tailnet": "tailnet" };

function takeFlags(argv, opts, grants, rest) {
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--grant") grants.push(argv[++i]);
    else if (SWITCH_FLAGS[flag]) opts[SWITCH_FLAGS[flag]] = true;
    else if (VALUE_FLAGS[flag]) opts[VALUE_FLAGS[flag]] = argv[++i];
    else rest.push(flag);
  }
  return rest;
}

export function parseStart(argv, env = {}) {
  const opts = { sha: env.VITO_CEZAR_SHA, proxyFile: env.VITO_PROXY_OPTIONS, web: env.VITO_WEB === "1", tailnet: env.VITO_TAILNET === "1", embed: env.VITO_EMBED, systemOne: env.VITO_SYSTEMONE };
  const grants = (env.VITO_GRANTS ?? "").split(",").filter(Boolean);
  const rest = takeFlags(argv, opts, grants, []);
  if (rest.length !== 1) throw new CezarLaunchError(USAGE);
  return { repo: rest[0], ...opts, grants };
}

export function routeOptions({ embed, systemOne }) {
  const routes = { ...(embed ? { embed } : {}), ...(systemOne ? { systemOne } : {}) };
  return Object.keys(routes).length > 0 ? routes : null;
}

export function requireRepoDir({ repo, isDir = (p) => nodeFs.statSync(p, { throwIfNoEntry: false })?.isDirectory() === true }) {
  const abs = resolve(repo);
  if (!isDir(abs)) throw new CezarLaunchError(`repo path ${abs} is not an existing directory (argument "${repo}"); run from the repo root and pass "."`);
  return abs;
}

export function loadProxyFile({ file, docker, read = (p) => nodeFs.readFileSync(p, "utf8") }) {
  let json;
  try { json = JSON.parse(read(file)); } catch (err) { throw new CezarLaunchError(`cannot read proxy options ${file}: ${err.message}`); }
  return { ...json, grants: parseGrants(json.grants ?? []), docker };
}

export const run = (cmd) => (args, opts = {}) => execFileSync(cmd, args, { encoding: "utf8", input: opts.input, cwd: opts.cwd, stdio: ["pipe", "pipe", opts.quiet ? "pipe" : "inherit"] });

const realDocker = run("docker");

export const spawnAttach = (id) => new Promise((resolveAttach, reject) => {
  const child = spawn("docker", ["attach", id], { stdio: ["pipe", "pipe", "inherit"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.on("error", reject);
  child.on("close", (code) => (code === 0 ? resolveAttach(out) : reject(new Error(`docker attach exited ${code}`))));
});

export function defaultProxyOptions({ docker, dockerAt, log, home, runId, tree, grants, repo, fs, hostRun }) {
  return () => {
    ensureProxyImage({ docker, dockerAt, log });
    const entry = join(tree, "packages", "cezar", "dist", "index.js");
    const resolved = resolveGrants({
      requested: grants,
      repo,
      tree,
      log,
      runCezar: (args) => hostRun([entry, ...args]),
    });
    return { ...proxyDefaults({ home, runId, mkdir: fs.mkdirSync }), grants: parseGrants(resolved), addHosts: storePins({ home, env: process.env }), docker };
  };
}

export async function startMain({ argv, platform = process.platform, env = process.env, exists = nodeFs.existsSync, fs = nodeFs, home = homedir(), vitoRoot = resolve(import.meta.dirname, "../../../.."), loadProxy = loadProxyFile, withProxyCa = realWithProxyCa, docker = realDocker, git = run("git"), hostRun = run("node"), now = Date.now, log = (m) => process.stderr.write(`${m}\n`), build, dockerAt, lock = acquireStartLock, arch = process.arch, keyringResolves, isDir, attach = docker === realDocker ? spawnAttach : undefined }) {
  decideMode({ platform, inSandbox: detectSandbox({ env, exists }), requested: "container" });
  const parsed = parseStart(argv, env);
  const { sha: given, proxyFile, grants, web, tailnet, embed, systemOne } = parsed;
  const repo = requireRepoDir({ repo: parsed.repo, isDir });
  const tree = forkTree({ env, vitoRoot });
  const sha = given ?? resolveSha({ tree, git });
  const buildCockpit = build ?? ((deps) => buildImage({ ...deps, docker, git: (dir, args) => git(["-C", dir, ...args]), run: (cmd, args) => run(cmd)(args) }));
  const buildProxy = dockerAt ?? ((args) => execFileSync("docker", args, { encoding: "utf8", cwd: vitoRoot, stdio: ["pipe", "pipe", "inherit"] }));
  const release = lock({ home, fs, log });
  try {
    sweepWorkDirs({ home, repo, fs, log });
    clearStaleLeases({ home, docker, fs, log });
    requireCleanFork({ tree, git });
    requireKeyringPackage({ tree, platform, arch, resolves: keyringResolves });
    const tag = ensureImage({ docker, sha, tree, build: buildCockpit, log });
    const runId = `r${now()}`;
    const baseOptions = proxyFile ? () => loadProxy({ file: resolve(proxyFile), docker }) : defaultProxyOptions({ docker, dockerAt: buildProxy, log, home, runId, tree, grants, repo, fs, hostRun });
    const routes = routeOptions({ embed, systemOne });
    const proxyOptions = routes ? async () => ({ ...(await baseOptions()), ...routes }) : baseOptions;
    return await startCockpit({ repo, sha, tag, home, vitoRoot, docker, git, fs, withProxyCa, proxyOptions, runId, attach, log, web, tailnet });
  } finally {
    release();
  }
}
