import { test } from "node:test";
import assert from "node:assert/strict";
import { logRecord, methodClass } from "../../src/vitoproxy/vitoproxy-egresslog.mjs";

test("a record carries host, port, method class, status, bytes and the secret's name only", () => {
  const rec = JSON.parse(logRecord({ host: "api.github.com", port: 443, method: "post", status: 200, bytes: 42, secret: "GH_TOKEN", value: "real", headers: { authorization: "Bearer real" } }));
  assert.deepEqual(rec, { host: "api.github.com", port: 443, method: "write", status: 200, bytes: 42, secret: "GH_TOKEN" });
});

test("a request that used no secret logs a null name", () => {
  assert.equal(JSON.parse(logRecord({ host: "h", port: 80, method: "GET", status: 403, bytes: 0 })).secret, null);
});

test("method classes", () => {
  assert.deepEqual(["GET", "head", "OPTIONS", "CONNECT", "PUT", "DELETE"].map(methodClass), ["read", "read", "read", "tunnel", "write", "write"]);
});
