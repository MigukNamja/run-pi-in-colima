import assert from "node:assert";
import { NETWORK_ALIAS } from "./proxylifecycle-shared.mjs";
import { GITHUB_SENTINEL, GITHUB_TLS_PORT } from "./proxylifecycle-github.mjs";
import { STEWARD_PORT } from "./proxylifecycle-config.mjs";
import { loadEgressAllowlist } from "./proxylifecycle-egress.mjs";

export const MANAGER_LABEL = "runpi.manager";
export const MANAGER_NAME_PREFIX = "rpi-manager-";
export const MANAGER_STEWARD_PORT = STEWARD_PORT;
export const MANAGER_CA_PATH = "/opt/manager/ca/proxy-ca.pem";
export const MANAGER_FORWARDER_PATH = "/opt/manager/forwarder";
export const MANAGER_IMAGE_TAG = "rpi-manager:probe";

const SECRET_NAME = /TOKEN|SECRET|PASSWORD|CREDENTIAL|API_?KEY|PRIVATE/i;

const MANAGER_REACHABLE = [
  {
    id: "steward",
    host: NETWORK_ALIAS,
    ports: MANAGER_STEWARD_PORT,
    reason: "the steward is the manager's one action surface; it is reached through a listener on the credential proxy sidecar that forwards to the host steward, because an internal network has no route to the host",
  },
  {
    id: "models",
    host: NETWORK_ALIAS,
    ports: "proxy",
    reason: "model traffic goes through the credential proxy's provider listeners, the same peer the AFK sandbox uses, so no key lives in the manager container",
  },
  {
    id: "github",
    host: NETWORK_ALIAS,
    ports: GITHUB_TLS_PORT,
    reason: "GitHub is read through the proxy's read-only TLS route under the per-run private CA; the container never dials github.com",
  },
];

export function managerAllowlist() {
  const base = loadEgressAllowlist();
  assert(Array.isArray(base.blocked), `the reused blocked destination list arrives as an array (got ${typeof base.blocked})`);
  const allowlist = {
    version: 1,
    note: "What the manager container may reach on its internal run network. The blocked list is the #936 list reused as data, so a destination blocked for the AFK sandbox stays blocked here.",
    reachable: MANAGER_REACHABLE.map((e) => ({ ...e })),
    blocked: base.blocked,
  };
  assert(
    allowlist.reachable.every((e) => e.id.length > 0 && e.host === NETWORK_ALIAS && e.reason.length > 0),
    `every reachable destination names an id, the ${NETWORK_ALIAS} alias and a reason (checked ${JSON.stringify(MANAGER_REACHABLE.map((e) => [e.id, e.host, e.reason.length > 0]))})`,
  );
  return allowlist;
}

export function managerContainerName(runId) {
  assert(typeof runId === "string" && runId.length > 0, `the manager container name hangs off a non-empty run id (got ${JSON.stringify(runId)})`);
  const name = `${MANAGER_NAME_PREFIX}${runId}`;
  assert(name.startsWith(MANAGER_NAME_PREFIX), `the manager container name keeps the shared ${MANAGER_NAME_PREFIX} prefix (built ${JSON.stringify(name)})`);
  assert(name.endsWith(runId), `the manager container name ends with its run id (built ${JSON.stringify(name)} for run ${JSON.stringify(runId)})`);
  return name;
}

export function managerEnv(extra = {}) {
  assert(typeof extra === "object" && extra !== null, `the manager env overrides arrive as an object (got ${typeof extra})`);
  const env = {
    SSL_CERT_FILE: MANAGER_CA_PATH,
    NODE_EXTRA_CA_CERTS: MANAGER_CA_PATH,
    GH_HOST: `${NETWORK_ALIAS}:${GITHUB_TLS_PORT}`,
    VITO_STEWARD_URL: `http://${NETWORK_ALIAS}:${MANAGER_STEWARD_PORT}`,
    ...extra,
  };
  for (const [name, value] of Object.entries(env)) {
    if (SECRET_NAME.test(name) && value !== GITHUB_SENTINEL) throw new Error(`manager env ${name} would carry a credential; only the sentinel placeholder may be named like one`);
  }
  assert(
    Object.entries(env).every(([name, value]) => !SECRET_NAME.test(name) || value === GITHUB_SENTINEL),
    `a surviving manager env carries no credential-shaped name outside the ${GITHUB_SENTINEL} sentinel (${Object.entries(env).filter(([name, value]) => SECRET_NAME.test(name) && value !== GITHUB_SENTINEL).map(([name]) => name).join(", ") || "none"})`,
  );
  return env;
}

export function managerNetworkArgs(network) {
  assert(typeof network === "string" && network.length > 0 && network !== "host", `the manager network is a named network, never the host network (got ${JSON.stringify(network)})`);
  const args = ["network", "create", "--internal", "--label", `${MANAGER_LABEL}=1`, network];
  assert(args.includes("--internal"), "the manager network is created internal");
  assert(args[args.length - 1] === network, "the created network carries the requested name");
  return args;
}

export function managerRunArgs({ network, image, runId, caFile, forwarderDir, command = [], env = {} }) {
  if (!network || network === "host") throw new Error("the manager container runs on a named internal network, never the host network");
  if (!caFile || !forwarderDir) throw new Error("the manager container needs the CA certificate file and the forwarder directory to mount");
  const envArgs = Object.entries(managerEnv(env)).flatMap(([k, v]) => ["--env", `${k}=${v}`]);
  const args = [
    "run", "--rm", "--name", managerContainerName(runId), "--label", `${MANAGER_LABEL}=1`,
    "--network", network, "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "-v", `${caFile}:${MANAGER_CA_PATH}:ro`,
    "-v", `${forwarderDir}:${MANAGER_FORWARDER_PATH}:ro`,
    ...envArgs, image, ...command,
  ];
  assert(args.includes("--cap-drop") && args.includes("ALL"), "the manager run drops all capabilities");
  assert(args[args.length - 1] === (command.length ? command[command.length - 1] : image), "the run args end with the command or the pinned image");
  return args;
}
