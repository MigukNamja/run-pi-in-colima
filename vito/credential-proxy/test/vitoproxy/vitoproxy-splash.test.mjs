import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";
import { startProxy } from "../../src/vitoproxy/vitoproxy-lifecycle.mjs";
import { parseGrants } from "../../src/vitoproxy/vitoproxy-policy.mjs";
import { renderHandoff } from "../../src/vitoproxy/vitoproxy-handoff.mjs";
import { startServer } from "../../src/vitoproxy/vitoproxy-main.mjs";

const grants = parseGrants([{ name: "SPLASH_API_KEY", value: "fixture-only", hosts: ["host.docker.internal"], header: "authorization", scheme: "Bearer" }]);

test("startProxy wires the fixed splash route without putting its grant in argv or env", () => {
  const calls = [];
  const docker = (args, options) => { calls.push({ args, options }); return ""; };
  const dir = mkdtempSync(join(tmpdir(), "vitossplash-"));
  const handle = startProxy({ docker, runId: "splash", image: "i", command: ["node", "m.mjs"], caDir: dir, logDir: dir, grants, splash: "host.docker.internal:8005" });
  assert.equal(handle.splashRoute.forward, "vitoproxy:8447");
  const run = calls.find((c) => c.args[0] === "run").args;
  assert.ok(run.includes("VITO_SPLASH_ROUTE=host.docker.internal:8005"));
  for (const call of calls) {
    assert.ok(!call.args.join(" ").includes("fixture-only"));
    assert.ok(!call.args.some((a) => a.includes("fixture-only")));
  }
  assert.ok(!run.some((a) => a.startsWith("SPLASH_API_KEY=")));
});

test("the splash route injects only its named grant and audits the name, never the value", async () => {
  const { createSplashRoute } = await import("../../src/vitoproxy/vitoproxy-splash.mjs");
  const seen = [];
  const upstream = http.createServer((req, res) => { seen.push(req.headers); res.end("ok"); });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const logDir = mkdtempSync(join(tmpdir(), "vitossplash-log-"));
  const route = createSplashRoute({ target: { host: "127.0.0.1", port: upstream.address().port }, grant: grants[0], logDir, logFile: "requests.log" });
  await new Promise((r) => route.listen(0, "127.0.0.1", r));
  try {
    const response = await new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: route.address().port, method: "POST", path: "/v1/chat/completions", headers: { "content-length": "0", authorization: "Bearer client-placeholder" } }, (res) => {
        let body = ""; res.on("data", (c) => { body += c; }); res.on("end", () => resolve({ status: res.statusCode, body }));
      });
      req.on("error", reject); req.end();
    });
    assert.equal(response.status, 200);
    assert.equal(seen[0].authorization, "Bearer fixture-only");
    const log = JSON.parse((await import("node:fs")).readFileSync(join(logDir, "requests.log"), "utf8").trim());
    assert.equal(log.secret, "SPLASH_API_KEY");
    assert.ok(!JSON.stringify(log).includes("fixture-only"));
  } finally {
    route.close(); upstream.close();
  }
});

test("the splash route refuses a grant with another name", async () => {
  const { createSplashRoute } = await import("../../src/vitoproxy/vitoproxy-splash.mjs");
  const logDir = mkdtempSync(join(tmpdir(), "vitossplash-name-"));
  assert.throws(() => createSplashRoute({ target: { host: "127.0.0.1", port: 8005 }, grant: { ...grants[0], name: "ANTHROPIC_API_KEY" }, logDir, logFile: "requests.log" }), /exact SPLASH_API_KEY grant/);
});

test("startServer refuses an splash target without its exact host grant", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vitossplash-refused-"));
  const handoffPath = join(dir, "handoff.json");
  const localGrants = parseGrants([{ name: "SPLASH_API_KEY", value: "fixture-only", hosts: ["other.example"], header: "authorization", scheme: "Bearer" }]);
  writeFileSync(handoffPath, renderHandoff(localGrants), { mode: 0o600 });
  await assert.rejects(startServer({ handoffPath, caDir: dir, logDir: dir, port: 0, splash: "host.docker.internal:8005" }), /no SPLASH_API_KEY grant bound to host\.docker\.internal/);
});

test("startServer enables the splash listener only with a bound SPLASH_API_KEY grant", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vitossplash-server-"));
  const handoffPath = join(dir, "handoff.json");
  const localGrants = parseGrants([{ name: "SPLASH_API_KEY", value: "fixture-only", hosts: ["127.0.0.1"], header: "authorization", scheme: "Bearer" }]);
  writeFileSync(handoffPath, renderHandoff(localGrants), { mode: 0o600 });
  const upstream = http.createServer((req, res) => res.end("ok"));
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const server = await startServer({ handoffPath, caDir: dir, logDir: dir, port: 0, host: "127.0.0.1", splash: `127.0.0.1:${upstream.address().port}`, splashPort: 0 });
  try {
    assert.ok(server.splashRoute, "startServer did not enable the splash listener");
    assert.equal(server.splashRoute.address().port > 0, true);
  } finally {
    server.close(); upstream.close();
  }
});
