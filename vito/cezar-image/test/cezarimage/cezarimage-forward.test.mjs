import { test } from "node:test";
import assert from "node:assert/strict";
import * as net from "node:net";
import { forwardAddress, startForwarder } from "../../src/cezarimage/cezarimage-forward.mjs";

const loopback = (host) => /^(127\.\d+\.\d+\.\d+|localhost|\[::1\])(:\d+)?$/.test(host ?? "");
const RUN_NETWORK = process.platform !== "linux" && "needs a linux run network — a foreign source address must bind inside 127.0.0.0/8, and only 127.0.0.1 is bindable here";

function cockpitStub() {
  return net.createServer((sock) => {
    let buf = "";
    sock.on("data", (d) => {
      buf += d;
      if (!buf.includes("\r\n\r\n")) return;
      const host = /^host: (.*)$/im.exec(buf)?.[1];
      const status = loopback(host) ? "204 No Content" : "403 Forbidden";
      sock.end(`HTTP/1.1 ${status}\r\nx-seen-host: ${host}\r\nconnection: close\r\n\r\n`);
    });
  });
}

const listening = (server) => new Promise((r) => server.listen(0, "127.0.0.1", () => r(server.address().port)));
const LOOPBACK = "127.0.0.1";

async function ask(rig, host) {
  assert(Number.isInteger(rig.port) && rig.port > 0, `ask dials port ${JSON.stringify(rig.port)}, and every caller hands it the forwarder's own bound address`);
  const sock = net.connect(rig.port, LOOPBACK);
  let out = "";
  let err = null;
  sock.on("data", (d) => { out += d; });
  sock.on("error", (e) => { err = e; });
  sock.write(`POST /api/x HTTP/1.1\r\nHost: ${host}\r\nContent-Length: 0\r\n\r\n`);
  await new Promise((r) => sock.on("close", r));
  assert(sock.destroyed, `ask left port ${rig.port} open after its close, and a helper handing back a live socket would let the next test read this one's reply`);
  return { out, err };
}

async function rig() {
  const backend = cockpitStub();
  const backPort = await listening(backend);
  const fwd = await startForwarder({ listen: "127.0.0.1", port: 0, target: { host: "127.0.0.1", port: backPort } });
  return { port: fwd.address().port, stop: () => { fwd.close(); backend.close(); } };
}

test("the forwarder keeps Host byte for byte: a rebinding Host is refused 403 by the cockpit, a loopback Host without Origin is accepted", async () => {
  const r = await rig();
  try {
    const evil = await ask(r, "evil.com");
    assert.equal(evil.err, null, `the rebinding Host reached the cockpit over ${evil.err}, and a reset on that read is not the 403 this test asserts`);
    assert.match(evil.out, /^HTTP\/1.1 403/);
    assert.match(evil.out, /x-seen-host: evil\.com\r\n/);
    const local = await ask(r, "127.0.0.1:4321");
    assert.equal(local.err, null, `the loopback Host reached the cockpit over ${local.err}, and a reset on that read is not the 204 this test asserts`);
    assert.match(local.out, /^HTTP\/1.1 204/);
    assert.match(local.out, /x-seen-host: 127\.0\.0\.1:4321\r\n/);
  } finally {
    r.stop();
  }
});

test("the in-container forwarder listens on the eth0 IPv4, never a wildcard, and absent eth0 refuses", () => {
  const interfaces = { lo: [{ family: "IPv4", address: "127.0.0.1" }], eth0: [{ family: "IPv6", address: "fe80::1" }, { family: "IPv4", address: "172.20.0.3" }] };
  assert.equal(forwardAddress({ interfaces }), "172.20.0.3");
  assert.throws(() => forwardAddress({ interfaces: { lo: interfaces.lo } }), /no IPv4 address on eth0/);
});

test("a dead cockpit closes the client instead of hanging it", async () => {
  const dead = net.createServer();
  const deadPort = await listening(dead);
  await new Promise((r) => dead.close(r));
  const fwd = await startForwarder({ listen: "127.0.0.1", port: 0, target: { host: "127.0.0.1", port: deadPort } });
  try {
    const gone = await ask({ port: fwd.address().port }, "127.0.0.1");
    assert.equal(gone.out, "", `a dead cockpit answered with ${JSON.stringify(gone.out)}, and this test asks for a client the forwarder closed with nothing relayed`);
    assert(gone.err === null || gone.err.code === "ECONNRESET", `the forwarder closed the client after ${String(gone.err?.code)}, and a reset over unread request bytes is the only race this tolerates`);
  } finally {
    fwd.close();
  }
});

