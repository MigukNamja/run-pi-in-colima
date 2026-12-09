import http from "node:http";

export const send = ({ port }, method, path, { headers = {}, body = "" } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: "127.0.0.1", port, method, path, headers: { ...(method === "POST" ? { "content-length": Buffer.byteLength(body) } : {}), ...headers } }, (res) => {
    let out = "";
    res.on("data", (c) => { out += c; });
    res.on("end", () => resolve({ status: res.statusCode, body: out }));
  });
  req.on("error", reject);
  req.end(body);
});