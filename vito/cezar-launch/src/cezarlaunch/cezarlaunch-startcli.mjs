import assert from "node:assert/strict";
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

const USAGE = "usage: launch.sh start <repo> [--sha <fork-sha>] [--proxy-options <file>] [--grant <secret>]... [--web] [--tailnet] [--embed <host:port>] [--systemone <host:port>] [--splash <host:port>]";

const VALUE_FLAGS = { "--sha": "sha", "--proxy-options": "proxyFile", "--embed": "embed", "--systemone": "systemOne", "--splash": "splash", "--searxng": "search" };
const SWITCH_FLAGS = { "--web": "web", "--tailnet": "tailnet" };

function takeFlags(argv, opts, grants, rest) {
  assert(Array.isArray(argv), `takeFlags reads the flags out of ${JSON.stringify(argv)}, and parseStart hands it the words after the subcommand`);
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--grant") grants.push(argv[++i]);
    else if (SWITCH_FLAGS[flag]) opts[SWITCH_FLAGS[flag]] = true;
    else if (VALUE_FLAGS[flag]) opts[VALUE_FLAGS[flag]] = argv[++i];
    else rest.push(flag);
  }
  assert(rest.every((f) => f !== "--grant" && !VALUE_FLAGS[f] && !SWITCH_FLAGS[f]), `takeFlags left ${JSON.stringify(rest)} over, and a flag it did not consume would be read as the repository path`);
  return rest;
}

export function parseStart(argv, env = {}) {
  assert(Array.isArray(argv), `parseStart reads the start command out of ${JSON.stringify(argv)}, and the CLI hands it the words after the subcommand`);
  const opts = { sha: env.VITO_CEZAR_SHA, proxyFile: env.VITO_PROXY_OPTIONS, web: env.VITO_WEB === "1", tailnet: env.VITO_TAILNET === "1", embed: env.VITO_EMBED, systemOne: env.VITO_SYSTEMONE, splash: env.VITO_SPLASH, search: env.VITO_SEARXNG };
  const grants = (env.VITO_GRANTS ?? "").split(",").filter(Boolean);
  const rest = takeFlags(argv, opts, grants, []);
  if (rest.length !== 1) throw new CezarLaunchError(USAGE);
  const out = { repo: rest[0], ...opts, grants };
  assert(out.repo === rest[0] && out.grants === grants, `parseStart answered ${JSON.stringify(out.repo)} with ${JSON.stringify(out.grants)}, and startMain reads the repository and the grants out of that one object`);
  return out;
}

export function routeOptions({ embed, systemOne, splash, search }) {
  assert(embed === undefined || typeof embed === "string", `routeOptions forwards the embed route ${JSON.stringify(embed)}, and the caller hands it what --embed named`);
  assert(search === undefined || typeof search === "string", `routeOptions forwards the search route ${JSON.stringify(search)}, and the caller hands it what --searxng named`);
  const routes = { ...(embed ? { embed } : {}), ...(systemOne ? { systemOne } : {}), ...(splash ? { splash } : {}), ...(search ? { search } : {}) };
  const out = Object.keys(routes).length > 0 ? routes : null;
  assert(out === null || Object.keys(out).length > 0, `routeOptions answered ${JSON.stringify(out)}, and the caller merges a route into the proxy options only when there is one to merge`);
  return out;
}

export function requireRepoDir({ repo, isDir = (p) => nodeFs.statSync(p, { throwIfNoEntry: false })?.isDirectory() === true }) {
  assert(typeof repo === "string", `requireRepoDir resolves ${JSON.stringify(repo)}, and the caller hands it the argument the user typed`);
  const abs = resolve(repo);
  assert(resolve(abs) === abs, `requireRepoDir resolved ${JSON.stringify(abs)}, and the container is given the plain absolute path rather than the one the user typed`);
  if (!isDir(abs)) throw new CezarLaunchError(`repo path ${abs} is not an existing directory (argument "${repo}"); run from the repo root and pass "."`);
  return abs;
}

export function loadProxyFile({ file, docker, read = (p) => nodeFs.readFileSync(p, "utf8") }) {
  assert(typeof read === "function", `loadProxyFile reads the options through ${typeof read}, and the caller hands it the filesystem the proxy file lives on`);
  let json;
  try { json = JSON.parse(read(file)); } catch (err) { throw new CezarLaunchError(`cannot read proxy options ${file}: ${err.message}`); }
  const out = { ...json, grants: parseGrants(json.grants ?? []), docker };
  assert(Array.isArray(out.grants), `loadProxyFile answered ${JSON.stringify(out.grants)} for ${file}, and the runner is given the grants as proxy policy entries`);
  return out;
}

