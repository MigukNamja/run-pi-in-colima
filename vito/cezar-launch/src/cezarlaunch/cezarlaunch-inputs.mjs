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
export const proxyBuildArgs = (digest) => ["build", "-t", PROXY_IMAGE, "--label", `${PROXY_SOURCES_LABEL}=${digest}`, "-f", "vito/credential-proxy/image/Dockerfile", "vito/credential-proxy"];
export const proxyBuildCommand = (digest) => `docker ${proxyBuildArgs(digest).join(" ")}`;

const PROXY_WALK_LIMIT = 10000;

function proxyFiles(root) {
  const files = [];
  const pending = ["src"];
  for (let i = 0; i < PROXY_WALK_LIMIT && pending.length; i++) {
    const dir = pending.pop();
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      (e.isDirectory() ? pending : files).push(join(dir, e.name));
    }
  }
  return files.sort();
}

export function proxySourcesDigest({ root = PROXY_ROOT } = {}) {
  const hash = createHash("sha256");
  for (const name of ["image/Dockerfile", ...proxyFiles(root)]) {
    hash.update(name).update("\0").update(readFileSync(join(root, name))).update("\0");
  }
  return hash.digest("hex").slice(0, 16);
}

const SCHEMES = { bearer: "Bearer", basic: "Basic", raw: "" };

export const forkTree = ({ env = {}, vitoRoot }) => resolve(env.VITO_CEZAR_TREE || join(vitoRoot, ".scratch", "cezar"));

export function resolveSha({ tree, git }) {
  let out;
  try {
    out = git(["-C", tree, "rev-parse", `refs/heads/${FORK_BRANCH}`]);
  } catch {
    throw new CezarLaunchError(`cannot read fork branch ${FORK_BRANCH} in ${tree}: pass --sha or set VITO_CEZAR_TREE`);
  }
  return requirePinnedSha(out.trim());
}

export function proxyDefaults({ home, runId, baseDir, mkdir }) {
  const logDir = join(baseDir ?? join(home, ".cache", "run-pi-in-colima", "logs", "vito-proxy"), runId);
  mkdir(logDir, { recursive: true, mode: 0o700 });
  return { image: PROXY_IMAGE, command: PROXY_COMMAND, logDir };
}

export function storePins({ home, env = {}, readFile = readFileSync }) {
  let providers;
  try { providers = JSON.parse(readFile(join(env.RPI_PROXY_STORE_DIR || join(home, ".sandcastle-secrets"), "providers.json"), "utf8")).providers ?? {}; } catch { return []; }
  return Object.values(providers).flatMap((e) => {
    try { return e.resolveTo ? [`${new URL(e.upstream).hostname}:${e.resolveTo}`] : []; } catch { return []; }
  });
}

export function requireProxyImage({ docker }) {
  try {
    docker(["image", "inspect", "--format", "{{.Id}}", PROXY_IMAGE]);
  } catch {
    throw new CezarLaunchError(`image ${PROXY_IMAGE} does not exist: build it with\n${proxyBuildCommand(proxySourcesDigest())}`);
  }
}

export const GIT_GRANT = "GH_GIT";
export const LEGACY_GIT_GRANT = "GH_GIT_COLIMA";

function cezarFailure(what, err, hint) {
  const said = String(err?.stderr ?? "").split("\n").filter((line) => line.startsWith("cezar secrets:")).join(" ").trim();
  const how = err?.status != null ? `exit ${err.status}` : err?.signal ? `signal ${err.signal}` : "no status";
  return new CezarLaunchError(`cezar secrets ${what} failed (${how})${said ? `: ${said}` : ` — ${hint}`}`);
}

export function proxyBindings({ listing }) {
  return Object.fromEntries(listing
    .filter((s) => s?.audiences?.includes("proxy") && s.binding)
    .map((s) => [s.name, s.binding]));
}

export function requireJsonListing({ tree, runCezar }) {
  try {
    runCezar(["secrets", "list", "--json", "--workspace"]);
  } catch {
    throw new CezarLaunchError(`the fork build in ${tree} cannot run \`cezar secrets list --json --workspace\`: its dist predates fork #11 or the workspace store is unreadable; rebuild with \`npm run build:server\` in ${tree}, then retry`);
  }
}

export function listSecrets({ repo, runCezar }) {
  try {
    const parsed = JSON.parse(runCezar(["secrets", "list", "--json", "--repo", repo]));
    if (!Array.isArray(parsed)) throw new Error("not a list");
    return parsed;
  } catch (err) {
    throw cezarFailure("list", err, `register the repo with \`cezar projects add ${repo}\` and check \`cezar secrets list --repo ${repo}\``);
  }
}

export function withGitFallback({ names, bindings, listing, log }) {
  if (!names.includes(GIT_GRANT) || listing.some((s) => s.name === GIT_GRANT) || !bindings[LEGACY_GIT_GRANT]) return names;
  log(`no ${GIT_GRANT} in the project or the workspace: granting the workspace ${LEGACY_GIT_GRANT} instead; set ${GIT_GRANT} on the project to retire it`);
  return names.map((n) => (n === GIT_GRANT ? LEGACY_GIT_GRANT : n));
}

export function pickNames({ bindings, requested }) {
  const known = Object.keys(bindings).sort();
  const names = requested.length ? requested : known.length === 1 ? known : [];
  if (names.length === 0) throw new CezarLaunchError(known.length ? `several proxy secrets (${known.join(", ")}): pass --grant <name>` : "no proxy secret in the store: add one in the Cezar Secrets page");
  const missing = names.filter((n) => !bindings[n]);
  if (missing.length) throw new CezarLaunchError(`not a proxy secret: ${missing.join(", ")}`);
  return names;
}

export function parseResolved(text, names) {
  const values = Object.fromEntries(Array.from(text.matchAll(/^([^ \n]+) ([^\n]*)$/gm), (m) => [m[1], m[2]]));
  const missing = names.filter((n) => !values[n]);
  if (missing.length) throw new CezarLaunchError(`resolve returned no value for ${missing.join(", ")}`);
  return values;
}

export function resolveGrants({ requested = [], repo, tree, runCezar, log = () => {} }) {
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
  return names.map((name) => {
    const { hosts, header, scheme, repo: bound } = bindings[name];
    return { name, value: values[name], hosts, header, scheme: SCHEMES[scheme] ?? "", ...(bound === undefined ? {} : { repo: bound }) };
  });
}
