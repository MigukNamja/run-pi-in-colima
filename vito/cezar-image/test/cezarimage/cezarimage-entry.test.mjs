import { test } from "node:test";
import assert from "node:assert/strict";
import { checkEnv, startImageCockpit } from "../../src/cezarimage/cezarimage-entry.mjs";
import { COCKPIT_ENTRY, COCKPIT_FLAGS, EXPORT_ENV, EXPORT_PATH } from "../../src/cezarimage/cezarimage-shared.mjs";

const idle = async () => ({});

const base = { [EXPORT_ENV]: EXPORT_PATH };

test("a key-shaped env var or a handoff variable is refused before anything starts", () => {
  for (const name of ["CEZAR_DATA_KEY", "GH_TOKEN", "MY_SECRET", "CEZ_HANDOFF_FILE"]) {
    assert.throws(() => checkEnv({ env: { ...base, [name]: "x" } }), /key material in env/);
  }
});

test("the export path variable is the one secret-named variable allowed, and it is required", () => {
  assert.equal(checkEnv({ env: base }), EXPORT_PATH);
  assert.throws(() => checkEnv({ env: { PATH: "/bin" } }), /CEZ_SECRETS_EXPORT is not set/);
});

test("the cockpit starts with the args and the env unchanged, and no handoff", () => {
  const launched = [];
  const env = { PATH: "/bin", ...base };
  startImageCockpit({ argv: ["--port", "4321"], env, launch: (cmd, a, o) => { launched.push([cmd, a, o]); return {}; }, forward: idle });
  assert.equal(launched[0][0], "node");
  assert.deepEqual(launched[0][1], [COCKPIT_ENTRY, "serve", "--port", "4321", ...COCKPIT_FLAGS]);
  assert.deepEqual(launched[0][2].env, env);
  assert.ok(!JSON.stringify(launched[0]).includes("handoff"));
});

test("the cockpit always serves loopback on 4321 without the browser, and the last flag wins over caller argv", () => {
  assert.deepEqual(COCKPIT_FLAGS, ["--no-open", "--port", "4321", "--bind-host", "127.0.0.1"]);
  const launched = [];
  startImageCockpit({ argv: ["--bind-host", "0.0.0.0", "--port", "9"], env: base, launch: (c, a) => { launched.push(a); return {}; }, forward: idle });
  assert.deepEqual(launched[0].slice(-COCKPIT_FLAGS.length), COCKPIT_FLAGS);
});

test("CEZ_REMOTE never reaches the cockpit unless the hosted marker is exactly 1", () => {
  const launched = [];
  startImageCockpit({ argv: [], env: { ...base, CEZ_REMOTE: "1", PATH: "/bin" }, launch: (c, a, o) => { launched.push(o.env); return {}; }, forward: idle });
  assert.ok(!("CEZ_REMOTE" in launched[0]));
  assert.equal(launched[0].PATH, "/bin");
  startImageCockpit({ argv: [], env: { ...base, CEZ_HOSTED: "0", CEZ_REMOTE: "1" }, launch: (c, a, o) => { launched.push(o.env); return {}; }, forward: idle });
  assert.ok(!("CEZ_REMOTE" in launched[1]));
});

test("the hosted marker is the one way CEZ_REMOTE and the hosted flags reach the cockpit", () => {
  const launched = [];
  startImageCockpit({ argv: [], env: { ...base, CEZ_HOSTED: "1", CEZ_REMOTE: "1", CEZ_TERMINAL: "1", PATH: "/bin" }, launch: (c, a, o) => { launched.push(o.env); return {}; }, forward: idle });
  assert.equal(launched[0].CEZ_HOSTED, "1");
  assert.equal(launched[0].CEZ_REMOTE, "1");
  assert.equal(launched[0].CEZ_TERMINAL, "1");
});

test("the cockpit keeps its own eth0 forwarder: it binds loopback and the publish container connects to eth0", async () => {
  let started = 0;
  const { child, forwarding } = startImageCockpit({ argv: [], env: base, launch: () => ({ id: "c" }), forward: () => { started++; return Promise.reject(new Error("in use")); } });
  assert.equal(started, 1);
  assert.equal(child.id, "c");
  await assert.rejects(forwarding, /in use/);
});

test("a malformed route target refuses before the cockpit is launched", () => {
  const launched = [];
  const env = { ...base, CEZ_EMBED_FORWARD: "vitoproxy" };
  assert.throws(() => startImageCockpit({ argv: [], env, launch: (c, a) => { launched.push(a); return {}; }, forward: idle }), /CEZ_EMBED_FORWARD must be host:port/);
  assert.equal(launched.length, 0);
});

test("the decision-model forward starts only when the launcher handed it a target", async () => {
  const seen = [];
  const systemOneForward = (o) => { seen.push(o.env["CEZ_SYSTEMONE_FORWARD"] ?? null); return Promise.resolve(); };
  const { systemOneForwarding } = startImageCockpit({ argv: [], env: base, launch: () => ({ id: "c" }), forward: idle, systemOneForward });
  assert.deepEqual(seen, [null]);
  assert.ok(systemOneForwarding);
  const withTarget = startImageCockpit({ argv: [], env: { ...base, CEZ_SYSTEMONE_FORWARD: "vitoproxy:8446" }, launch: () => ({ id: "c" }), forward: idle, systemOneForward });
  assert.equal(seen.at(-1), "vitoproxy:8446");
  await withTarget.systemOneForwarding;
});

test("the splash forward starts only when the launcher handed it a target", async () => {
  const seen = [];
  const splashForward = (o) => { seen.push(o.env["CEZ_SPLASH_FORWARD"] ?? null); return Promise.resolve(); };
  const { splashForwarding } = startImageCockpit({ argv: [], env: base, launch: () => ({ id: "c" }), forward: idle, splashForward });
  assert.deepEqual(seen, [null]);
  assert.ok(splashForwarding);
  const withTarget = startImageCockpit({ argv: [], env: { ...base, CEZ_SPLASH_FORWARD: "vitoproxy:8447" }, launch: () => ({ id: "c" }), forward: idle, splashForward });
  assert.equal(seen.at(-1), "vitoproxy:8447");
  await withTarget.splashForwarding;
});

test("the SearXNG forward starts only when the launcher handed it a target", async () => {
  const seen = [];
  const searxngForward = (o) => { seen.push(o.env["CEZ_SEARXNG_FORWARD"] ?? null); return Promise.resolve(); };
  const { searxngForwarding } = startImageCockpit({ argv: [], env: base, launch: () => ({ id: "c" }), forward: idle, searxngForward });
  assert.deepEqual(seen, [null]);
  assert.ok(searxngForwarding);
  const withTarget = startImageCockpit({ argv: [], env: { ...base, CEZ_SEARXNG_FORWARD: "vitoproxy:8448" }, launch: () => ({ id: "c" }), forward: idle, searxngForward });
  assert.equal(seen.at(-1), "vitoproxy:8448");
  await withTarget.searxngForwarding;
});
