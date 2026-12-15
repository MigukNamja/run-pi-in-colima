import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { makeCezarFixture } from "./cezar-fixture.mjs";

const DNS = "studio-m5.tailf7f547.ts.net";
const URL_RE = new RegExp(`https://${DNS.replace(/\./g, "\\.")}:8443`);
const repair = (f) => `tailscale serve --bg --https=8443 ${f.env.CEZAR_PORT}`;
const escaped = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const TAILSCALE = `#!/usr/bin/env bash
echo "$*" >> "$STUB/tailscale.args"
case "$*" in
  "status --json") cat "$STUB/ts-status.json" ;;
  "serve status --json")
    [ -e "$STUB/ts-serve-fail" ] && exit 1
    cat "$STUB/ts-serve.json" 2>/dev/null
    echo "Warning: client version 1.106.4 != tailscaled server version 1.106.3" >&2
    ;;
esac
`;

const serveConfig = (target) => JSON.stringify({ TCP: { 8443: { HTTPS: true } }, Web: { [`${DNS}:8443`]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${target}` } } } } }, null, 2);
const SERVE_OTHER = JSON.stringify({ TCP: { 443: { HTTPS: true } }, Web: { [`${DNS}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:8001" } } } } }, null, 2);

function withTailscale(f, { signedOut = false, serve = serveConfig(f.env.CEZAR_PORT), serveFail = false } = {}) {
  writeFileSync(join(f.dir, "bin", "tailscale"), TAILSCALE);
  chmodSync(join(f.dir, "bin", "tailscale"), 0o755);
  writeFileSync(join(f.dir, "ts-status.json"), JSON.stringify(signedOut ? { BackendState: "Stopped" } : { BackendState: "Running", Self: { DNSName: `${DNS}.` } }));
  writeFileSync(join(f.dir, "ts-serve.json"), serve);
  if (serveFail) writeFileSync(join(f.dir, "ts-serve-fail"), "");
}

const launched = (f) => readFileSync(join(f.dir, "launch.args"), "utf8").trim().split("\n")[0];
const tsCalls = (f) => (existsSync(join(f.dir, "tailscale.args")) ? readFileSync(join(f.dir, "tailscale.args"), "utf8").trim().split("\n") : []);

test("CEZAR_TAILNET=1 passes --tailnet and prints the URL built from Self.DNSName", () => {
  const f = makeCezarFixture();
  withTailscale(f);
  const r = f.run("start", { CEZAR_TAILNET: "1" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(launched(f), /--tailnet/);
  assert.match(r.stdout, new RegExp(`tailnet on: open ${URL_RE.source} from any tailnet device`));
  assert.ok(!readFileSync(join(f.dir, "launch.args"), "utf8").includes("CEZ_REMOTE_AGENT_ACCOUNTS"));
  f.cleanup();
});

test("a start without the switch never invokes tailscale and renders no --tailnet", () => {
  const f = makeCezarFixture();
  withTailscale(f);
  assert.equal(f.run("start").status, 0);
  assert.doesNotMatch(launched(f), /--tailnet/);
  assert.deepEqual(tsCalls(f), []);
  f.cleanup();
});

test("a local start with no tailscale binary on the host still starts", () => {
  const f = makeCezarFixture();
  assert.equal(f.run("start").status, 0, f.run("start").stderr);
  assert.doesNotMatch(launched(f), /--tailnet/);
  f.cleanup();
});

test("CEZAR_TAILNET=1 without a tailscale binary refuses before any container starts", () => {
  const f = makeCezarFixture();
  mkdirSync(join(f.dir, "minbin"), { recursive: true });
  const r = f.run("start", { CEZAR_TAILNET: "1", PATH: `${join(f.dir, "bin")}:${join(f.dir, "minbin")}:${dirname(process.execPath)}:/usr/bin:/bin` });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /cannot check Tailscale Serve, no tailscale binary on PATH/);
  assert.ok(!existsSync(join(f.dir, "launch.args")));
  assert.ok(!existsSync(join(f.dir, "state", "cezar.pid")));
  f.cleanup();
});

test("a signed-out Tailscale refuses with the cause", () => {
  const f = makeCezarFixture();
  withTailscale(f, { signedOut: true });
  const r = f.run("start", { CEZAR_TAILNET: "1" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Tailscale is not signed in or not running/);
  assert.ok(!existsSync(join(f.dir, "launch.args")));
  f.cleanup();
});

test("a missing 8443 rule refuses naming the exact repair, and the check writes nothing", () => {
  const f = makeCezarFixture();
  withTailscale(f, { serve: SERVE_OTHER });
  const r = f.run("start", { CEZAR_TAILNET: "1" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, new RegExp(`no Tailscale Serve rule on 8443 to ${f.env.CEZAR_PORT}; fix: ${escaped(repair(f))}`));
  assert.ok(!existsSync(join(f.dir, "launch.args")));
  assert.deepEqual(tsCalls(f), ["status --json", "serve status --json"]);
  f.cleanup();
});

test("a Serve rule on 8443 that targets another port refuses", () => {
  const f = makeCezarFixture();
  withTailscale(f, { serve: serveConfig("9999") });
  const r = f.run("start", { CEZAR_TAILNET: "1" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, new RegExp(`no Tailscale Serve rule on 8443 to ${f.env.CEZAR_PORT}`));
  assert.ok(!existsSync(join(f.dir, "launch.args")));
  f.cleanup();
});

test("a failed serve status refuses naming the repair, never a pass", () => {
  const f = makeCezarFixture();
  withTailscale(f, { serveFail: true });
  const r = f.run("start", { CEZAR_TAILNET: "1" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, new RegExp(`cannot read tailscale serve status; fix: ${escaped(repair(f))}`));
  assert.ok(!existsSync(join(f.dir, "launch.args")));
  f.cleanup();
});

test("status names the tailnet URL while the cockpit runs hosted, and says off otherwise", () => {
  const f = makeCezarFixture();
  withTailscale(f);
  assert.equal(f.run("start", { CEZAR_TAILNET: "1" }).status, 0);
  const plain = f.run("status");
  assert.equal(plain.status, 0, plain.stdout + plain.stderr);
  assert.match(plain.stdout, /tailnet off \(loopback only: http:\/\/127\.0\.0\.1:\d+\)/);
  writeFileSync(join(f.dir, "tailnet-on"), "");
  let up = f.run("status");
  for (let i = 0; up.status === 0 && !URL_RE.test(up.stdout) && i < 5; i++) {
    execFileSync("sleep", ["0.1"]);
    up = f.run("status");
  }
  assert.equal(up.status, 0, up.stdout + up.stderr);
  assert.match(up.stdout, URL_RE);
  unlinkSync(join(f.dir, "tailnet-on"));
  f.cleanup();
});

test("help names the switch, the URL and the Serve repair", () => {
  const f = makeCezarFixture();
  const r = f.run("--help");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /CEZAR_TAILNET/);
  assert.match(r.stdout, /https:\/\/<this Mac>\.ts\.net:8443/);
  assert.match(r.stdout, /tailscale serve --bg --https=8443 4321/);
  assert.match(r.stdout, /loopback-only \(http:\/\/127\.0\.0\.1:4321\)/);
  f.cleanup();
});

test("dry-run start reports the tailnet posture both ways", () => {
  const f = makeCezarFixture();
  withTailscale(f);
  const off = f.run("start --dry-run");
  assert.equal(off.status, 0, off.stdout + off.stderr);
  assert.match(off.stdout, /tailnet off \(loopback only\)/);
  const on = f.run("start --dry-run", { CEZAR_TAILNET: "1" });
  assert.equal(on.status, 0, on.stdout + on.stderr);
  assert.match(on.stdout, new RegExp(`tailnet on: hosted mode .* ${escaped(repair(f))}`));
  f.cleanup();
});
