import { test } from "node:test";
import assert from "node:assert/strict";
import { parseStart, routeOptions } from "../../src/cezarlaunch/cezarlaunch-startcli.mjs";
import { createArgs } from "../../src/cezarlaunch/cezarlaunch-args.mjs";

const base = { name: "c", tag: "t", network: "n", proxyEnv: {}, caMount: "a:/ca:ro", dataMounts: [] };

test("parseStart and routeOptions carry the SearXNG target from --searxng or VITO_SEARXNG", () => {
  assert.equal(parseStart(["r", "--searxng", "host.docker.internal:8888"]).search, "host.docker.internal:8888");
  assert.equal(parseStart(["r"], { VITO_SEARXNG: "h:1" }).search, "h:1");
  assert.equal(parseStart(["r"]).search, undefined);
  assert.equal(routeOptions({}), null);
  assert.deepEqual(routeOptions({ search: "host.docker.internal:8888" }), { search: "host.docker.internal:8888" });
  assert.deepEqual(routeOptions({ embed: "h:8080", systemOne: "h:8009", splash: "h:8005", search: "h:8888" }), { embed: "h:8080", systemOne: "h:8009", splash: "h:8005", search: "h:8888" });
});

test("createArgs sets CEZ_SEARXNG_FORWARD only when the proxy has a search route", () => {
  assert.ok(!createArgs(base).some((a) => a.startsWith("CEZ_SEARXNG_FORWARD")));
  assert.ok(createArgs({ ...base, searchForward: "vitoproxy:8448" }).includes("CEZ_SEARXNG_FORWARD=vitoproxy:8448"));
});