import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { FORK_BRANCH } from "../../../cezar-image/src/cezarimage/cezarimage-shared.mjs";
import { requirePinnedSha } from "../../../cezar-image/src/cezarimage/cezarimage-plan.mjs";
import { CezarLaunchError } from "./cezarlaunch-shared.mjs";

export const PROXY_IMAGE = "vito-proxy";
export const PROXY_COMMAND = ["node", "src/vitoproxy/vitoproxy-main.mjs"];
export const PROXY_SOURCES_LABEL = "runpi.vito-proxy.sources";
export const PROXY_ROOT = resolve(import.meta.dirname, "../../../credential-proxy");
export const proxyBuildArgs = (digest) => {
  assert(typeof digest === "string", `proxyBuildArgs labels the proxy image with the digest ${JSON.stringify(digest)}, and the caller hands it the digest of the tree it is about to build`);
  const args = ["build", "-t", PROXY_IMAGE, "--label", `${PROXY_SOURCES_LABEL}=${digest}`, "-f", "vito/credential-proxy/image/Dockerfile", "vito/credential-proxy"];
  assert(args[0] === "build" && args.includes(PROXY_IMAGE), `proxyBuildArgs answered ${JSON.stringify(args)}, and every entry point builds the one proxy image under that one tag`);
  return args;
};
export const proxyBuildCommand = (digest) => {
  assert(typeof digest === "string", `proxyBuildCommand prints the docker line for the digest ${JSON.stringify(digest)}, and the refusal below hands the reader the command to run`);
  const command = `docker ${proxyBuildArgs(digest).join(" ")}`;
  assert(command.startsWith("docker build "), `proxyBuildCommand answered ${JSON.stringify(command)}, and the reader runs that line verbatim`);
  return command;
};

const PROXY_WALK_LIMIT = 10000;

function proxyFiles(root) {
  assert(typeof root === "string", `proxyFiles walks the proxy tree at ${JSON.stringify(root)}, and the digest below hashes every file it finds there`);
  const files = [];
  const pending = ["src"];
  for (let i = 0; i < PROXY_WALK_LIMIT && pending.length; i++) {
    const dir = pending.pop();
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      (e.isDirectory() ? pending : files).push(join(dir, e.name));
    }
  }
  assert(files.every((f) => !f.startsWith("/")), `proxyFiles collected ${files.length} path(s) under ${root}, the first ${JSON.stringify(files.slice(0, 3))}, and the digester reads each one as a path relative to that root`);
  return files.sort();
}

export function proxySourcesDigest({ root = PROXY_ROOT } = {}) {
  assert(typeof root === "string", `proxySourcesDigest hashes the proxy tree at ${JSON.stringify(root)}, and the image label carries the digest it comes back with`);
  const hash = createHash("sha256");
  for (const name of ["image/Dockerfile", ...proxyFiles(root)]) {
    hash.update(name).update("\0").update(readFileSync(join(root, name))).update("\0");
  }
  const digest = hash.digest("hex").slice(0, 16);
  assert(digest.length === 16, `proxySourcesDigest answered ${JSON.stringify(digest)} for ${root}, and the label comparison in the guard is against that width`);
  return digest;
}

const SCHEMES = { bearer: "Bearer", basic: "Basic", raw: "" };

export const forkTree = ({ env = {}, vitoRoot }) => {
  assert(typeof vitoRoot === "string", `forkTree falls back to the fork checkout under ${JSON.stringify(vitoRoot)}, and the caller hands it the tree the launcher runs from`);
  const tree = resolve(env.VITO_CEZAR_TREE || join(vitoRoot, ".scratch", "cezar"));
  assert(resolve(tree) === tree, `forkTree answered ${JSON.stringify(tree)}, and every reader below compares it as a plain absolute path`);
  return tree;
};

export function resolveSha({ tree, git }) {
  assert(typeof git === "function", `resolveSha reads the fork branch through ${typeof git}, and the launcher hands it the git wrapper it built`);
  let out;
  try {
    out = git(["-C", tree, "rev-parse", `refs/heads/${FORK_BRANCH}`]);
  } catch {
    throw new CezarLaunchError(`cannot read fork branch ${FORK_BRANCH} in ${tree}: pass --sha or set VITO_CEZAR_TREE`);
  }
  const sha = requirePinnedSha(out.trim());
  assert(sha.length === 40, `resolveSha read ${JSON.stringify(sha)} out of the fork tree ${tree}, and the image tag is cut from that width`);
  return sha;
}

