import { test } from "node:test";
import assert from "node:assert/strict";
import * as net from "node:net";
import { startForwarder } from "../src/cezarimage/cezarimage-forward.mjs";

const loopback = (host) => /^(127\.\d+\.\d+\.\d+|localhost|\[::1\])(:\d+)?$/.test(host ?? "");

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

async function ask(port, host) {
  const sock = net.connect(port, "127.0.0.1");
  let out = "";
  sock.on("data", (d) => { out += d; });
  sock.write(`POST /api/x HTTP/1.1\r\nHost: ${host}\r\nContent-Length: 0\r\n\r\n`);
  await new Promise((r) => sock.on("close", r));
  return out;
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
    const evil = await ask(r.port, "evil.com");
    assert.match(evil, /^HTTP\/1.1 403/);
    assert.match(evil, /x-seen-host: evil\.com\r\n/);
    const local = await ask(r.port, "127.0.0.1:4321");
    assert.match(local, /^HTTP\/1.1 204/);
    assert.match(local, /x-seen-host: 127\.0\.0\.1:4321\r\n/);
  } finally {
    r.stop();
  }
});

test("a dead cockpit closes the client instead of hanging it", async () => {
  const dead = net.createServer();
  const deadPort = await listening(dead);
  await new Promise((r) => dead.close(r));
  const fwd = await startForwarder({ listen: "127.0.0.1", port: 0, target: { host: "127.0.0.1", port: deadPort } });
  try {
    assert.equal(await ask(fwd.address().port, "127.0.0.1"), "");
  } finally {
    fwd.close();
  }
});