export const run = (cmd) => {
  assert(typeof cmd === "string", `run builds a runner for ${JSON.stringify(cmd)}, and the caller hands it the program every wrapper shells out to`);
  return (args, opts = {}) => {
    assert(Array.isArray(args), `the runner for ${cmd} was handed ${JSON.stringify(args)}, and every caller hands it the argument list it built`);
    return execFileSync(cmd, args, { encoding: "utf8", input: opts.input, cwd: opts.cwd, stdio: ["pipe", "pipe", opts.quiet ? "pipe" : "inherit"] });
  };
};

const realDocker = run("docker");

export const spawnAttach = (id) => {
  assert(typeof id === "string", `spawnAttach attaches to ${JSON.stringify(id)}, and the caller hands it the container the launch just created`);
  return new Promise((resolveAttach, reject) => {
    const child = spawn("docker", ["attach", id], { stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.on("error", reject);
    child.on("close", (code) => {
      assert(typeof out === "string", `spawnAttach read ${JSON.stringify(out)} from the attached cockpit ${id}, and that text is what the caller gets back when the container stops`);
      return code === 0 ? resolveAttach(out) : reject(new Error(`docker attach exited ${code}`));
    });
  });
};

export function defaultProxyOptions({ docker, dockerAt, log, home, runId, tree, grants, repo, fs, hostRun }) {
  assert(typeof hostRun === "function", `defaultProxyOptions resolves the grants through ${typeof hostRun}, and the caller hands it the runner that runs the fork's node`);
  assert(typeof fs?.mkdirSync === "function", `defaultProxyOptions creates the proxy's log directory through ${typeof fs?.mkdirSync}, and the caller hands it the filesystem the logs go on`);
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
    const params = { ...proxyDefaults({ home, runId, mkdir: fs.mkdirSync }), grants: parseGrants(resolved), addHosts: storePins({ home, env: process.env }), docker };
    assert(params.docker === docker, `defaultProxyOptions answered the keys ${JSON.stringify(Object.keys(params))} for ${repo}, and the proxy runs with the same runner that inspected its image`);
    return params;
  };
}

export async function startMain({ argv, platform = process.platform, env = process.env, exists = nodeFs.existsSync, fs = nodeFs, home = homedir(), vitoRoot = resolve(import.meta.dirname, "../../../.."), loadProxy = loadProxyFile, withProxyCa = realWithProxyCa, docker = realDocker, git = run("git"), hostRun = run("node"), now = Date.now, log = (m) => process.stderr.write(`${m}\n`), build, dockerAt, lock = acquireStartLock, arch = process.arch, keyringResolves, isDir, attach = docker === realDocker ? spawnAttach : undefined }) {
  assert(Array.isArray(argv), `startMain reads the start command out of ${JSON.stringify(argv)}, and the CLI hands it the words after the subcommand`);
  assert(typeof lock === "function", `startMain takes the start lock through ${typeof lock}, and two starts at once would otherwise both build the cockpit`);
  decideMode({ platform, inSandbox: detectSandbox({ env, exists }), requested: "container" });
  const parsed = parseStart(argv, env);
  const { sha: given, proxyFile, grants, web, tailnet, embed, systemOne, splash, search } = parsed;
  const repo = requireRepoDir({ repo: parsed.repo, isDir });
  const tree = forkTree({ env, vitoRoot });
  const sha = given ?? resolveSha({ tree, git });
  const release = lock({ home, fs, log });
  try {
    const buildCockpit = build ?? ((deps) => buildImage({ ...deps, docker, git: (dir, args) => git(["-C", dir, ...args]), run: (cmd, args) => run(cmd)(args) }));
    const buildProxy = dockerAt ?? ((args) => execFileSync("docker", args, { encoding: "utf8", cwd: vitoRoot, stdio: ["pipe", "pipe", "inherit"] }));
    sweepWorkDirs({ home, repo, fs, log });
    clearStaleLeases({ home, docker, fs, log });
    requireCleanFork({ tree, git });
    requireKeyringPackage({ tree, platform, arch, resolves: keyringResolves });
    const tag = ensureImage({ docker, sha, tree, build: buildCockpit, log });
    const runId = `r${now()}`;
    const baseOptions = proxyFile ? () => loadProxy({ file: resolve(proxyFile), docker }) : defaultProxyOptions({ docker, dockerAt: buildProxy, log, home, runId, tree, grants, repo, fs, hostRun });
    const routes = routeOptions({ embed, systemOne, splash, search });
    const proxyOptions = routes ? async () => ({ ...(await baseOptions()), ...routes }) : baseOptions;
    const started = await startCockpit({ repo, sha, tag, home, vitoRoot, docker, git, fs, withProxyCa, proxyOptions, runId, attach, log, web, tailnet });
    assert(started.clone !== undefined, `startMain ran the cockpit out of ${JSON.stringify(started.clone?.dir)}, and the caller reports the clone the cockpit runs on`);
    return started;
  } finally {
    release();
  }
}
