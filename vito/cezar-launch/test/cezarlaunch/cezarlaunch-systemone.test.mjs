import { test } from "node:test";
import assert from "node:assert/strict";
import { createArgs } from "../../src/cezarlaunch/cezarlaunch-args.mjs";
import { parseStart, routeOptions } from "../../src/cezarlaunch/cezarlaunch-startcli.mjs";

const base = { name: "c", tag: "t", network: "n", proxyEnv: {}, caMount: "a:/ca:ro", dataMounts: [] };

test("createArgs sets CEZ_SYSTEMONE_FORWARD only when the proxy has a system one route", () => {
  assert.ok(!createArgs(base).some((a) => a.startsWith("CEZ_SYSTEMONE_FORWARD")));
  assert.ok(createArgs({ ...base, systemOneForward: "vitoproxy:8446" }).includes("CEZ_SYSTEMONE_FORWARD=vitoproxy:8446"));
});

test("parseStart takes the decision-model target from --systemone or VITO_SYSTEMONE", () => {
  assert.equal(parseStart(["r", "--systemone", "host.docker.internal:8009"]).systemOne, "host.docker.internal:8009");
  assert.equal(parseStart(["r"], { VITO_SYSTEMONE: "h:1" }).systemOne, "h:1");
  assert.equal(parseStart(["r"]).systemOne, undefined);
});

test("the two routes reach the proxy options side by side, and neither turns the other off", () => {
  assert.equal(routeOptions({}), null);
  assert.deepEqual(routeOptions({ embed: "h:8080" }), { embed: "h:8080" });
  assert.deepEqual(routeOptions({ systemOne: "h:8009" }), { systemOne: "h:8009" });
  assert.deepEqual(routeOptions({ embed: "h:8080", systemOne: "h:8009" }), { embed: "h:8080", systemOne: "h:8009" });
  assert.deepEqual(routeOptions({ embed: "", systemOne: "h:8009" }), { systemOne: "h:8009" });
});