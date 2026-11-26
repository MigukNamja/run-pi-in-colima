import * as nodeNet from "node:net";
import { networkInterfaces } from "node:os";
import { COCKPIT_HOST, COCKPIT_PORT, FORWARD_INTERFACE, CezarImageError } from "./cezarimage-shared.mjs";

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
