import { test } from "node:test";
import assert from "node:assert/strict";
import { createArgs } from "../../src/cezarlaunch/cezarlaunch-args.mjs";
import { parseStart } from "../../src/cezarlaunch/cezarlaunch-startcli.mjs";

const base = { name: "c", tag: "t", network: "n", proxyEnv: {}, caMount: "a:/ca:ro", dataMounts: [] };

test("createArgs sets CEZ_EMBED_FORWARD only when the proxy has an embeddings route", () => {
  assert.ok(!createArgs(base).some((a) => a.startsWith("CEZ_EMBED_FORWARD")));
  assert.ok(createArgs({ ...base, embedForward: "vitoproxy:8445" }).includes("CEZ_EMBED_FORWARD=vitoproxy:8445"));
});

test("parseStart takes the embeddings target from --embed or VITO_EMBED", () => {
  assert.equal(parseStart(["r", "--embed", "host.docker.internal:8080"]).embed, "host.docker.internal:8080");
  assert.equal(parseStart(["r"], { VITO_EMBED: "h:1" }).embed, "h:1");
  assert.equal(parseStart(["r"]).embed, undefined);
});
