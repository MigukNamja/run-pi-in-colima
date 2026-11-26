import { test } from "node:test";
import assert from "node:assert/strict";
import { decideMode, detectSandbox } from "../../src/cezarlaunch/cezarlaunch-mode.mjs";
import { main } from "../../src/cezarlaunch/cezarlaunch-cli.mjs";
import { LAUNCHER_COMMAND } from "../../src/cezarlaunch/cezarlaunch-shared.mjs";

test("inside a sandbox the mode is bare; on the macOS host it is container", () => {
  assert.equal(decideMode({ platform: "linux", inSandbox: true }), "bare");
  assert.equal(decideMode({ platform: "darwin", inSandbox: true, requested: "bare" }), "bare");
  assert.equal(decideMode({ platform: "darwin", inSandbox: false }), "container");
  assert.equal(decideMode({ platform: "darwin", inSandbox: false, requested: "container" }), "container");
});

test("a bare request on the host is refused with the launcher command", () => {
  assert.throws(() => decideMode({ platform: "darwin", inSandbox: false, requested: "bare" }), (e) => e.message.includes(LAUNCHER_COMMAND));
});

test("a container request in a sandbox, an unknown mode and a non-mac host are refused", () => {
  assert.throws(() => decideMode({ platform: "linux", inSandbox: true, requested: "container" }), /no docker/);
  assert.throws(() => decideMode({ platform: "darwin", inSandbox: false, requested: "x" }), /unknown mode/);
  assert.throws(() => decideMode({ platform: "linux", inSandbox: false }), /unsupported host/);
});

test("the sandbox is detected from the container marker or the sandbox env", () => {
  assert.equal(detectSandbox({ env: {}, exists: (p) => p === "/.dockerenv" }), true);
  assert.equal(detectSandbox({ env: { SANDCASTLE_SANDBOX: "1" }, exists: () => false }), true);
  assert.equal(detectSandbox({ env: {}, exists: () => false }), false);
});

test("the cli prints the decided mode", () => {
  const out = [];
  assert.equal(main({ argv: [], platform: "darwin", exists: () => false, env: {}, out: (s) => out.push(s) }), "container");
  assert.deepEqual(out, ["container\n"]);
  assert.throws(() => main({ argv: ["--mode", "bare"], platform: "darwin", exists: () => false, env: {} }), /refusing a bare/);
});
