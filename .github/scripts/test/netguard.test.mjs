/**
 * Seam: .github/scripts/test/netguard.test.mjs — the owner entry for the test
 * phase's only network closure: the in-process suite guard's verdicts over the
 * dial fixtures — a public dial is refused naming the host and the loopback
 * remedy, loopback passes, and a non-loopback name is refused before
 * resolution. The kernel-level layer that once wrapped the phase's subprocesses
 * was removed on purpose (#1472); guards/noegressdeny.test.mjs pins it dead.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { PUBLIC_DIAL_FIXTURE, LOOPBACK_FIXTURE, HOST_FORM_FIXTURE, runFixture } from "./netguard-fixtures.mjs";

test("the egress guard names the host and the remedy when a dial leaves loopback", () => {
  const r = runFixture("public.cjs", PUBLIC_DIAL_FIXTURE);
  assert.equal(r.status, 0, `fixture exited ${r.status}: ${r.stderr}`);
  for (const label of ["net-connect-ip", "net-connect-object", "tls-connect", "http-get-url", "http-get-host-port", "https-get-url", "dns-lookup", "dns-resolve4", "dns-promises-resolve", "fetch-url", "fetch-request-object", "dgram-send"]) {
    const line = r.stdout.split("\n").find((l) => l.startsWith(`${label} `));
    assert.ok(line, `${label} produced no result line`);
    assert.match(line, /ERR_TEST_EGRESS_DENIED/, `${label} must be refused by code: ${line}`);
  }
  assert.match(r.stdout, /net-connect-ip ERR_TEST_EGRESS_DENIED :: .*192\.0\.2\.1/, "the refusal must name the host");
  assert.match(r.stdout, /127\.0\.0\.1/, "the refusal must name the loopback remedy");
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

test("bracketed IPv6 and trailing dots are judged on the host they name, not their spelling", () => {
  const r = runFixture("hostforms.cjs", HOST_FORM_FIXTURE);
  assert.equal(r.status, 0, `fixture exited ${r.status}: ${r.stderr}`);
  const verdict = (label) => {
    const line = r.stdout.split("\n").find((l) => l.startsWith(`${label} `));
    assert.ok(line, `${label} produced no result line`);
    return line;
  };
  for (const label of ["ipv6-public-raw", "ipv6-public-bracketed", "name-public-trailing-dots", "fetch-public-bracketed-ipv6"]) {
    assert.match(verdict(label), /ERR_TEST_EGRESS_DENIED/, `${label} must be refused: ${verdict(label)}`);
  }
  for (const label of ["ipv6-loopback-raw", "name-loopback-trailing-dots", "name-loopback-upper", "fetch-loopback-bracketed-ipv6"]) {
    assert.match(verdict(label), / ALLOWED$/, `${label} must reach the socket rather than be refused: ${verdict(label)}`);
  }
});
