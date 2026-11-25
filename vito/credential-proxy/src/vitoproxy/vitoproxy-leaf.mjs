import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isIP } from "node:net";
import { VitoProxyError } from "./vitoproxy-shared.mjs";

function openssl(args, cwd) {
  const r = spawnSync("openssl", args, { cwd, encoding: "utf8" });
  if (r.error || r.status !== 0) throw new VitoProxyError(`openssl ${args[0]} failed`);
}

function sanFor(host) {
  return `subjectAltName=${isIP(host) ? "IP" : "DNS"}:${host}`;
}

export function mintLeaf({ host, caCert, caKey }) {
  const dir = mkdtempSync(join(tmpdir(), "vitoleaf-"));
  try {
    writeFileSync(join(dir, "ext"), `${sanFor(host)}\nextendedKeyUsage=serverAuth\n`);
    openssl(["ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", "leaf.key"], dir);
    openssl(["req", "-new", "-key", "leaf.key", "-subj", `/CN=${host}`, "-out", "leaf.csr"], dir);
    openssl(["x509", "-req", "-in", "leaf.csr", "-CA", caCert, "-CAkey", caKey, "-set_serial", `0x${randomBytes(8).toString("hex")}`, "-days", "2", "-extfile", "ext", "-out", "leaf.crt"], dir);
    return { key: readFileSync(join(dir, "leaf.key"), "utf8"), cert: readFileSync(join(dir, "leaf.crt"), "utf8") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function leafCache({ caCert, caKey }) {
  const cache = new Map();
  return (host) => {
    if (!cache.has(host)) cache.set(host, mintLeaf({ host, caCert, caKey }));
    return cache.get(host);
  };
}
