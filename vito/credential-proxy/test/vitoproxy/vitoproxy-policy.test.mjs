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

const twoRepos = parseGrants([
  { name: "GIT_A", value: "tok-a", hosts: ["github.com"], header: "authorization", scheme: "Basic", repo: "MigukNamja/Run-Pi-In-Colima" },
  { name: "GIT_B", value: "tok-b", hosts: ["github.com"], header: "authorization", scheme: "Basic", repo: "migukNamja/cezar-fork.git" },
  { name: "API", value: "tok-api", hosts: ["api.github.com"], header: "authorization", scheme: "Bearer", repo: "MigukNamja/cezar-fork" },
]);
const auth = { authorization: "Basic p" };

test("two repos on one host each get their own token, case-insensitively", () => {
  const a = decide(twoRepos, { host: "github.com", path: "/miguknamja/RUN-PI-IN-COLIMA.git/info/refs?service=git-receive-pack", headers: auth });
  const b = decide(twoRepos, { host: "github.com", path: "/MigukNamja/cezar-fork.git/git-upload-pack", headers: auth });
  assert.deepEqual([a.secret, a.value], ["GIT_A", "Basic tok-a"]);
  assert.deepEqual([b.secret, b.value], ["GIT_B", "Basic tok-b"]);
});

test("a repo no grant lists is refused, as is a path naming no repo", () => {
  for (const path of ["/Other/repo.git/info/refs", "/", "/MigukNamja", undefined]) {
    assert.deepEqual(decide(twoRepos, { host: "github.com", path, headers: auth }), { action: "refuse", reason: "unbound-repo", secret: null });
  }
});

test("the API form /repos/<owner>/<repo>/ matches its repo only", () => {
  const ok = decide(twoRepos, { host: "api.github.com", path: "/repos/MigukNamja/Cezar-Fork/pulls", headers: { authorization: "Bearer p" } });
  assert.equal(ok.secret, "API");
  const no = decide(twoRepos, { host: "api.github.com", path: "/repos/MigukNamja/run-pi-in-colima/pulls", headers: { authorization: "Bearer p" } });
  assert.equal(no.reason, "unbound-repo");
});

test("a grant without a repo binding still matches any path on its host", () => {
  assert.equal(decide(grants, { host: "api.github.com", path: "/anything", headers: { authorization: "Bearer p" } }).action, "inject");
});

test("an unusable repo binding is refused at parse", () => {
  for (const repo of ["", "noslash", "a/b/c", 5]) {
    assert.throws(() => parseGrants([{ name: "X", value: "v", hosts: ["h"], header: "a", repo }]), /repo binding/);
  }
});

test("the Brave search grant injects X-Subscription-Token for api.search.brave.com only", () => {
  const brave = parseGrants([{ name: "BRAVE_API_KEY", value: "real-brave", hosts: ["api.search.brave.com"], header: "X-Subscription-Token", scheme: "" }]);
  const ok = decide(brave, { host: "api.search.brave.com", port: 443, path: "/res/v1/web/search?q=x", headers: { Accept: "application/json", "X-Subscription-Token": "placeholder" } });
  assert.deepEqual(ok, { action: "inject", secret: "BRAVE_API_KEY", header: "x-subscription-token", value: "real-brave" });
  for (const host of ["search.brave.com", "api.search.brave.com.evil.test", "duckduckgo.com", "example.com"]) {
    assert.deepEqual(decide(brave, { host, port: 443, headers: { "X-Subscription-Token": "placeholder" } }), { action: "refuse", reason: "unbound-host", secret: null }, host);
  }
});
