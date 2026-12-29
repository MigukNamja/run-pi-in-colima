import { test } from "node:test";
import assert from "node:assert/strict";
import { parseStart, routeOptions } from "../../src/cezarlaunch/cezarlaunch-startcli.mjs";
import { createArgs } from "../../src/cezarlaunch/cezarlaunch-args.mjs";

const base = { name: "c", tag: "t", network: "n", proxyEnv: {}, caMount: "a:/ca:ro", dataMounts: [] };

test("parseStart and routeOptions carry the splash target from --splash or VITO_SPLASH", () => {
  assert.equal(parseStart(["r", "--splash", "host.docker.internal:8005"]).splash, "host.docker.internal:8005");
  assert.equal(parseStart(["r"], { VITO_SPLASH: "h:1" }).splash, "h:1");
  assert.equal(parseStart(["r"]).splash, undefined);
  assert.equal(routeOptions({}), null);
  assert.deepEqual(routeOptions({ splash: "host.docker.internal:8005" }), { splash: "host.docker.internal:8005" });
  assert.deepEqual(routeOptions({ embed: "h:8080", systemOne: "h:8009", splash: "h:8005" }), { embed: "h:8080", systemOne: "h:8009", splash: "h:8005" });
});

test("createArgs sets CEZ_SPLASH_FORWARD only when the proxy has an splash route", () => {
  assert.ok(!createArgs(base).some((a) => a.startsWith("CEZ_SPLASH_FORWARD")));
  assert.ok(createArgs({ ...base, splashForward: "vitoproxy:8447" }).includes("CEZ_SPLASH_FORWARD=vitoproxy:8447"));
});
