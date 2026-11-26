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

function proxyFiles(root, dir = "src") {
  return readdirSync(join(root, dir), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? proxyFiles(root, join(dir, e.name)) : [join(dir, e.name)]))
    .sort();
}

export function proxySourcesDigest({ root = PROXY_ROOT } = {}) {
  const hash = createHash("sha256");
  for (const name of ["image/Dockerfile", ...proxyFiles(root)]) {
    hash.update(name).update("\0").update(readFileSync(join(root, name))).update("\0");
  }
  return hash.digest("hex").slice(0, 16);
}

export const BASIC_USERNAME = "x-access-token";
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

export function requireProxyImage({ docker }) {
  try {
    docker(["image", "inspect", "--format", "{{.Id}}", PROXY_IMAGE]);
  } catch {
    throw new CezarLaunchError(`image ${PROXY_IMAGE} does not exist: build it with\n${proxyBuildCommand(proxySourcesDigest())}`);
  }
}

export function proxyBindings({ readFile }) {
  let doc;
  try {
    doc = JSON.parse(readFile("workspace.json"));
  } catch {
    throw new CezarLaunchError("no workspace secrets store: add a proxy secret in the Cezar Secrets page first");
  }
  return Object.fromEntries(Object.entries(doc.secrets ?? {})
    .filter(([, s]) => s?.audiences?.includes("proxy") && s.binding)
    .map(([name, s]) => [name, s.binding]));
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
  const values = {};
  for (const line of text.split("\n").filter(Boolean)) {
    const at = line.indexOf(" ");
    if (at > 0) values[line.slice(0, at)] = line.slice(at + 1);
  }
  const missing = names.filter((n) => !values[n]);
  if (missing.length) throw new CezarLaunchError(`resolve returned no value for ${missing.join(", ")}`);
  return values;
}

export function resolveGrants({ requested = [], readFile, runCezar }) {
  const bindings = proxyBindings({ readFile });
  const names = pickNames({ bindings, requested });
  let text;
  try {
    text = runCezar(["secrets", "resolve", "--allow-file-key", "--workspace", ...names]);
  } catch (err) {
    const said = String(err?.stderr ?? "").split("\n").filter((line) => line.startsWith("cezar secrets:")).join(" ").trim();
    const how = err?.status != null ? `exit ${err.status}` : err?.signal ? `signal ${err.signal}` : "no status";
    throw new CezarLaunchError(`cezar secrets resolve failed (${how})${said ? `: ${said}` : " — run \`cezar secrets list --workspace` for the workspace store"}`);
  }
  const values = parseResolved(text, names);
  return names.map((name) => {
    const { hosts, header, scheme } = bindings[name];
    const grant = { name, value: values[name], hosts, header, scheme: SCHEMES[scheme] ?? "" };
    return grant.scheme === "Basic" ? { ...grant, username: BASIC_USERNAME } : grant;
  });
}
