import * as nodeNet from "node:net";
import { networkInterfaces } from "node:os";
import { COCKPIT_HOST, COCKPIT_PORT, EMBED_FORWARD_ENV, EMBED_LOOPBACK, FORWARD_INTERFACE, SYSTEMONE_FORWARD_ENV, SYSTEMONE_LOOPBACK, CezarImageError } from "./cezarimage-shared.mjs";

const TARGET_SHAPE = /^([^:\s]+):(\d+)$/;

export function forwardAddress({ interfaces = networkInterfaces() } = {}) {
  const found = (interfaces[FORWARD_INTERFACE] ?? []).find((a) => a.family === "IPv4" || a.family === 4);
  if (!found) throw new CezarImageError(`no IPv4 address on ${FORWARD_INTERFACE}: the cockpit cannot be reached from the publish container`);
  return found.address;
}

export function parseForwardArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--listen") out.listen = argv[++i];
    else if (argv[i] === "--target") out.target = argv[++i];
    else throw new CezarImageError(`unknown forwarder argument ${argv[i]}`);
  }
  const m = TARGET_SHAPE.exec(out.target ?? "");
  if (!m) throw new CezarImageError("--target host:port is required");
  if (!out.listen) throw new CezarImageError("--listen address is required");
  return { listen: out.listen, port: COCKPIT_PORT, target: { host: m[1], port: Number(m[2]) } };
}

export function forwardTarget(env, envName) {
  const raw = env[envName];
  if (raw === undefined || raw === "") return null;
  const m = TARGET_SHAPE.exec(raw);
  const port = m ? Number(m[2]) : 0;
  if (port < 1 || port > 65535) throw new CezarImageError(`${envName} must be host:port, got '${raw}'`);
  return { host: m[1], port };
}

export function startRouteForward({ env, envName, loopback, forward = startForwarder }) {
  const target = forwardTarget(env, envName);
  if (!target) return null;
  return forward({ listen: loopback.listen, port: loopback.port, target });
}

export const embedForwardTarget = (env) => forwardTarget(env, EMBED_FORWARD_ENV);

export function startEmbedForward({ env, forward = startForwarder }) {
  return startRouteForward({ env, envName: EMBED_FORWARD_ENV, loopback: EMBED_LOOPBACK, forward });
}

export function startSystemOneForward({ env, forward = startForwarder }) {
  return startRouteForward({ env, envName: SYSTEMONE_FORWARD_ENV, loopback: SYSTEMONE_LOOPBACK, forward });
}

export function startForwarder({ listen = forwardAddress(), port = COCKPIT_PORT, target = { host: COCKPIT_HOST, port: COCKPIT_PORT }, net = nodeNet } = {}) {
  const server = net.createServer((client) => {
    const upstream = net.connect(target.port, target.host);
    client.pipe(upstream).pipe(client);
    const close = () => { client.destroy(); upstream.destroy(); };
    client.on("error", close);
    upstream.on("error", close);
    client.on("close", close);
    upstream.on("close", close);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, listen, () => resolve(server));
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const { listen, port, target } = parseForwardArgs(process.argv.slice(2));
    await startForwarder({ listen, port, target });
  } catch (err) {
    if (!(err instanceof CezarImageError)) throw err;
    process.stderr.write(`forwarder refused: ${err.message}\n`);
    process.exit(1);
  }
}
