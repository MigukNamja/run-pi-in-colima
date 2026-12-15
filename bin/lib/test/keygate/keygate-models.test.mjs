import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { HASH_FILE, HASH_OK, MODELS_EMPTY_GREENPT, MODELS_EMPTY_ZETA, MODELS_SOFT_SHAPES, RUNNER } from "../launcherfixture.mjs";
import { dockerLog, launchScript, npxLog, refusalLine, rmFixtureSync, keygateSandbox } from "./keygate-helpers.mjs";

const BUILD = { "afk.sh": /^build /m, "tui.sh": /build/ };
const ISSUE = { "afk.sh": "#113", "tui.sh": "#124" };
const START = { "afk.sh": "run start", "tui.sh": "TUI start" };

for (const script of ["afk.sh", "tui.sh"]) {
  const n = ISSUE[script];
  test(`${n}: empty-string apiKey on a third provider refuses BEFORE any build (red: it baked and failed at ${START[script]}) — ${script}`, () => {
    const dir = keygateSandbox(null);
    try {
      writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS_EMPTY_ZETA);
      writeFileSync(join(dir, ".sandcastle", HASH_FILE[script]), "stale\n");
      const r = launchScript(dir, script);
      assert.equal(r.status, 1, `expected refusal, got rc=${r.status}; stderr: ${r.stderr}`);
      const line = refusalLine(r);
      assert.ok(line, "refusal must go to stderr as an ERROR line");
      assert.match(line, /empty-string apiKey/, `refusal must name the class: ${line}`);
      assert.match(line, /zeta/, "refusal must name the provider");
      assert.match(line, /before any image build/, "refusal must state the fail-early guarantee");
      assert.match(line, /re-run/, "refusal must state the fix");
      assert.ok(!BUILD[script].test(dockerLog(dir)), `the image build must never be invoked on an empty credential: ${dockerLog(dir)}`);
      assert.deepEqual(npxLog(dir), [], "the runner must never exec");
    } finally {
      rmFixtureSync(dir);
    }
  });

  test(`${n}: empty-string apiKey on an expected provider refuses with the empty-string message, not the three-way drift one — ${script}`, () => {
    const dir = keygateSandbox(null);
    try {
      writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS_EMPTY_GREENPT);
      const r = launchScript(dir, script);
      assert.equal(r.status, 1, `expected refusal, got rc=${r.status}; stderr: ${r.stderr}`);
      const line = refusalLine(r);
      assert.match(line, /empty-string apiKey/, `the empty-string classification must win: ${line}`);
      assert.match(line, /greenpt/, "refusal must name the provider");
      assert.ok(!line.includes("declares key refs"), "the three-way drift message must not fire for an empty credential");
    } finally {
      rmFixtureSync(dir);
    }
  });

  test(`${n}: keyless sentinel and absent-field providers stay non-fatal — gate passes, runner execs — ${script}`, () => {
    const dir = keygateSandbox(null);
    try {
      writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS_SOFT_SHAPES);
      writeFileSync(join(dir, ".sandcastle", HASH_FILE[script]), HASH_OK[script]);
      const r = launchScript(dir, script);
      assert.equal(r.status, 0, `expected launch, got rc=${r.status}; stderr: ${r.stderr}`);
      assert.ok(!refusalLine(r), "no refusal for the soft shapes (#91: copied verbatim, reported, never fatal)");
      assert.deepEqual(npxLog(dir), RUNNER[script], "the runner is exec'd as before");
    } finally {
      rmFixtureSync(dir);
    }
  });
}