export function proxyDefaults({ home, runId, baseDir, mkdir }) {
  assert(typeof mkdir === "function", `proxyDefaults creates the proxy's log directory through ${typeof mkdir}, and the caller hands it the filesystem the logs go on`);
  const logDir = join(baseDir ?? join(home, ".cache", "run-pi-in-colima", "logs", "vito-proxy"), runId);
  mkdir(logDir, { recursive: true, mode: 0o700 });
  const params = { image: PROXY_IMAGE, command: PROXY_COMMAND, logDir };
  assert(params.logDir.endsWith(runId), `proxyDefaults answered ${JSON.stringify(params)}, and one run's proxy writes only into its own log directory`);
  return params;
}

export function storePins({ home, env = {}, readFile = readFileSync }) {
  assert(typeof readFile === "function", `storePins reads the secret store through ${typeof readFile}, and the caller hands it the filesystem the store lives on`);
  let providers;
  try { providers = JSON.parse(readFile(join(env.RPI_PROXY_STORE_DIR || join(home, ".sandcastle-secrets"), "providers.json"), "utf8")).providers ?? {}; } catch { return []; }
  const pins = Object.values(providers).flatMap((e) => {
    try { return e.resolveTo ? [`${new URL(e.upstream).hostname}:${e.resolveTo}`] : []; } catch { return []; }
  });
  assert(pins.every((p) => typeof p === "string" && p.includes(":")), `storePins collected ${JSON.stringify(pins)}, and the caller binds every pin as the host and port the secret resolves to`);
  return pins;
}

export function requireProxyImage({ docker }) {
  assert(typeof docker === "function", `requireProxyImage inspects ${PROXY_IMAGE} through ${typeof docker}, and the launcher hands it the runner that talks to the daemon`);
  let id;
  try {
    id = docker(["image", "inspect", "--format", "{{.Id}}", PROXY_IMAGE]);
  } catch {
    throw new CezarLaunchError(`image ${PROXY_IMAGE} does not exist: build it with\n${proxyBuildCommand(proxySourcesDigest())}`);
  }
  assert(typeof id === "string", `requireProxyImage read ${typeof id} back for ${PROXY_IMAGE}, and the daemon answers an inspect with the image id as text`);
}

export const GIT_GRANT = "GH_GIT";
export const LEGACY_GIT_GRANT = "GH_GIT_COLIMA";

function cezarFailure(what, err, hint) {
  assert(typeof what === "string", `cezarFailure names the ${JSON.stringify(what)} that failed, and every caller says which secrets command it ran`);
  const said = String(err?.stderr ?? "").split("\n").filter((line) => line.startsWith("cezar secrets:")).join(" ").trim();
  const how = err?.status != null ? `exit ${err.status}` : err?.signal ? `signal ${err.signal}` : "no status";
  const failure = new CezarLaunchError(`cezar secrets ${what} failed (${how})${said ? `: ${said}` : ` — ${hint}`}`);
  assert(failure.message.includes(what), `cezarFailure built ${JSON.stringify(failure.message)}, and the reader has to see which secrets command failed`);
  return failure;
}

export function proxyBindings({ listing }) {
  assert(Array.isArray(listing), `proxyBindings reads the proxy bindings out of ${JSON.stringify(listing)}, and resolveGrants hands it the workspace listing`);
  const kept = listing.filter((s) => s?.audiences?.includes("proxy") && s.binding);
  const bindings = Object.fromEntries(kept.map((s) => [s.name, s.binding]));
  assert(kept.every((s) => s.audiences.includes("proxy")), `proxyBindings kept ${JSON.stringify(kept.map((s) => s.name))} out of ${JSON.stringify(listing.map((s) => s?.name))}, and a secret the proxy is not an audience of never reaches its container`);
  return bindings;
}

export function requireJsonListing({ tree, runCezar }) {
  assert(typeof runCezar === "function", `requireJsonListing asks ${typeof runCezar} for the workspace listing, and the launcher hands it the wrapper that runs the fork's cezar`);
  const command = ["secrets", "list", "--json", "--workspace"];
  assert(command.includes("--json"), `requireJsonListing runs ${JSON.stringify(command)}, and only that listing carries the bindings the legacy grant fallback looks for`);
  try {
    runCezar(command);
  } catch {
    throw new CezarLaunchError(`the fork build in ${tree} cannot run \`cezar secrets list --json --workspace\`: its dist predates fork #11 or the workspace store is unreadable; rebuild with \`npm run build:server\` in ${tree}, then retry`);
  }
}

