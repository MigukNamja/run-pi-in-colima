import { spawnSync } from "node:child_process";
import { scratchDir } from "../../../../harness/lib/tmpsweep.mjs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import https from "node:https";
import { mintLeaf } from "../../src/vitoproxy/vitoproxy-leaf.mjs";

export const HAS_OPENSSL = spawnSync("openssl", ["version"]).status === 0;

export function makeCa() {
  const dir = scratchDir("vitoca-");
  const run = (args) => spawnSync("openssl", args, { cwd: dir, encoding: "utf8" });
  run(["ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", "ca.key"]);
  run(["req", "-new", "-x509", "-key", "ca.key", "-subj", "/CN=vito-test-ca", "-days", "2", "-out", "ca.crt"]);
  return { dir, caCert: join(dir, "ca.crt"), caKey: join(dir, "ca.key") };
}

export function fakeUpstream(ca, seen) {
  const leaf = mintLeaf({ host: "api.example.test", ...ca });
  const server = https.createServer(leaf, (req, res) => {
    seen.push({ method: req.method, url: req.url, headers: req.headers });
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("upstream-ok");
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}
