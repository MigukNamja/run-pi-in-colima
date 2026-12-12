import assert from "node:assert/strict";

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
