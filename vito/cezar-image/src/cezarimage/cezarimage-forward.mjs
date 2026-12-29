import assert from "node:assert/strict";
import * as nodeNet from "node:net";
import { networkInterfaces } from "node:os";
import { COCKPIT_HOST, COCKPIT_PORT, EMBED_FORWARD_ENV, EMBED_LOOPBACK, FORWARD_INTERFACE, SPLASH_FORWARD_ENV, SPLASH_LOOPBACK, SEARXNG_FORWARD_ENV, SEARXNG_LOOPBACK, SYSTEMONE_FORWARD_ENV, SYSTEMONE_LOOPBACK, CezarImageError } from "./cezarimage-shared.mjs";

const TARGET_SHAPE = /^([^:\s]+):(\d+)$/;

export function forwardAddress({ interfaces = networkInterfaces() } = {}) {
  assert(typeof interfaces === "object", `forwardAddress reads ${typeof interfaces}, and the default networkInterfaces() answers the table this lookup indexes by interface name`);
  const found = (interfaces[FORWARD_INTERFACE] ?? []).find((a) => a.family === "IPv4" || a.family === 4);
  if (!found) throw new CezarImageError(`no IPv4 address on ${FORWARD_INTERFACE}: the cockpit cannot be reached from the publish container`);
  assert(found.address.length > 0, `the IPv4 address found on ${FORWARD_INTERFACE} is ${JSON.stringify(found.address)}, and an empty address would make every forwarded connection fail`);
  return found.address;
}

export function parseForwardArgs(argv) {
  assert(Array.isArray(argv), `parseForwardArgs reads ${typeof argv}, and the entry hands it process.argv.slice(2)`);
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--listen") out.listen = argv[++i];
    else if (argv[i] === "--target") out.target = argv[++i];
    else throw new CezarImageError(`unknown forwarder argument ${argv[i]}`);
  }
  const m = TARGET_SHAPE.exec(out.target ?? "");
  if (!m) throw new CezarImageError("--target host:port is required");
  if (!out.listen) throw new CezarImageError("--listen address is required");
  const target = { host: m[1], port: Number(m[2]) };
  assert(Number.isInteger(target.port), `parseForwardArgs answered port ${target.port}, and net.connect binds the integer port TARGET_SHAPE matched`);
  return { listen: out.listen, port: COCKPIT_PORT, target };
}

export function forwardTarget(env, envName) {
  assert(typeof env === "object", `forwardTarget reads ${typeof env}, and its callers hand it the process env carrying ${envName}`);
  const raw = env[envName];
  if (raw === undefined || raw === "") return null;
  const m = TARGET_SHAPE.exec(raw);
  const port = m ? Number(m[2]) : 0;
  if (port < 1 || port > 65535) throw new CezarImageError(`${envName} must be host:port, got '${raw}'`);
  assert(m !== null, `forwardTarget parsed port ${port} from '${raw}', and reading the host out of m would crash if the shape regex had not matched`);
  return { host: m[1], port };
}

export function startRouteForward({ env, envName, loopback, forward = startForwarder }) {
  assert(typeof forward === "function", `startRouteForward starts ${typeof forward}, and callers hand it startForwarder unless a test substitutes a fake`);
  assert(typeof loopback === "object", `startRouteForward binds ${typeof loopback}, and every caller passes the frozen loopback listen and port from cezarimage-shared`);
  const target = forwardTarget(env, envName);
  if (!target) return null;
  return forward({ listen: loopback.listen, port: loopback.port, target });
}

export function embedForwardTarget(env) {
  assert(typeof env === "object", `embedForwardTarget reads ${typeof env}, and startImageCockpit hands it the env carrying ${EMBED_FORWARD_ENV}`);
  const target = forwardTarget(env, EMBED_FORWARD_ENV);
  assert(target === null || Number.isInteger(target.port), `embedForwardTarget resolved ${JSON.stringify(target)}, and the forwarder binds either no target at all or one with an integer port`);
  return target;
}

export function startEmbedForward({ env, forward = startForwarder }) {
  assert(typeof env === "object", `startEmbedForward embeds into ${typeof env}, and the cockpit hands it the process env carrying ${EMBED_FORWARD_ENV}`);
  assert(typeof forward === "function", `startEmbedForward starts ${typeof forward}, and the entry hands it startForwarder unless a test substitutes a fake`);
  return startRouteForward({ env, envName: EMBED_FORWARD_ENV, loopback: EMBED_LOOPBACK, forward });
}

export function startSystemOneForward({ env, forward = startForwarder }) {
  assert(typeof env === "object", `startSystemOneForward embeds into ${typeof env}, and the cockpit hands it the process env carrying ${SYSTEMONE_FORWARD_ENV}`);
  assert(typeof forward === "function", `startSystemOneForward starts ${typeof forward}, and the entry hands it startForwarder unless a test substitutes a fake`);
  return startRouteForward({ env, envName: SYSTEMONE_FORWARD_ENV, loopback: SYSTEMONE_LOOPBACK, forward });
}

export function startSplashForward({ env, forward = startForwarder }) {
  assert(typeof env === "object", `startSplashForward reads ${typeof env}, and the cockpit hands it the process env carrying ${SPLASH_FORWARD_ENV}`);
  assert(typeof forward === "function", `startSplashForward starts ${typeof forward}, and the entry hands it startForwarder unless a test substitutes a fake`);
  return startRouteForward({ env, envName: SPLASH_FORWARD_ENV, loopback: SPLASH_LOOPBACK, forward });
}

export function startSearxngForward({ env, forward = startForwarder }) {
  assert(typeof env === "object", `startSearxngForward reads ${typeof env}, and the cockpit hands it the process env carrying ${SEARXNG_FORWARD_ENV}`);
  assert(typeof forward === "function", `startSearxngForward starts ${typeof forward}, and the entry hands it startForwarder unless a test substitutes a fake`);
  return startRouteForward({ env, envName: SEARXNG_FORWARD_ENV, loopback: SEARXNG_LOOPBACK, forward });
}

export function startForwarder({ listen = forwardAddress(), port = COCKPIT_PORT, target = { host: COCKPIT_HOST, port: COCKPIT_PORT }, net = nodeNet } = {}) {
  assert(typeof net.createServer === "function", `startForwarder listens through ${typeof net.createServer}, and callers hand it node:net unless a test substitutes a fake`);
  const server = net.createServer((client) => {
    assert(Number.isInteger(target.port), `startForwarder connects every accepted client upstream to port ${target.port}, and net.connect needs the integer port the target resolves to`);
    const upstream = net.connect(target.port, target.host);
    client.pipe(upstream).pipe(client);
    const close = () => {
      assert(typeof client.destroy === "function", `close destroys the client socket ${typeof client}, and a client without destroy would leave the forwarded connection open`);
      assert(typeof upstream.destroy === "function", `close destroys the upstream socket ${typeof upstream}, and an upstream without destroy would keep the relay half-open`);
      client.destroy();
      upstream.destroy();
    };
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
