import net from "node:net";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function waitFor(cond, { timeoutMs = 2000, step = 5 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (!cond() && Date.now() < deadline) await sleep(step);
  return cond();
}

export function upstreamSocket(sockPath) {
  const seen = [];
  const server = net.createServer((client) => {
    let buf = "";
    client.on("data", (d) => {
      buf += d.toString();
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      const line = buf.slice(0, nl);
      seen.push(JSON.parse(line));
      client.write(`${JSON.stringify({ id: JSON.parse(line).id, result: { ok: true } })}\n`);
    });
    client.on("error", () => {});
  });
  return new Promise((resolveUp) => {
    server.listen(sockPath, () => resolveUp({ server, seen }));
  });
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