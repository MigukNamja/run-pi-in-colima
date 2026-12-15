import net from "node:net";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function waitFor(cond, { timeoutMs = 2000, step = 5 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (!cond() && Date.now() < deadline) await sleep(step);
  return cond();
}

export function upstreamOn(sockPath, onChunk) {
  const server = net.createServer((client) => {
    client.on("data", (d) => onChunk(client, d.toString()));
    client.on("error", () => {});
  });
  return new Promise((resolveUp) => server.listen(sockPath, () => resolveUp(server)));
}

export async function upstreamSocket(sockPath) {
  const seen = [];
  const buffers = new Map();
  const server = await upstreamOn(sockPath, (client, text) => {
    const buf = (buffers.get(client) ?? "") + text;
    const cut = buf.lastIndexOf("\n");
    buffers.set(client, buf.slice(cut + 1));
    for (const line of buf.slice(0, cut + 1).split("\n").filter(Boolean)) {
      const frame = JSON.parse(line);
      seen.push(frame);
      client.write(`${JSON.stringify({ id: frame.id, result: { ok: true } })}\n`);
    }
  });
  return { server, seen };
}


export const hello = (token) => ({ id: "h1", method: "broker.hello", params: { token } });

export const report = (over = {}) => {
  const { id, ...params } = over;
  return {
    id: id ?? "r1",
    method: "pane.report_agent",
    params: { pane_id: "FORGED", source: "rogue", agent: "evil", state: "working", seq: 1, ...params },
  };
};