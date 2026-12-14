import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const script = resolve("vito/cezar/lib/requeue.sh");

const run = (id, n, end, createdAt) => ({
  id, workflow: "afk-ticket", status: "done", createdAt, title: `${n}: x`,
  task: `ready-for-agent https://github.com/o/r/issues/${n}`,
  graphState: { taken: [`publish.pass->${end}`] },
});

const running = (id, n, end, createdAt) => ({ ...run(id, n, end, createdAt), status: "running" });

function fixture(runs, attempts = {}) {
  const root = mkdtempSync(join(tmpdir(), "requeue-"));
  mkdirSync(join(root, ".ai/cezar/requeue"), { recursive: true });
  writeFileSync(join(root, ".ai/cezar/runs.json"), JSON.stringify(runs));
  for (const [n, c] of Object.entries(attempts)) writeFileSync(join(root, ".ai/cezar/requeue", n), "t\n".repeat(c));
  return root;
}

const candidates = (root, extra = {}) =>
  spawnSync("bash", [script, "candidates"], { env: { ...process.env, CEZ_CLAIM_ROOT: root, ...extra }, encoding: "utf8" }).stdout.trim().split("\n").filter(Boolean);

test("only a ticket whose latest run ended infra-abandoned is a candidate", () => {
  const root = fixture([
    run("a", "1", "infraabandoned", "2026-01-01T00:00"),
    run("b", "2", "abandoned", "2026-01-01T00:00"),
    run("c", "3", "landed", "2026-01-01T00:00"),
    run("d", "4", "infraabandoned", "2026-01-01T00:00"),
    run("e", "4", "landed", "2026-01-02T00:00"),
    run("f", "5", "infraabandoned", "2026-01-01T00:00"),
    running("g", "5", "environment", "2026-01-02T00:00"),
  ]);
  assert.deepEqual(candidates(root), ["1"]);
});

test("a ticket with an active run is never a candidate", () => {
  const root = fixture([running("a", "1", "infraabandoned", "2026-01-01T00:00")]);
  assert.deepEqual(candidates(root), []);
});

test("the attempt cap and the per-invocation limit hold", () => {
  const root = fixture([1, 2, 3, 4].map((n) => run(`r${n}`, String(n), "infraabandoned", `2026-01-0${n}T00:00`)), { 1: 3 });
  assert.deepEqual(candidates(root), ["2", "3"]);
  assert.deepEqual(candidates(root, { CEZAR_REQUEUE_MAX: "5" }), ["2", "3", "4"]);
});

test("an unreadable run list exits 2", () => {
  const root = fixture("x");
  writeFileSync(join(root, ".ai/cezar/runs.json"), "{");
  assert.equal(spawnSync("bash", [script, "candidates"], { env: { ...process.env, CEZ_CLAIM_ROOT: root } }).status, 2);
});

function stubbed(state, runs, load) {
  const root = fixture(runs);
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), `#!/usr/bin/env bash\necho "$*" >> "${root}/gh.log"\ncase "$2" in view) printf '${state}';; esac\n`);
  chmodSync(join(bin, "gh"), 0o755);
  writeFileSync(join(root, "loadavg"), `${load} 0 0 1/1 1\n`);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, CEZ_CLAIM_ROOT: root, CEZAR_LOADAVG_FILE: join(root, "loadavg") };
  return { root, result: spawnSync("bash", [script, "run"], { env, encoding: "utf8" }) };
}

const infra = [run("a", "1", "infraabandoned", "2026-01-01T00:00")];

test("an open ready-for-agent ticket is recorded and relabeled once load is low", () => {
  const { root, result } = stubbed("OPEN\\ttrue", infra, "0.1");
  assert.equal(result.status, 0, result.stdout);
  assert.equal(readFileSync(join(root, ".ai/cezar/requeue/1"), "utf8").trim().split("\n").length, 1);
  assert.match(readFileSync(join(root, "gh.log"), "utf8"), /--remove-label ready-for-agent[\s\S]*--add-label ready-for-agent/);
});

test("a closed or unlabeled ticket is skipped without an attempt", () => {
  for (const state of ["CLOSED\\ttrue", "OPEN\\tfalse"]) {
    const { root } = stubbed(state, infra, "0.1");
    assert.equal(existsSync(join(root, ".ai/cezar/requeue/1")), false, state);
  }
});

test("a loaded host relaunches nothing", () => {
  const { root, result } = stubbed("OPEN\\ttrue", infra, "99");
  assert.equal(result.status, 0);
  assert.match(result.stdout, /load is above/);
  assert.equal(existsSync(join(root, "gh.log")), false);
});
