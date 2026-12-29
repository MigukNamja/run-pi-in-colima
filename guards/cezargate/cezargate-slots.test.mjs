import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { cleanEnv } from "../cezarenv.mjs";
import { awaitCond } from "../../harness/lib/awaitcond.mjs";

const LIB = join(process.cwd(), "vito/cezar/lib/gate-slots.sh");

function env(dir, extra = {}) {
  return { ...cleanEnv(), CEZAR_SLOT_DIR: dir, CEZAR_SLOT_POLL: "0.1", ...extra };
}

function run(dir, body, extra = {}) {
  return spawnSync("bash", ["-c", `. "${LIB}"; ${body}`], { encoding: "utf8", env: env(dir, extra) });
}

function runAsync(dir, body, extra = {}) {
  const p = spawn("bash", ["-c", `. "${LIB}"; ${body}`], { env: env(dir, extra) });
  let out = "";
  p.stdout.on("data", (d) => (out += d));
  const done = new Promise((res) => p.on("close", () => res(out)));
  return { p, done, out: () => out };
}

const holding = (h) => awaitCond("the first run to hold the slot", () => /acquired slot/.test(h.out()), { budgetMs: 60000, intervalMs: 20, observe: h.out });

test("with one slot a second suite step waits for the first and logs its queued time", async () => {
  const dir = mkdtempSync(join(tmpdir(), "slots-"));
  const first = runAsync(dir, "slot_acquire; sleep 5", { CEZAR_SLOTS: "1", CEZAR_SLOT_CPUS_TOTAL: "8" });
  await holding(first);
  const second = runAsync(dir, "slot_acquire", { CEZAR_SLOTS: "1", CEZAR_SLOT_CPUS_TOTAL: "8" });
  const [a, b] = await Promise.all([first.done, second.done]);
  assert.match(a, /slot: acquired slot 0 of 1/);
  assert.doesNotMatch(a, /queued, all/, "the first run takes a free slot and must never print the queue line; its queued seconds are deliberately not pinned because date +%s resolves at one-second granularity, so an immediate acquire reports 0s or 1s depending on where it lands relative to the second tick — pinning 0s here is the flake");
  assert.match(b, /slot: queued, all 1 suite slots busy/);
  assert.match(b, /slot: acquired slot 0 of 1 after [1-9]\d*s queued/);
});

test("a slot held by a killed run is reclaimed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "slots-"));
  const held = runAsync(dir, "slot_acquire; sleep 60", { CEZAR_SLOTS: "1" });
  await holding(held);
  held.p.kill("SIGKILL");
  await held.done;
  const r = run(dir, "slot_acquire", { CEZAR_SLOTS: "1" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /acquired slot 0 of 1/);
  assert.doesNotMatch(r.stdout, /queued, all/);
});

test("the test concurrency is derived from the slot count and shown in the acquire line", () => {
  const dir = mkdtempSync(join(tmpdir(), "slots-"));
  const r = run(dir, 'slot_acquire; echo "env=$SUITE_TEST_CONCURRENCY"', { CEZAR_SLOTS: "2", CEZAR_SLOT_CPUS_TOTAL: "12" });
  assert.match(r.stdout, /acquired slot 0 of 2 .*test-concurrency=3/);
  assert.match(r.stdout, /env=3/);
});

test("the slot count follows the load average, not the cpu count alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "slots-"));
  const idle = join(dir, "idle");
  const busy = join(dir, "busy");
  writeFileSync(idle, "0.10 0.10 0.10 1/100 1\n");
  writeFileSync(busy, "7.50 7.50 7.50 1/100 1\n");
  const at = (f) => run(dir, "slot_count", { CEZAR_SLOT_CPUS_TOTAL: "8", CEZAR_LOADAVG_FILE: f }).stdout.trim();
  assert.equal(at(idle), "3");
  assert.equal(at(busy), "1");
});

test("a child inside a held slot does not queue for it, even at a count of 1", () => {
  const dir = mkdtempSync(join(tmpdir(), "slots-"));
  const r = run(dir, 'slot_acquire >/dev/null; bash -c ". \"' + LIB + '\"; slot_acquire; echo rc=$?"', { CEZAR_SLOTS: "1", CEZAR_SLOT_MAX_WAIT: "3" });
  assert.match(r.stdout, /running inside the slot held by .*:0:\d+/);
  assert.match(r.stdout, /rc=0/);
});

test("a dead holder's marker does not bypass the queue", () => {
  const dir = mkdtempSync(join(tmpdir(), "slots-"));
  const r = run(dir, "slot_acquire", { CEZAR_SLOTS: "1", CEZAR_SLOT_HELD: `${dir}:0:999999` });
  assert.match(r.stdout, /acquired slot 0 of 1/);
});

test("a wait past CEZAR_SLOT_MAX_WAIT exits 75 naming the slot dir and the holder pid", async () => {
  const dir = mkdtempSync(join(tmpdir(), "slots-"));
  const held = runAsync(dir, "slot_acquire; sleep 5", { CEZAR_SLOTS: "1" });
  await holding(held);
  const r = run(dir, "slot_acquire", { CEZAR_SLOTS: "1", CEZAR_SLOT_MAX_WAIT: "1" });
  held.p.kill("SIGKILL");
  await held.done;
  assert.equal(r.status, 75);
  assert.match(r.stderr, new RegExp(`gave up after 1s.*${dir}.*pid \\d+`));
});

test("the poll spawns no sleep process", () => {
  const dir = mkdtempSync(join(tmpdir(), "slots-"));
  const r = run(dir, "PATH=/nonexistent; slot_nap", { CEZAR_SLOT_POLL: "0.1" });
  assert.equal(r.status, 0, r.stderr);
});

test("a missing flock fails fast with a named message instead of waiting out the slot window", () => {
  const dir = mkdtempSync(join(tmpdir(), "slots-"));
  const r = run(dir, "command() { [ \"$2\" = flock ] && return 1; builtin command \"$@\"; }; slot_acquire");
  assert.equal(r.status, 69);
  assert.match(r.stderr, /slot: flock is not installed/);
});
