import { test } from "node:test";
import assert from "node:assert/strict";
import { UNBOUND_DEFAULT, decide, parseGrants } from "../../src/vitoproxy/vitoproxy-policy.mjs";

const grants = parseGrants([
  { name: "GH_TOKEN", value: "real-gh", hosts: ["api.github.com"], header: "Authorization", scheme: "Bearer" },
  { name: "LLM_KEY", value: "real-llm", hosts: ["api.example.com"], header: "x-api-key" },
]);

test("an exact host match with the right header and scheme injects the real value", () => {
  const d = decide(grants, { host: "API.github.com.", port: 443, headers: { Authorization: "Bearer placeholder" } });
  assert.deepEqual(d, { action: "inject", secret: "GH_TOKEN", header: "authorization", value: "Bearer real-gh" });
});

test("a schemeless secret replaces the raw header value", () => {
  const d = decide(grants, { host: "api.example.com", headers: { "X-Api-Key": "placeholder" } });
  assert.equal(d.value, "real-llm");
});

test("a bound host with the wrong header or scheme is refused, naming the secret", () => {
  for (const headers of [{}, { "x-api-key": "p" }, { authorization: "Basic p" }, { authorization: "Bearer" }, { authorization: "Bearer " }]) {
    assert.deepEqual(decide(grants, { host: "api.github.com", headers }), { action: "refuse", reason: "wrong-header-or-scheme", secret: "GH_TOKEN" });
  }
});

test("a secret is never injected for a host it is not bound to", () => {
  for (const host of ["evil.example.org", "github.com", "api.github.com.evil.org", "xapi.github.com"]) {
    const d = decide(grants, { host, headers: { authorization: "Bearer p" } });
    assert.equal(d.action, "refuse");
    assert.equal(d.value, undefined);
  }
});

test("an unbound host is refused by default and passes only when asked", () => {
  assert.equal(UNBOUND_DEFAULT, "refuse");
  const req = { host: "registry.npmjs.org", headers: {} };
  assert.deepEqual(decide(grants, req), { action: "refuse", reason: "unbound-host", secret: null });
  assert.deepEqual(decide(grants, req, "pass"), { action: "pass", secret: null });
});

test("two secrets on one host: the one whose header is presented wins", () => {
  const two = parseGrants([
    { name: "A", value: "va", hosts: ["h.test"], header: "x-a" },
    { name: "B", value: "vb", hosts: ["h.test"], header: "x-b" },
  ]);
  assert.equal(decide(two, { host: "h.test", headers: { "x-b": "p" } }).secret, "B");
});

test("a malformed grant refuses without echoing the value", () => {
  const bad = [
    { name: "X", value: "topsecret", hosts: [], header: "a" },
    { name: "X", value: "topsecret", hosts: ["*.github.com"], header: "a" },
    { name: "X", value: "topsecret", hosts: ["h"], header: "bad header" },
    { name: "X", value: "", hosts: ["h"], header: "a" },
    { name: "X", value: "topsecret", hosts: ["h"], header: "a", scheme: "two words" },
  ];
  for (const g of bad) assert.throws(() => parseGrants([g]), (e) => e.name === "VitoProxyError" && !e.message.includes("topsecret"));
  assert.throws(() => parseGrants("nope"), /list/);
});

test("gh's 'token' scheme on a placeholder is injected as the grant's Bearer value", () => {
  const d = decide(grants, { host: "api.github.com", headers: { authorization: "token placeholder" } });
  assert.deepEqual(d, { action: "inject", secret: "GH_TOKEN", header: "authorization", value: "Bearer real-gh" });
  assert.equal(decide(grants, { host: "api.github.com", headers: { authorization: "token" } }).action, "refuse");
});

test("a Basic grant with a username injects base64(user:secret) and never the bare secret", () => {
  const g = parseGrants([{ name: "GH", value: "pat", hosts: ["github.com"], header: "Authorization", scheme: "Basic", username: "x-access-token" }]);
  const d = decide(g, { host: "github.com", headers: { authorization: "Basic placeholder" } });
  assert.equal(d.value, `Basic ${Buffer.from("x-access-token:pat").toString("base64")}`);
  assert.equal(decide(g, { host: "github.com", headers: { authorization: "Bearer p" } }).action, "refuse");
});

test("a Basic grant needs a colon-free username and only Basic may carry one", () => {
  const base = { name: "GH", value: "pat", hosts: ["github.com"], header: "Authorization" };
  for (const bad of [{ scheme: "Basic" }, { scheme: "Basic", username: "a:b" }, { scheme: "Bearer", username: "u" }]) {
    assert.throws(() => parseGrants([{ ...base, ...bad }]), /username/);
  }
});
