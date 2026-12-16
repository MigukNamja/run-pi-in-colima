import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isIP } from "node:net";
import { VitoProxyError } from "./vitoproxy-shared.mjs";
import { RUN_CA_DAYS } from "./vitoproxy-ca.mjs";

function openssl(args, cwd) {
  assert(Array.isArray(args), `openssl runs ${typeof args}, and mintLeaf hands it the argv for each certificate step`);
  assert(typeof cwd === "string", `openssl runs in ${typeof cwd}, and mintLeaf hands it the scratch directory its files sit in`);
  const r = spawnSync("openssl", args, { cwd, encoding: "utf8" });
  if (r.error || r.status !== 0) throw new VitoProxyError(`openssl ${args[0]} failed`);
}

function sanFor(host) {
  assert(typeof host === "string", `sanFor binds a leaf for ${typeof host}, and mintLeaf hands it the host string the leaf certifies`);
  assert(host.length > 0, `sanFor bound a leaf to ${JSON.stringify(host)}, and an empty subject alternative name would certify a leaf for no name at all`);
  return `subjectAltName=${isIP(host) ? "IP" : "DNS"}:${host}`;
}

export function mintLeaf({ host, caCert, caKey }) {
  assert(typeof caCert === "string", `mintLeaf signs with ${typeof caCert}, and callers hand it the CA certificate path openssl reads`);
  assert(typeof caKey === "string", `mintLeaf signs with ${typeof caKey}, and callers hand it the CA key path openssl reads`);
  const dir = mkdtempSync(join(tmpdir(), "vitoleaf-"));
  try {
    writeFileSync(join(dir, "ext"), `${sanFor(host)}\nextendedKeyUsage=serverAuth\n`);
    openssl(["ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", "leaf.key"], dir);
    openssl(["req", "-new", "-key", "leaf.key", "-subj", `/CN=${host}`, "-out", "leaf.csr"], dir);
    openssl(["x509", "-req", "-in", "leaf.csr", "-CA", caCert, "-CAkey", caKey, "-set_serial", `0x${randomBytes(8).toString("hex")}`, "-days", String(RUN_CA_DAYS), "-extfile", "ext", "-out", "leaf.crt"], dir);
    return { key: readFileSync(join(dir, "leaf.key"), "utf8"), cert: readFileSync(join(dir, "leaf.crt"), "utf8") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function leafCache({ caCert, caKey }) {
  const cache = new Map();
  return (host) => {
    assert(typeof host === "string", `leafCache mints a leaf for ${typeof host}, and the SNI callback hands it the client's server name or the route's alias`);
    if (!cache.has(host)) cache.set(host, mintLeaf({ host, caCert, caKey }));
    const leaf = cache.get(host);
    assert(typeof leaf.cert === "string", `leafCache served a leaf cert of ${typeof leaf.cert}, and a cache entry without a certificate would hand the TLS server nothing to serve`);
    return leaf;
  };
}
