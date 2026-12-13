import assert from "node:assert/strict";
import { createHash } from "node:crypto";

export const UPSTREAM_HOST = "api.probe.test";
export const UNBOUND_HOST = "other.probe.test";

export const digest = (text) => {
  assert(typeof text === "string", `digest hashes ${typeof text}, and callers hand it the header value string the client sends`);
  const out = createHash("sha256").update(text).digest("hex");
  assert(out.length === 64, `digest produced ${out.length} hex characters, and a sha256 digest is always 64 hex characters`);
  return out;
};

export const UPSTREAM_SCRIPT = `
const fs = require("fs"), https = require("https"), crypto = require("crypto");
https.createServer({ key: fs.readFileSync("/leaf/leaf.key"), cert: fs.readFileSync("/leaf/leaf.crt") }, (req, res) => {
  const d = crypto.createHash("sha256").update(String(req.headers.authorization || "")).digest("hex");
  res.writeHead(200, { "content-length": d.length });
  res.end(d);
}).listen(443, "0.0.0.0", () => console.log("upstream-up"));
`;

export const CLIENT_SCRIPT = `
const http = require("http"), tls = require("tls");
const [authority, header] = process.argv.slice(1);
const say = (o) => { console.log(JSON.stringify(o)); process.exit(0); };
const req = http.request({ host: "vitoproxy", port: 3128, method: "CONNECT", path: authority });
req.on("connect", (res, sock) => {
  if (res.statusCode !== 200) return say({ connect: res.statusCode });
  const host = authority.split(":")[0];
  const s = tls.connect({ socket: sock, servername: host }, () => {
    const h = header ? "authorization: " + header + "\\r\\n" : "";
    s.write("GET / HTTP/1.1\\r\\nhost: " + host + "\\r\\n" + h + "connection: close\\r\\n\\r\\n");
  });
  let raw = "";
  s.on("data", (c) => { raw += c; });
  s.on("end", () => { const [head, ...b] = raw.split("\\r\\n\\r\\n"); say({ connect: 200, status: Number(head.split(" ")[1]), body: b.join("") }); });
  s.on("error", (e) => say({ error: e.code || e.message }));
});
req.on("error", (e) => say({ error: e.code || e.message }));
req.end();
`;

export const DIRECT_SCRIPT = `
const done = (v) => { console.log(v); process.exit(0); };
require("net").connect({ host: "1.1.1.1", port: 443, timeout: 3000 })
  .on("connect", () => done("reached"))
  .on("timeout", () => done("blocked"))
  .on("error", () => done("blocked"));
`;
