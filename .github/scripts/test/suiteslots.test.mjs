import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

import { slotHeld, slotReexec } from "../suite-slots.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = join(here, "..", "..", "..");
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

function slotDir() {
  const tmp = join(repoRoot, "tmp", `slottest-${process.pid}-${Date.now()}`);
  mkdirSync(tmp, { recursive: true });
  return tmp;
}

const AMBIENT_SLOT_VARS = ["CEZAR_SLOT_HELD", "SUITE_SLOT_TRIED"];

function slotEnv(tmp, slots = 1) {
  const env = { ...process.env, CEZAR_SLOT_DIR: join(tmp, "slots"), CEZAR_SLOTS: String(slots), CEZAR_SLOT_MAX_WAIT: "60" };
  for (const name of AMBIENT_SLOT_VARS) delete env[name];
  return env;
}

function holdSlot(tmp, index, ms) {
  const dir = join(tmp, "slots");
  mkdirSync(dir, { recursive: true });
  return spawn("bash", ["-c", 'exec 5>>"$1"; flock 5; sleep "$2"', "hold", join(dir, `slot.${index}`), String(ms)], { stdio: "ignore" });
}

test("a runner that holds no slot is the one that asks for one", () => {
  assert.equal(slotHeld({}), false);
  assert.equal(slotHeld({ CEZAR_SLOT_HELD: `${repoRoot}:0:4242` }), true);
  assert.throws(() => slotHeld({ CEZAR_SLOT_HELD: "4242" }), /writes as <dir>:<index>:<pid>/);
  assert.throws(() => slotReexec({ argv: [], env: {} }), /empty argv/);
});

test("the re-exec runs the same command line under a slot the library handed out", () => {
  const tmp = slotDir();
  try {
    const lines = [];
    const code = slotReexec({
      argv: [process.execPath, "-e", "process.exit(process.env.CEZAR_SLOT_HELD ? 0 : 9)"],
      env: slotEnv(tmp),
      root: tmp,
      label: "suiteslots",
      write: (line) => lines.push(line),
    });
    assert.equal(code, 0, `the re-exec answered ${JSON.stringify(code)}, so the child ran with no slot of its own; the slot line goes to stderr`);
    assert.deepEqual(lines, [`suiteslots: re-executing under a slot; SUITE_SLOT_TRIED=1 keeps the re-exec from looping`]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("a runner that already holds a slot, or that already re-exec'd once, runs where it is", () => {
  const tmp = slotDir();
  try {
    const lines = [];
    const argv = [process.execPath, "-e", "process.exit(9)"];
    const held = slotReexec({ argv, env: { ...slotEnv(tmp), CEZAR_SLOT_HELD: `${tmp}:0:4242` }, root: tmp, write: lines.push });
    const tried = slotReexec({ argv, env: { ...slotEnv(tmp), SUITE_SLOT_TRIED: "1" }, root: tmp, write: lines.push });
    assert.equal(held, null, `a run that already holds a slot re-exec'd into another one`);
    assert.equal(tried, null, `a run that already re-exec'd once went round the loop a second time`);
    assert.deepEqual(lines, []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("a run that cannot get a slot gives up on the library's code, not its own", async (t) => {
  const tmp = slotDir();
  const holder = holdSlot(tmp, 0, 20000);
  t.after(() => {
    holder.kill("SIGKILL");
    rmSync(tmp, { recursive: true, force: true });
  });
  await wait(400);
  const lines = [];
  const code = slotReexec({
    argv: [process.execPath, "-e", "process.exit(0)"],
    env: { ...slotEnv(tmp), CEZAR_SLOT_MAX_WAIT: "1" },
    root: tmp,
    label: "suiteslots",
    write: (line) => lines.push(line),
  });
  assert.equal(code, 75, `the queue gave up on ${JSON.stringify(code)}; gate-slots.sh answers 75 for a slot it waited for and did not get, and a runner that invents its own code loses that contract`);
  assert.match(lines.join("\n"), /re-executing under a slot/);
});

test("a run whose slot wrapper cannot be spawned proceeds without a slot, on no code of the suite's own", () => {
  const tmp = slotDir();
  try {
    const lines = [];
    const code = slotReexec({
      argv: [process.execPath, "-e", "process.exit(0)"],
      env: { ...slotEnv(tmp), PATH: "" },
      root: tmp,
      label: "suiteslots",
      write: (line) => lines.push(line),
    });
    assert.equal(code, null, `the wrapper never started and slotReexec answered ${JSON.stringify(code)}; 1 is the suite's own verdict for a failed test, and a spawn that could not start is not that, so the run has to proceed in this process on its own verdict`);
    assert.match(lines.join("\n"), /the slot wrapper could not be spawned/);
    assert.match(lines.join("\n"), /running without a slot/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});