export function listSecrets({ repo, runCezar }) {
  assert(typeof repo === "string", `listSecrets lists the repo ${JSON.stringify(repo)}, and the refusal names the project the reader has to register`);
  assert(typeof runCezar === "function", `listSecrets runs the listing through ${typeof runCezar}, and the launcher hands it the wrapper that runs the fork's cezar`);
  try {
    const parsed = JSON.parse(runCezar(["secrets", "list", "--json", "--repo", repo]));
    if (!Array.isArray(parsed)) throw new Error("not a list");
    return parsed;
  } catch (err) {
    throw cezarFailure("list", err, `register the repo with \`cezar projects add ${repo}\` and check \`cezar secrets list --repo ${repo}\``);
  }
}

export function withGitFallback({ names, bindings, listing, log }) {
  assert(Array.isArray(names), `withGitFallback substitutes the legacy git grant inside ${JSON.stringify(names)}, and resolveGrants hands it the grants the user asked for`);
  assert(bindings !== undefined && typeof bindings === "object", `withGitFallback looks for ${LEGACY_GIT_GRANT} among ${JSON.stringify(Object.keys(bindings ?? {}))}, and the workspace store is the only place the grant may come from`);
  if (!names.includes(GIT_GRANT) || listing.some((s) => s.name === GIT_GRANT) || !bindings[LEGACY_GIT_GRANT]) return names;
  log(`no ${GIT_GRANT} in the project or the workspace: granting the workspace ${LEGACY_GIT_GRANT} instead; set ${GIT_GRANT} on the project to retire it`);
  const out = names.map((n) => (n === GIT_GRANT ? LEGACY_GIT_GRANT : n));
  assert(out.includes(LEGACY_GIT_GRANT), `withGitFallback answered ${JSON.stringify(out)}, and a workspace holding the legacy grant has to be asked for it by its own name`);
  return out;
}

export function pickNames({ bindings, requested }) {
  assert(Array.isArray(requested), `pickNames falls back to the store's ${JSON.stringify(Object.keys(bindings).sort())} when ${JSON.stringify(requested)} names nothing, and resolveGrants hands it what --grant asked for`);
  const known = Object.keys(bindings).sort();
  const names = requested.length ? requested : known.length === 1 ? known : [];
  if (names.length === 0) throw new CezarLaunchError(known.length ? `several proxy secrets (${known.join(", ")}): pass --grant <name>` : "no proxy secret in the store: add one in the Cezar Secrets page");
  const missing = names.filter((n) => !bindings[n]);
  if (missing.length) throw new CezarLaunchError(`not a proxy secret: ${missing.join(", ")}`);
  assert(names.every((n) => bindings[n]), `pickNames answered ${JSON.stringify(names)}, and every grant the proxy runs with has to be one the store holds`);
  return names;
}

export function parseResolved(text, names) {
  assert(typeof text === "string", `parseResolved reads ${JSON.stringify(text)} as key and value lines, and resolveGrants hands it the text the secrets command wrote`);
  const values = Object.fromEntries(Array.from(text.matchAll(/^([^ \n]+) ([^\n]*)$/gm), (m) => [m[1], m[2]]));
  const missing = names.filter((n) => !values[n]);
  if (missing.length) throw new CezarLaunchError(`resolve returned no value for ${missing.join(", ")}`);
  assert(Object.keys(values).every((n) => typeof values[n] === "string"), `parseResolved read ${JSON.stringify(Object.keys(values))} out of the resolve output, and every grant the proxy is handed has to be a value`);
  return values;
}

export function resolveGrants({ requested = [], repo, tree, runCezar, log = () => {} }) {
  assert(typeof runCezar === "function", `resolveGrants resolves ${JSON.stringify(requested)} through ${typeof runCezar}, and the launcher hands it the wrapper that runs the fork's cezar`);
  assert(typeof repo === "string", `resolveGrants reads the repo ${JSON.stringify(repo)} out of the merged store, and the launcher hands it the repo the cockpit runs for`);
  requireJsonListing({ tree, runCezar });
  const listing = listSecrets({ repo, runCezar });
  const bindings = proxyBindings({ listing });
  const names = pickNames({ bindings, requested: withGitFallback({ names: requested, bindings, listing, log }) });
  let text;
  try {
    text = runCezar(["secrets", "resolve", "--allow-file-key", "--repo", repo, ...names]);
  } catch (err) {
    throw cezarFailure("resolve", err, `run \`cezar secrets list --repo ${repo}\` for the merged store`);
  }
  const values = parseResolved(text, names);
  const grants = names.map((name) => {
    const { hosts, header, scheme, repo: bound } = bindings[name];
    return { name, value: values[name], hosts, header, scheme: SCHEMES[scheme] ?? "", ...(bound === undefined ? {} : { repo: bound }) };
  });
  assert(grants.length === names.length && grants.every((g) => names.includes(g.name)), `resolveGrants built ${JSON.stringify(grants.map((g) => g.name))} for ${repo}, and the proxy is handed one binding per grant it asked for`);
  return grants;
}
