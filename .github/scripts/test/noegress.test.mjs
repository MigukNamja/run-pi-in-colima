/**
 * Seam: .github/scripts/test/noegress.test.mjs — the owner entry for the test phase's kernel-level egress
 * closure: the in-process suite guard's verdicts over the dial fixtures — a
 * public dial is refused naming the host and the RPI_TEST_EGRESS=1 remedy, loopback
 * passes, a non-loopback name is refused before resolution, and the opt-in disarms. The
 * topic siblings continue the family: -fixtures (the shared dial fixtures and probe
 * stubs), -plan (the deny plan's ladder), -compose (the wrap's mount/name composition),
 * -env + -allowlist (the container environment), -wrap (the rung line and the CLI),
 * -canary and -reaper (the rung's liveness).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { PUBLIC_DIAL_FIXTURE, LOOPBACK_FIXTURE, runFixture } from "./noegress-fixtures.mjs";

test("the egress guard names the host and the remedy when a dial leaves loopback", () => {
  const r = runFixture("public.cjs", PUBLIC_DIAL_FIXTURE);
  assert.equal(r.status, 0, `fixture exited ${r.status}: ${r.stderr}`);
  for (const label of ["net-connect-ip", "net-connect-object", "tls-connect", "http-get-url", "http-get-host-port", "https-get-url", "dns-lookup", "dns-resolve4", "dns-promises-resolve", "fetch-url", "fetch-request-object", "dgram-send"]) {
    const line = r.stdout.split("\n").find((l) => l.startsWith(`${label} `));
    assert.ok(line, `${label} produced no result line`);
    assert.match(line, /ERR_TEST_EGRESS_DENIED/, `${label} must be refused by code: ${line}`);
  }
  assert.match(r.stdout, /net-connect-ip ERR_TEST_EGRESS_DENIED :: .*192\.0\.2\.1/, "the refusal must name the host");
  assert.match(r.stdout, /RPI_TEST_EGRESS=1/, "the refusal must name the opt-in remedy");
  assert.match(r.stdout, /127\.0\.0\.1/, "the refusal must name the loopback remedy");
  assert.ok(r.elapsedMs < 15000, `refusals must be immediate, took ${r.elapsedMs}ms`);
});


test("loopback dials, unix sockets and localhost resolution pass the guard", () => {
  const r = runFixture("loopback.cjs", LOOPBACK_FIXTURE);
  assert.equal(r.status, 0, `fixture exited ${r.status}: ${r.stderr}`);
  for (const label of ["tcp-127", "tcp-ipv6", "http-loopback", "fetch-loopback", "dns-lookup-localhost", "unix-socket"]) {
    const line = r.stdout.split("\n").find((l) => l.startsWith(`${label} `));
    assert.ok(line, `${label} produced no result line`);
    assert.match(line, / ok$/, `${label} must pass: ${line}`);
  }
  assert.doesNotMatch(r.stdout, /ERR_TEST_EGRESS_DENIED/);
});


test("a name that is not loopback is refused before resolution, whatever it resolves to", () => {
  const r = runFixture("stubdns.cjs", `
"use strict";
const net = require("node:net");
const dns = require("node:dns");
const lines = [];
const attempt = (label, fn) => {
  try { fn(); lines.push(label + " ALLOWED"); }
  catch (err) { lines.push(label + " " + (err.code ?? "NO-CODE") + " :: " + err.message); }
};
attempt("connect-by-name", () => net.connect({ host: "example.invalid", port: 80 }));
attempt("lookup-by-name", () => dns.lookup("example.invalid"));
process.stdout.write(lines.join("\\n") + "\\n");
`);
  assert.equal(r.status, 0, `fixture exited ${r.status}: ${r.stderr}`);
  for (const label of ["connect-by-name", "lookup-by-name"]) {
    const line = r.stdout.split("\n").find((l) => l.startsWith(`${label} `));
    assert.ok(line, `${label} produced no result line`);
    assert.match(line, /ERR_TEST_EGRESS_DENIED/, `${label} must be refused: ${line}`);
    assert.match(line, /example\.invalid/, `${label} must name the host: ${line}`);
  }
});


test("RPI_TEST_EGRESS=1 disarms the guard so a marked integration dial runs", () => {
  const r = runFixture(
    "optin.cjs",
    `
"use strict";
const net = require("node:net");
let outcome;
try {
  const s = net.connect(80, "192.0.2.1");
  outcome = new Promise((resolve) => {
    s.once("connect", () => resolve("CONNECTED"));
    s.once("error", (e) => resolve(e.code ?? "ERR"));
    s.setTimeout(2500, () => resolve("STILL-WAITING"));
  });
} catch (err) {
  outcome = Promise.resolve("SYNC " + (err.code ?? err.message));
}
outcome.then((code) => { process.stdout.write("OUTCOME " + code + "\\n"); process.exit(0); });
`,
    { RPI_TEST_EGRESS: "1" },
  );
  assert.equal(r.status, 0, `fixture exited ${r.status}: ${r.stderr}`);
  const line = r.stdout.split("\n").find((l) => l.startsWith("OUTCOME "));
  assert.ok(line, "the opt-in fixture produced no outcome");
  assert.doesNotMatch(line, /ERR_TEST_EGRESS_DENIED/, `the opt-in must not be refused by the guard: ${line}`);
});

