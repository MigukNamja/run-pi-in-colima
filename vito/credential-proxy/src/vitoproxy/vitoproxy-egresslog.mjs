export function methodClass(method) {
  const m = String(method).toUpperCase();
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") return "read";
  if (m === "CONNECT") return "tunnel";
  return "write";
}

export function logRecord({ host, port, method, status, bytes, secret }) {
  return JSON.stringify({
    host: String(host),
    port: Number(port),
    method: methodClass(method),
    status: Number(status),
    bytes: Number(bytes),
    secret: secret ?? null,
  });
}
