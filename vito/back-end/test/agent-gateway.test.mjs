import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { startGateway } from "../agent-gateway/src/gateway.mjs";

let gw;
let token;
let calls;
let log;

beforeEach(async () => {
  calls = [];
  log = [];
  const rec = (name) => async (scope, arg) => {
    calls.push([name, scope.runId, arg]);
    return name === "readIssue" ? { number: arg, title: "t" } : undefined;
  };
  gw = await startGateway({
    handlers: { report: rec("report"), dispatch: rec("dispatch"), readIssue: rec("readIssue"), labels: rec("labels") },
    audit: (e) => log.push(e),
    maxBodyBytes: 256,
  });
  token = gw.issue({ runId: "r1", issue: 7 });
});

afterEach(() => gw.stop());

function call(method, path, { auth = `Bearer ${token}`, body } = {}) {
  return fetch(`http://127.0.0.1:${gw.port}${path}`, {
    method,
    headers: { ...(auth ? { authorization: auth } : {}), "content-type": "application/json" },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("binds loopback on an ephemeral port", () => {
  assert.ok(gw.port > 0);
});

test("missing, malformed and unknown tokens are refused 401 and never reach a handler", async () => {
  for (const auth of [null, "Bearer nope", `Bearer ${"0".repeat(64)}`, token.toUpperCase()]) {
    assert.equal((await call("POST", "/v1/report", { auth, body: {} })).status, 401);
  }
  assert.deepEqual(calls, []);
  assert.equal(log.at(-1).result, "unauthorized");
  assert.equal((await call("GET", "/v1/nowhere", { auth: null })).status, 401);
  assert.equal((await call("POST", "/v1/issues/7", { auth: "Bearer nope", body: {} })).status, 401);
  assert.deepEqual(calls, []);
});

test("report and dispatch forward to the handlers with the run scope", async () => {
  assert.equal((await call("POST", "/v1/report", { body: { state: "working" } })).status, 202);
  assert.equal((await call("POST", "/v1/dispatch", { body: { to: "x" } })).status, 202);
  assert.deepEqual(calls.map((c) => c.slice(0, 2)), [["report", "r1"], ["dispatch", "r1"]]);
});

test("the own issue is readable, another issue is refused", async () => {
  const ok = await call("GET", "/v1/issues/7");
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { number: 7, title: "t" });
  assert.equal((await call("GET", "/v1/issues/8")).status, 403);
});

test("named labels are changed, any other label is refused whole", async () => {
  assert.equal((await call("PUT", "/v1/issues/7/labels", { body: { add: ["agent-done"], remove: ["agent-working"] } })).status, 200);
  const bad = await call("PUT", "/v1/issues/7/labels", { body: { add: ["agent-done", "ready-for-agent"] } });
  assert.equal(bad.status, 403);
  assert.equal(calls.filter((c) => c[0] === "labels").length, 1);
  assert.equal((await call("PUT", "/v1/issues/7/labels", { body: { add: [1] } })).status, 400);
  assert.equal((await call("PUT", "/v1/issues/8/labels", { body: { add: ["agent-done"] } })).status, 403);
});

test("every non-allowlisted route or method is refused with a valid token", async () => {
  const cases = [
    ["GET", "/v1/runs"], ["POST", "/v1/runs"], ["DELETE", "/v1/issues/7"], ["POST", "/v1/issues/7"],
    ["GET", "/v1/report"], ["POST", "/v1/issues/7/labels"], ["GET", "/api/vito/token"], ["POST", "/v1/issues/7/close"],
  ];
  for (const [m, p] of cases) {
    const s = (await call(m, p, { body: m === "GET" ? undefined : {} })).status;
    assert.ok(s === 404 || s === 405, `${m} ${p} -> ${s}`);
  }
  assert.deepEqual(calls, []);
});

test("method and path mismatches on known routes are 405 and unknown paths 404", async () => {
  assert.equal((await call("GET", "/v1/report")).status, 405);
  assert.equal((await call("GET", "/v1/dispatch")).status, 405);
  assert.equal((await call("POST", "/v1/issues/7", { body: {} })).status, 405);
  assert.equal((await call("GET", "/v1/issues/7/labels")).status, 405);
  assert.equal((await call("GET", "/v1/other")).status, 404);
  assert.equal((await call("GET", "/v1/issues/x")).status, 404);
  assert.deepEqual(calls, []);
});

test("a wrong method on another issue's route is 405 before the scope check", async () => {
  assert.equal((await call("POST", "/v1/issues/8", { body: {} })).status, 405);
});

test("oversized and malformed bodies are refused", async () => {
  assert.equal((await call("POST", "/v1/report", { body: "{not json" })).status, 400);
  const big = await call("POST", "/v1/report", { body: { pad: "x".repeat(1000) } }).catch(() => ({ status: 413 }));
  assert.equal(big.status, 413);
});

test("a revoked token is refused and tokens are per run", async () => {
  const other = gw.issue({ runId: "r2", issue: 9 });
  assert.notEqual(other, token);
  gw.revoke("r1");
  assert.equal((await call("GET", "/v1/issues/7")).status, 401);
  assert.equal((await call("GET", "/v1/issues/9", { auth: `Bearer ${other}` })).status, 200);
});

test("a throwing handler yields 502 without leaking its message", async () => {
  gw.stop();
  gw = await startGateway({ handlers: { report: async () => { throw new Error("secret boom"); } } });
  token = gw.issue({ runId: "r1", issue: 7 });
  const res = await call("POST", "/v1/report", { body: {} });
  assert.equal(res.status, 502);
  assert.ok(!(await res.text()).includes("secret"));
});

test("the token never appears in the audit log", async () => {
  await call("GET", "/v1/issues/7");
  await call("GET", "/v1/issues/7", { auth: "Bearer nope" });
  assert.ok(!JSON.stringify(log).includes(token));
  assert.ok(log.length >= 2);
});
