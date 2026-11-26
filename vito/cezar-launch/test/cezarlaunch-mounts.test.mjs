import { test } from "node:test";
import assert from "node:assert/strict";
import { dataMounts } from "../src/cezarlaunch/cezarlaunch-mounts.mjs";
import { createArgs } from "../src/cezarlaunch/cezarlaunch-args.mjs";
import { DATA_TARGET } from "../src/cezarlaunch/cezarlaunch-shared.mjs";

const FORBIDDEN = [".colima", "Library/Keychains", ".sandcastle-secrets", "/ca-key", "/proxy-log"];

test("the data volume is the only -v source Cezar owns, and names nothing wider", () => {
  assert.deepEqual(dataMounts({ home: "/Users/m" }), [`/Users/m/.cezar/cockpit:${DATA_TARGET}:rw`]);
});

test("the rendered -v list is exactly the CA and the data volume", () => {
  const args = createArgs({
    name: "n", tag: "t", network: "net", proxyEnv: { HTTPS_PROXY: "http://vitoproxy:3128" },
    caMount: "/tmp/ca:/ca:ro", dataMounts: dataMounts({ home: "/Users/m" }), 
  });
  const vs = args.flatMap((a, i) => (args[i - 1] === "-v" ? [a] : []));
  assert.deepEqual(vs, ["/tmp/ca:/ca:ro", `/Users/m/.cezar/cockpit:${DATA_TARGET}:rw`]);
  for (const v of vs) for (const f of FORBIDDEN) assert.ok(!v.includes(f), `${v} names ${f}`);
});

test("a data volume that overlaps a forbidden root is refused", () => {
  assert.throws(() => dataMounts({ home: "/Users/m", forbidden: ["/Users/m/.cezar/cockpit/sub"] }), /overlaps/);
  assert.throws(() => dataMounts({ home: "/Users/m", forbidden: ["/Users/m"] }), /overlaps/);
});

test("pi's agent directory is named explicitly under the writable /tmp, never derived from HOME", () => {
  const args = createArgs({
    name: "n", tag: "t", network: "net", proxyEnv: {},
    caMount: "/tmp/ca:/ca:ro", dataMounts: dataMounts({ home: "/Users/m" }),
  });
  assert.ok(args.includes("PI_CODING_AGENT_DIR=/tmp/pi-agent"));
  assert.ok(!args.some((a) => a.startsWith("/home/")));
});

test("each granted *_API_KEY gets a placeholder value in the cockpit env, so pi sees a provider while the proxy holds the real key", async () => {
  const { placeholderEnv } = await import("../src/cezarlaunch/cezarlaunch-args.mjs");
  const env = placeholderEnv([{ name: "ANTHROPIC_API_KEY" }, { name: "GH_TOKEN" }]);
  assert.deepEqual(env, { ANTHROPIC_API_KEY: "placeholder" });
  assert.deepEqual(placeholderEnv(), {});
});
