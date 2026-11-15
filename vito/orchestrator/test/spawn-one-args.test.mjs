import { test } from "node:test";
import assert from "node:assert/strict";
import { SpawnArgsError, parseSpawnArgs } from "../src/spawn-args.mjs";
import { extractSessionId, piPrintCommand } from "../src/spawn-pi.mjs";
import { PI_LINES } from "./spawn-one-fixture.mjs";

test("parseSpawnArgs handles the documented surface and refuses the rest", () => {
  assert.deepEqual(parseSpawnArgs(["do", "the", "thing"]), {
    task: "do the thing",
    close: false,
    model: undefined,
    image: undefined,
    useProxy: true,
    runId: undefined,
    base: undefined,
    attachments: [],
  });
  assert.deepEqual(
    parseSpawnArgs(["task text", "--close", "--model", "m1", "--image", "i1", "--base", "main", "--attachment", "a.png", "--attachment", "b c.pdf", "--no-proxy"], { model: "d", image: "e" }),
    {
      task: "task text",
      close: true,
      model: "m1",
      image: "i1",
      useProxy: false,
      runId: undefined,
      base: "main",
      attachments: ["a.png", "b c.pdf"],
    },
  );
  assert.throws(() => parseSpawnArgs([]), SpawnArgsError);
  assert.throws(() => parseSpawnArgs(["--close"]), SpawnArgsError);
  assert.throws(() => parseSpawnArgs(["task", "--bogus"]), /unknown flag '--bogus'/);
  assert.throws(() => parseSpawnArgs(["task", "--model"]), /--model needs a value/);
  assert.throws(() => parseSpawnArgs(["task", "--run-id"]), /--run-id needs a value/);
  assert.throws(() => parseSpawnArgs(["task", "--base"]), /--base needs a value/);
  assert.throws(() => parseSpawnArgs(["task", "--attachment"]), /--attachment needs a value/);
  assert.throws(() => parseSpawnArgs(["task", "--run-id", "../escape"]), /not container-name safe/);
  assert.throws(() => parseSpawnArgs(["task", "--run-id", "-lead"]), /not container-name safe/);
  assert.throws(() => parseSpawnArgs(["task", "--run-id", "has space"]), /not container-name safe/);
  assert.equal(parseSpawnArgs(["task", "--run-id", "v1_2.3-x"]).runId, "v1_2.3-x");
});

test("pi command quoting and session-id extraction", () => {
  assert.equal(piPrintCommand("greenpt/glm-5.3-flash:medium"), `pi -p --mode json --model 'greenpt/glm-5.3-flash:medium'`);
  assert.equal(piPrintCommand(`evil'$(rm -rf /)`), `pi -p --mode json --model 'evil'\\''$(rm -rf /)'`);
  assert.equal(extractSessionId(PI_LINES[0]), "test-session");
  assert.equal(extractSessionId(PI_LINES[1]), null);
  assert.equal(extractSessionId("not json"), null);
  assert.equal(extractSessionId(`{"type":"session","id":42}`), null);
  assert.equal(extractSessionId(`{"type":"session"}`), null);
});
