import { test } from "node:test";
import assert from "node:assert/strict";
import { parseStart, routeOptions } from "../../src/cezarlaunch/cezarlaunch-startcli.mjs";
import { createArgs } from "../../src/cezarlaunch/cezarlaunch-args.mjs";

const base = { name: "c", tag: "t", network: "n", proxyEnv: {}, caMount: "a:/ca:ro", dataMounts: [] };

test("parseStart and routeOptions carry the oMLX target from --omlx or VITO_OMLX", () => {
  assert.equal(parseStart(["r", "--omlx", "host.docker.internal:8005"]).omlx, "host.docker.internal:8005");
  assert.equal(parseStart(["r"], { VITO_OMLX: "h:1" }).omlx, "h:1");
  assert.equal(parseStart(["r"]).omlx, undefined);
  assert.equal(routeOptions({}), null);
  assert.deepEqual(routeOptions({ omlx: "host.docker.internal:8005" }), { omlx: "host.docker.internal:8005" });
  assert.deepEqual(routeOptions({ embed: "h:8080", systemOne: "h:8009", omlx: "h:8005" }), { embed: "h:8080", systemOne: "h:8009", omlx: "h:8005" });
});

test("createArgs sets CEZ_OMLX_FORWARD only when the proxy has an oMLX route", () => {
  assert.ok(!createArgs(base).some((a) => a.startsWith("CEZ_OMLX_FORWARD")));
  assert.ok(createArgs({ ...base, omlxForward: "vitoproxy:8447" }).includes("CEZ_OMLX_FORWARD=vitoproxy:8447"));
});
