import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const script = resolve("vito/cezar/lib/backoff.sh");
const yaml = readFileSync("vito/cezar/afk-ticket.yaml", "utf8");

function classify(events) {
  const root = mkdtempSync(join(tmpdir(), "backoff-"));
  mkdirSync(join(root, ".ai/cezar/runs"), { recursive: true });
  writeFileSync(join(root, ".ai/cezar/runs/r1.ndjson"), events.map((e) => JSON.stringify(e)).join("\n") + "\n");
  const env = { ...process.env, CEZ_CLAIM_ROOT: root, CEZ_RUN_ID: "r1" };
  return spawnSync("bash", [script, "classify"], { env, encoding: "utf8" }).status;
}

const start = { type: "step-start", stepId: "implement" };
const err = (message, stepId = "implement") => ({ type: "error", message, stepId });
const end = (error) => ({ type: "step-end", stepId: "implement", status: "failed", error });

test("a 503 shutdown followed by a 143 exit is transient", () => {
  assert.equal(classify([start, err('503: {"message":"server is shutting down","code":"server_shutdown"}'), err("Retry cancelled"), end("pi CLI exited with code 143 — Warning: No project session found")]), 0);
});

test("a 502 is transient", () => {
  assert.equal(classify([start, err("502 status code (no body)"), end("502 status code (no body)")]), 0);
});

test("the silence watchdog kill is not transient", () => {
  assert.equal(classify([start, end("pi CLI timed out after 30m without any output and was killed")]), 1);
});

test("a bare 143 and an ordinary failure are not transient", () => {
  assert.equal(classify([start, end("pi CLI exited with code 143")]), 1);
  assert.equal(classify([start, end("pi CLI exited with code 1")]), 1);
});

test("an earlier attempt's outage does not make a later failure transient", () => {
  assert.equal(classify([start, err("503: server is shutting down"), start, end("pi CLI exited with code 1")]), 1);
});

test("a missing event log is not transient", () => {
  const env = { ...process.env, CEZ_CLAIM_ROOT: mkdtempSync(join(tmpdir(), "backoff-")), CEZ_RUN_ID: "none" };
  assert.equal(spawnSync("bash", [script, "classify"], { env }).status, 1);
});

test("the wait counts attempts in tmp/backoff.n and honours the delay override", () => {
  const cwd = mkdtempSync(join(tmpdir(), "backoff-wd-"));
  const env = { ...process.env, CEZAR_BACKOFF_SECONDS: "1" };
  assert.equal(spawnSync("bash", [script, "wait"], { cwd, env }).status, 0);
  assert.equal(spawnSync("bash", [script, "wait"], { cwd, env }).status, 0);
  assert.equal(readFileSync(join(cwd, "tmp/backoff.n"), "utf8").trim(), "2");
});

test("implement and review failures go through the transient check, and its exhaustion falls back to the session retries", () => {
  for (const e of ["implement.failed>transient", "review.failed>transient", "transient.pass>infraretries", "transient.fail>retries", "infraretries.repeat>backoff", "infraretries.exhausted>retries", "backoff.pass>implement"]) {
    assert.match(yaml, new RegExp(`from: ${e.split(">")[0].replace(".", "\\.")}, to: ${e.split(">")[1]} `), e);
  }
});
