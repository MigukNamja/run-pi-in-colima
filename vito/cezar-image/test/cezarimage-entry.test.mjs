import { test } from "node:test";
import assert from "node:assert/strict";
import { checkHandoff, startCockpit } from "../src/cezarimage/cezarimage-entry.mjs";
import { COCKPIT_ENTRY, COCKPIT_FLAGS, CezarImageError, HANDOFF_ENV, HANDOFF_PATH } from "../src/cezarimage/cezarimage-shared.mjs";

const KEY = Buffer.alloc(32, 1).toString("base64");
const ok = { stat: () => ({ mode: 0o100600 }), read: () => KEY };

test("a key-shaped env var is refused before anything starts", () => {
  for (const name of ["CEZAR_DATA_KEY", "GH_TOKEN", "MY_SECRET"]) {
    assert.throws(() => checkHandoff({ env: { [name]: "x" }, ...ok }), /key material in env/);
  }
});

test("a missing, loose or empty handoff is refused", () => {
  assert.throws(() => checkHandoff({ env: {}, stat: () => { throw new Error("ENOENT"); }, read: ok.read }), /no data-key handoff/);
  assert.throws(() => checkHandoff({ env: {}, stat: () => ({ mode: 0o100644 }), read: ok.read }), /0600/);
  assert.throws(() => checkHandoff({ env: {}, stat: ok.stat, read: () => "  \n" }), /empty/);
  assert.throws(() => checkHandoff({ env: {}, stat: ok.stat, read: () => "c2hvcnQ=" }), /32-byte/);
});

test("a valid handoff starts the cockpit with the args and only the handoff path added to the env", () => {
  const launched = [];
  const env = { PATH: "/bin" };
  startCockpit({ argv: ["--port", "4321"], env, ...ok, launch: (cmd, a, o) => { launched.push([cmd, a, o]); return {}; } });
  assert.deepEqual(launched[0][0], "node");
  assert.deepEqual(launched[0][1], [COCKPIT_ENTRY, "serve", "--port", "4321", ...COCKPIT_FLAGS]);
  assert.deepEqual(launched[0][2].env, { PATH: "/bin", [HANDOFF_ENV]: HANDOFF_PATH });
  assert.ok(!JSON.stringify(launched[0]).includes(KEY));
  assert.ok(!launched[0][1].some((a) => a.includes(KEY)));
});

test("the handoff path is a fixed run-time mount, never a file of the image", () => {
  assert.match(HANDOFF_PATH, /^\/run\//);
  assert.ok(new CezarImageError("x") instanceof Error);
});

test("the cockpit always serves loopback on 4321 without the browser, and the last flag wins over caller argv", () => {
  assert.deepEqual(COCKPIT_FLAGS, ["--no-open", "--port", "4321", "--bind-host", "127.0.0.1"]);
  const launched = [];
  startCockpit({ argv: ["--bind-host", "0.0.0.0", "--port", "9"], env: {}, ...ok, launch: (c, a) => { launched.push(a); return {}; } });
  assert.deepEqual(launched[0].slice(-COCKPIT_FLAGS.length), COCKPIT_FLAGS);
});

test("CEZ_REMOTE never reaches the cockpit", () => {
  const launched = [];
  startCockpit({ argv: [], env: { CEZ_REMOTE: "1", PATH: "/bin" }, ...ok, launch: (c, a, o) => { launched.push(o.env); return {}; } });
  assert.ok(!("CEZ_REMOTE" in launched[0]));
  assert.equal(launched[0].PATH, "/bin");
});
