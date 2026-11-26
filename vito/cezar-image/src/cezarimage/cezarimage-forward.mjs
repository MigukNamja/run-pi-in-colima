import * as nodeNet from "node:net";
import { networkInterfaces } from "node:os";
import { COCKPIT_HOST, COCKPIT_PORT, FORWARD_INTERFACE, CezarImageError } from "./cezarimage-shared.mjs";

export function forwardAddress({ interfaces = networkInterfaces() } = {}) {
  const found = (interfaces[FORWARD_INTERFACE] ?? []).find((a) => a.family === "IPv4" || a.family === 4);
  if (!found) throw new CezarImageError(`no IPv4 address on ${FORWARD_INTERFACE}: the cockpit cannot be published`);
  return found.address;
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