test("a sibling on the run network is trusted: a write from a foreign source address with a forged loopback Host, no Origin and no cookie is accepted", { skip: RUN_NETWORK }, async () => {
  const backend = cockpitStub();
  const backPort = await listening(backend);
  const fwd = await startForwarder({ listen: "127.0.0.1", port: 0, target: { host: "127.0.0.1", port: backPort } });
  try {
    const sock = net.connect({ port: fwd.address().port, host: "127.0.0.1", localAddress: "127.0.0.2" });
    let out = "";
    let err = null;
    sock.on("data", (d) => { out += d; });
    sock.on("error", (e) => { err = e; });
    sock.write("POST /api/x HTTP/1.1\r\nHost: 127.0.0.1:4321\r\nContent-Length: 0\r\n\r\n");
    await new Promise((r) => sock.on("close", r));
    assert(err === null || err.code === "ECONNRESET", `the forwarder closed the sibling client over ${String(err?.code)}, and a reset over unread request bytes is the only race this tolerates`);
    assert.match(out, /^HTTP\/1.1 204/);
    assert.match(out, /x-seen-host: 127\.0\.0\.1:4321\r\n/);
  } finally {
    fwd.close();
    backend.close();
  }
});

test("the embeddings forward is opt-in, parses host:port, and listens on loopback 8080 only", async () => {
  const { embedForwardTarget, startEmbedForward } = await import("../../src/cezarimage/cezarimage-forward.mjs");
  assert.equal(embedForwardTarget({}), null);
  assert.equal(embedForwardTarget({ CEZ_EMBED_FORWARD: "" }), null);
  assert.deepEqual(embedForwardTarget({ CEZ_EMBED_FORWARD: "vitoproxy:8445" }), { host: "vitoproxy", port: 8445 });
  for (const bad of ["vitoproxy", "vitoproxy:0", "vitoproxy:99999", "http://x:1"]) assert.throws(() => embedForwardTarget({ CEZ_EMBED_FORWARD: bad }), /host:port/, bad);
  assert.equal(startEmbedForward({ env: {}, forward: () => assert.fail("must not start") }), null);
  let seen;
  startEmbedForward({ env: { CEZ_EMBED_FORWARD: "vitoproxy:8445" }, forward: (o) => { seen = o; return Promise.resolve(); } });
  assert.deepEqual(seen, { listen: "127.0.0.1", port: 8080, target: { host: "vitoproxy", port: 8445 } });
});

test("the decision-model forward is opt-in too, and listens on loopback 8009", async () => {
  const { startSystemOneForward, forwardTarget } = await import("../../src/cezarimage/cezarimage-forward.mjs");
  assert.equal(startSystemOneForward({ env: {}, forward: () => assert.fail("must not start") }), null);
  let seen;
  startSystemOneForward({ env: { CEZ_SYSTEMONE_FORWARD: "vitoproxy:8446" }, forward: (o) => { seen = o; return Promise.resolve(); } });
  assert.deepEqual(seen, { listen: "127.0.0.1", port: 8009, target: { host: "vitoproxy", port: 8446 } });
  assert.throws(() => forwardTarget({ CEZ_SYSTEMONE_FORWARD: "vitoproxy" }, "CEZ_SYSTEMONE_FORWARD"), /CEZ_SYSTEMONE_FORWARD must be host:port/);
});

test("the splash forward is opt-in too, and listens on loopback 8010", async () => {
  const { startSplashForward, forwardTarget } = await import("../../src/cezarimage/cezarimage-forward.mjs");
  assert.equal(startSplashForward({ env: {}, forward: () => assert.fail("must not start") }), null);
  let seen;
  startSplashForward({ env: { CEZ_SPLASH_FORWARD: "vitoproxy:8447" }, forward: (o) => { seen = o; return Promise.resolve(); } });
  assert.deepEqual(seen, { listen: "127.0.0.1", port: 8010, target: { host: "vitoproxy", port: 8447 } });
  assert.throws(() => forwardTarget({ CEZ_SPLASH_FORWARD: "vitoproxy" }, "CEZ_SPLASH_FORWARD"), /CEZ_SPLASH_FORWARD must be host:port/);
});

test("the SearXNG forward is opt-in too, and listens on loopback 8011", async () => {
  const { startSearxngForward, forwardTarget } = await import("../../src/cezarimage/cezarimage-forward.mjs");
  assert.equal(startSearxngForward({ env: {}, forward: () => assert.fail("must not start") }), null);
  let seen;
  startSearxngForward({ env: { CEZ_SEARXNG_FORWARD: "vitoproxy:8448" }, forward: (o) => { seen = o; return Promise.resolve(); } });
  assert.deepEqual(seen, { listen: "127.0.0.1", port: 8011, target: { host: "vitoproxy", port: 8448 } });
  assert.throws(() => forwardTarget({ CEZ_SEARXNG_FORWARD: "vitoproxy" }, "CEZ_SEARXNG_FORWARD"), /CEZ_SEARXNG_FORWARD must be host:port/);
});
