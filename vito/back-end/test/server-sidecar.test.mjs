import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { stewardBindHost, stewardConfig } from "../src/server-config.mjs";
import { makeSteward, request } from "./server-fixture.mjs";

test("#1029 the steward stays loopback-only unless one explicit address is named", () => {
  assert.equal(stewardBindHost(undefined), null);
  assert.equal(stewardBindHost(""), null);
  assert.equal(stewardBindHost("192.168.5.2"), "192.168.5.2");
  assert.equal(stewardConfig().host, "127.0.0.1");
});

test("#1029 a wildcard or a hostname is refused as the sidecar bind", () => {
  for (const bad of ["0.0.0.0", "::", "0:0:0:0:0:0:0:0", "localhost", "host.docker.internal", "1.2.3"]) assert.throws(() => stewardBindHost(bad), /VITO_STEWARD_BIND/, bad);
});

const canBind = await new Promise((done) => {
  const probe = createServer().once("error", () => done(false));
  probe.listen(0, "127.0.0.2", () => probe.close(() => done(true)));
});

test("#1029 a second address serves the same steward, and only the loopback Host passes", { skip: !canBind && "127.0.0.2 is not a local address here" }, async () => {
  const steward = makeSteward({ sidecarHost: "127.0.0.2" });
  const { port } = await steward.listen();
  try {
    const viaSidecar = await request(port, "GET", "/api/vito/health", { headers: { host: "127.0.0.1:4400" }, host: "127.0.0.2" });
    assert.equal(viaSidecar.status, 200);
    const foreign = await request(port, "GET", "/api/vito/health", { headers: { host: "172.17.0.2:4400" }, host: "127.0.0.2" });
    assert.equal(foreign.status, 403, "a direct dial on the bound address with its own Host is refused");
  } finally {
    await steward.close();
  }
});
