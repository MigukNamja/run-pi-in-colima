import { test } from "node:test";
import assert from "node:assert/strict";
import { smokeFixture } from "./proxylifecycle-clismoke-cases.mjs";

export async function assertAllListenersPass(fx) {
  const r = await fx.runSmoke({ ok: true, degraded: false, cert: fx.cert, probes: [fx.probe("greenpt", 8081), fx.probe("kapitsa", 8082)] });
  assert.equal(r.rc, 0, "every listener answered 2xx — the operator proceeds");
  assert.deepEqual(r.seen[0][0], { storeDir: "/fake/store", keep: false }, "the CLI passes its flags to the smoke run");
  assert.equal(
    r.out,
    [fx.certLine, `probe ${fx.url(8081)} (greenpt) → PASS (HTTP 200)`, `probe ${fx.url(8082)} (kapitsa) → PASS (HTTP 200)`].join("\n") + "\n",
    "the success shape is the cert line plus one PASS line per listener — no banner, no sidecar dump",
  );
  return r;
}

export async function assertKeepFlagReachesRun(fx) {
  const r = await fx.runSmoke({ ok: true, degraded: false, cert: fx.cert, probes: [fx.probe("greenpt", 8081)] }, ["--keep"]);
  assert.deepEqual(r.seen[0][0], { storeDir: "/fake/store", keep: true }, "--keep reaches the smoke run");
  return r;
}

async function assertFiveXXReadsDegraded(fx) {
  const r = await fx.runSmoke({
    ok: false,
    degraded: true,
    cert: fx.cert,
    sidecarState: "exited (0)",
    sidecarLogs: "haproxy: upstream splash unreachable",
    probes: [fx.probe("greenpt", 8081), fx.probe("kapitsa", 8082, { code: 503, ok: false, output: "HTTP/1.1 503 Service Unavailable\n\n<html>no server</html>" })],
  });
  assert.equal(r.rc, 1, "a 5xx refuses to proceed");
  assert.equal(
    r.out,
    [
      fx.certLine,
      `probe ${fx.url(8081)} (greenpt) → PASS (HTTP 200)`,
      `probe ${fx.url(8082)} (kapitsa) → DEGRADED (HTTP 503)`,
      `${fx.url(8082)} output:`,
      "HTTP/1.1 503 Service Unavailable",
      "",
      "<html>no server</html>",
      fx.banner5xx,
      "sidecar state: exited (0)",
      "sidecar logs:",
      "haproxy: upstream splash unreachable",
    ].join("\n") + "\n",
    "a 5xx reads DEGRADED and names the broken upstream path, not a dead listener",
  );
  return r;
}

async function assertUnreachableListenerReadsFail(fx) {
  const r = await fx.runSmoke({
    ok: false,
    degraded: false,
    cert: fx.cert,
    sidecarState: "exited (1)",
    sidecarLogs: "haproxy: no upstream answered",
    probes: [fx.probe("greenpt", 8081), fx.probe("splash", 8083, { code: undefined, ok: false, output: "wget: can't connect to remote host (172.18.0.2): Connection refused" })],
  });
  assert.equal(r.rc, 1, "an unreachable listener refuses to proceed");
  assert.equal(
    r.out,
    [
      fx.certLine,
      `probe ${fx.url(8081)} (greenpt) → PASS (HTTP 200)`,
      `probe ${fx.url(8083)} (splash) → FAIL (no HTTP status — unreachable or unparseable)`,
      `${fx.url(8083)} output:`,
      "wget: can't connect to remote host (172.18.0.2): Connection refused",
      fx.banner2xx,
      "sidecar state: exited (1)",
      "sidecar logs:",
      "haproxy: no upstream answered",
    ].join("\n") + "\n",
    "no HTTP status reads FAIL and takes the did-not-answer-2xx banner",
  );
  return r;
}

async function assertFailingProbesDumpTheirOutput(fx) {
  const r = await fx.runSmoke({
    ok: false,
    degraded: false,
    cert: fx.cert,
    probes: [
      fx.probe("tensorx", 8084, { code: 401, ok: false, output: "  wget: server returned error: HTTP/1.1 401 Unauthorized\n\n" }),
      fx.probe("splash", 8083, { code: undefined, ok: false, output: "   \n" }),
    ],
  });
  assert.equal(r.rc, 1);
  assert.equal(
    r.out,
    [
      fx.certLine,
      `probe ${fx.url(8084)} (tensorx) → FAIL (HTTP 401)`,
      `probe ${fx.url(8083)} (splash) → FAIL (no HTTP status — unreachable or unparseable)`,
      `${fx.url(8084)} output:`,
      "wget: server returned error: HTTP/1.1 401 Unauthorized",
      `${fx.url(8083)} output:`,
      "(no probe output)",
      fx.banner2xx,
      "sidecar state: unknown",
      "sidecar logs:",
      "(empty)",
    ].join("\n") + "\n",
    "each failing probe's captured output is printed under its url — blank output reads (no probe output), absent sidecar evidence reads unknown/(empty)",
  );
  return r;
}

test("CLI smoke: every listener answered 2xx — exit 0, one PASS line per listener, no banner", async () => {
  await assertAllListenersPass(smokeFixture());
});
test("CLI smoke: --keep reaches the smoke run", async () => {
  await assertKeepFlagReachesRun(smokeFixture());
});
test("CLI smoke: a 5xx reads DEGRADED and refuses to proceed", async () => {
  await assertFiveXXReadsDegraded(smokeFixture());
});
test("CLI smoke: a listener that never answered 2xx reads FAIL and takes the banner", async () => {
  await assertUnreachableListenerReadsFail(smokeFixture());
});
test("CLI smoke: each failing probe's captured output is printed under its url", async () => {
  await assertFailingProbesDumpTheirOutput(smokeFixture());
});
test("CLI smoke: a failing probe carrying non-text output is refused by the output it carried", async () => {
  const fx = smokeFixture();
  await assert.rejects(
    () => fx.runSmoke({ ok: false, degraded: false, cert: fx.cert, probes: [fx.probe("splash", 8083, { ok: false, output: 404 })] }),
    /carries captured output as text \(got number\)/,
    "the dump refuses a probe whose captured output is not text, naming what it carried",
  );
});
