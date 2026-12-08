import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync, spawn } from "node:child_process";

const claim = resolve("vito/cezar/lib/claim.sh");

function fixture(runs) {
  const root = mkdtempSync(join(tmpdir(), "claim-"));
  mkdirSync(join(root, ".ai/cezar"), { recursive: true });
  writeFileSync(join(root, ".ai/cezar/runs.json"), typeof runs === "string" ? runs : JSON.stringify(runs));
  return root;
}

function run(root, id, n = "7") {
  const env = { ...process.env, CEZ_CLAIM_ROOT: root, CEZ_RUN_ID: id, CEZ_GITHUB_NUMBER: n, CEZ_GITHUB_REPO: "o/r" };
  return spawnSync("bash", [claim, "claim"], { env, encoding: "utf8" });
}

test("the first run claims the ticket and a second active run is refused", () => {
  const root = fixture([{ id: "a", status: "running" }, { id: "b", status: "running" }]);
  assert.equal(run(root, "a").status, 0);
  const second = run(root, "b");
  assert.equal(second.status, 1);
  assert.match(second.stdout, /held by run a \(running\)/);
});

test("the holder may claim again, so a restarted run keeps its ticket", () => {
  const root = fixture([{ id: "a", status: "running" }]);
  assert.equal(run(root, "a").status, 0);
  assert.equal(run(root, "a").status, 0);
});

test("a terminal or unknown holder is reclaimed", () => {
  for (const status of ["done", "cancelled", "failed"]) {
    const root = fixture([{ id: "a", status }, { id: "b", status: "running" }]);
    assert.equal(run(root, "a").status, 0);
    assert.equal(run(root, "b").status, 0, status);
    assert.equal(readFileSync(join(root, ".ai/cezar/claims/o_r#7/run"), "utf8").trim(), "b");
  }
  const root = fixture([{ id: "b", status: "running" }]);
  assert.equal(run(root, "gone").status, 0);
  assert.equal(run(root, "b").status, 0);
});

test("a queued or waiting holder still holds the ticket", () => {
  for (const status of ["queued", "waiting", "paused"]) {
    const root = fixture([{ id: "a", status }, { id: "b", status: "running" }]);
    assert.equal(run(root, "a").status, 0);
    assert.equal(run(root, "b").status, 1, status);
  }
});

test("an unreadable run list fails closed and leaves the claim in place", () => {
  const root = fixture([{ id: "a", status: "running" }]);
  assert.equal(run(root, "a").status, 0);
  writeFileSync(join(root, ".ai/cezar/runs.json"), "{not json");
  const second = run(root, "b");
  assert.equal(second.status, 1);
  assert.match(second.stdout, /cannot read/);
  assert.ok(existsSync(join(root, ".ai/cezar/claims/o_r#7")));
});

test("different tickets do not collide", () => {
  const root = fixture([{ id: "a", status: "running" }, { id: "b", status: "running" }]);
  assert.equal(run(root, "a", "7").status, 0);
  assert.equal(run(root, "b", "8").status, 0);
});

test("two simultaneous claims leave exactly one winner", async () => {
  const root = fixture([{ id: "a", status: "running" }, { id: "b", status: "running" }]);
  const start = (id) => new Promise((done) => {
    const env = { ...process.env, CEZ_CLAIM_ROOT: root, CEZ_RUN_ID: id, CEZ_GITHUB_NUMBER: "7", CEZ_GITHUB_REPO: "o/r" };
    const child = spawn("bash", [claim, "claim"], { env, stdio: "ignore" });
    child.on("close", done);
  });
  const codes = await Promise.all([start("a"), start("b")]);
  assert.deepEqual(codes.sort(), [0, 1]);
});
