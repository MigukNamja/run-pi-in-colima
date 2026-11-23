import { test } from "node:test";
import assert from "node:assert/strict";
import { connect, createServer } from "node:net";
import { stewardBindHost, stewardConfig } from "../src/server-config.mjs";
import { makeSteward } from "./server-fixture.mjs";

test("#1029 the steward stays loopback-only unless one explicit address is named", () => {
  assert.equal(stewardBindHost(undefined), null);
  assert.equal(stewardBindHost(""), null);
  assert.equal(stewardBindHost("192.168.5.2"), "192.168.5.2");
  assert.equal(stewardConfig().host, "127.0.0.1");
});

test("#1029 a wildcard or a hostname is refused as the sidecar bind", () => {
  for (const bad of ["0.0.0.0", "::", "0:0:0:0:0:0:0:0", "localhost", "host.docker.internal", "1.2.3"]) assert.throws(() => stewardBindHost(bad), /VITO_STEWARD_BIND/, bad);
});

function rawGet(port, host, hostHeader) {
  return new Promise((done, fail) => {
    let text = "";
    const socket = connect({ port, host }, () => socket.write(`GET /api/vito/health HTTP/1.1\r\nHost: ${hostHeader}\r\nConnection: close\r\n\r\n`));
    socket.on("data", (c) => (text += c));
    socket.on("end", () => done(Number(text.split(" ")[1])));
    socket.on("error", fail);
  });
}

const canBind = await new Promise((done) => {
  const probe = createServer().once("error", () => done(false));
  probe.listen(0, "::1", () => probe.close(() => done(true)));
});

test("#1029 a second address serves the same steward, and only the loopback Host passes", { skip: !canBind && "::1 is not available here" }, async () => {
  const steward = makeSteward({ sidecarHost: "::1" });
  const { port } = await steward.listen();
  try {
    assert.equal(await rawGet(port, "::1", "127.0.0.1:4400"), 200);
    assert.equal(await rawGet(port, "::1", "172.17.0.2:4400"), 403, "a direct dial on the bound address with its own Host is refused");
  } finally {
    await steward.close();
  }
});
