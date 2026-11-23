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
  return {
    version: 1,
    note: "What the manager container may reach on its internal run network. The blocked list is the #936 list reused as data, so a destination blocked for the AFK sandbox stays blocked here.",
    reachable: MANAGER_REACHABLE.map((e) => ({ ...e })),
    blocked: base.blocked,
  };
}

export function managerContainerName(runId) {
  return `${MANAGER_NAME_PREFIX}${runId}`;
}

export function managerEnv(extra = {}) {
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
  return env;
}

export function managerNetworkArgs(network) {
  return ["network", "create", "--internal", "--label", `${MANAGER_LABEL}=1`, network];
}

export function managerRunArgs({ network, image, runId, caFile, forwarderDir, command = [], env = {} }) {
  if (!network || network === "host") throw new Error("the manager container runs on a named internal network, never the host network");
  if (!caFile || !forwarderDir) throw new Error("the manager container needs the CA certificate file and the forwarder directory to mount");
  const envArgs = Object.entries(managerEnv(env)).flatMap(([k, v]) => ["--env", `${k}=${v}`]);
  return [
    "run", "--rm", "--name", managerContainerName(runId), "--label", `${MANAGER_LABEL}=1`,
    "--network", network, "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "-v", `${caFile}:${MANAGER_CA_PATH}:ro`,
    "-v", `${forwarderDir}:${MANAGER_FORWARDER_PATH}:ro`,
    ...envArgs, image, ...command,
  ];
}
