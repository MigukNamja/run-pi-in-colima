import * as nodeNet from "node:net";
import { COCKPIT_HOST, COCKPIT_PORT, CezarImageError } from "./cezarimage-shared.mjs";

const TARGET_SHAPE = /^([^:\s]+):(\d+)$/;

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

export function startForwarder({ listen = COCKPIT_HOST, port = COCKPIT_PORT, target = { host: COCKPIT_HOST, port: COCKPIT_PORT }, net = nodeNet } = {}) {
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
