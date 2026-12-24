import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { join } from "node:path";

export function methodClass(method) {
  assert(typeof method === "string", `methodClass is handed the ${typeof method} a request carries, and every caller passes the request's method string`);
  const m = String(method).toUpperCase();
  const cls = m === "GET" || m === "HEAD" || m === "OPTIONS" ? "read" : m === "CONNECT" ? "tunnel" : "write";
  assert(cls === "read" || cls === "tunnel" || cls === "write", `methodClass classified ${m} as ${cls}, and a class outside read, tunnel and write would file the egress nowhere the audit looks`);
  return cls;
}

export function logRecord({ host, port, method, status, bytes, secret }) {
  const rec = {
    host: String(host),
    port: Number(port),
    method: methodClass(method),
    status: Number(status),
    bytes: Number(bytes),
    secret: secret ?? null,
  };
  assert(rec.method === "read" || rec.method === "tunnel" || rec.method === "write", `logRecord filed ${rec.host} under class ${rec.method}, and a record whose method is none of the three classes tells the egress audit nothing`);
  assert(rec.secret === null || typeof rec.secret === "string", `logRecord names the secret as ${JSON.stringify(rec.secret)}, and a record that is neither a name nor null would carry a value it must never hold`);
  return JSON.stringify(rec);
}

export function egressRecord({ logDir, file }) {
  assert(typeof logDir === "string" && logDir.length > 0, `egressRecord files to ${typeof logDir}, and every proxy route hands it the access log directory its entries land in`);
  assert(typeof file === "string" && file.length > 0, `egressRecord files as ${JSON.stringify(file)}, and every proxy route hands it the access log file name inside that directory`);
  const path = join(logDir, file);
  return (line) => {
    assert(typeof line === "string", `the egress record appends ${typeof line}, and logRecord renders each entry as a line of JSON`);
    assert(line.length > 0, `the egress record appended an empty line, and a blank entry would file nothing in the access log`);
    try {
      return appendFileSync(path, `${line}\n`);
    } catch (e) {
      process.stderr.write(`vitoproxy: egress log write failed for ${path}: ${e.message} — the record is dropped and the proxy keeps serving\n`);
    }
  };
}
