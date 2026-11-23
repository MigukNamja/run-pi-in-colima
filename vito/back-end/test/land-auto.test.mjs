import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { autoLandRun } from "../src/land-auto.mjs";
import { readItems } from "../src/promptbox-store.mjs";
import { readSettings, writeSettings } from "../src/project-settings.mjs";
import { readLanding } from "../src/land-undo.mjs";
import { makeSteward, request, seedRecord } from "./server-fixture.mjs";
import { withToken } from "./token-header.mjs";

const sh = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();

function project(gate = ["true"]) {
  const root = mkdtempSync(join(tmpdir(), "land-auto-"));
  sh(root, "init", "-q", "-b", "main");
  writeFileSync(join(root, "a.txt"), "base\n");
  sh(root, "add", "."); sh(root, "commit", "-qm", "base");
  const runsDir = join(root, "runs");
  sh(root, "checkout", "-qb", "b");
  writeFileSync(join(root, "n.txt"), "x\n");
  sh(root, "add", "."); sh(root, "commit", "-qm", "work");
  sh(root, "checkout", "-q", "main");
  seedRecord(runsDir, "r1", "review", { branch: "b" });
  return { root, runsDir, ctx: { config: { repoRoot: root, runsDir, landGate: gate } } };
}

test("a project that has not opted in never lands unattended", async () => {
  const p = project();
  assert.equal(readSettings(p.runsDir).autoLand, false);
  assert.deepEqual(await autoLandRun(p.ctx, "r1"), { skipped: "project has not opted in" });
  assert.equal(readLanding(p.runsDir, "r1"), null);
});

test("an opted-in green run lands, records the pre-merge sha and posts a card", async () => {
  const p = project();
  const before = sh(p.root, "rev-parse", "main");
  writeSettings(p.runsDir, { autoLand: true });
  const out = await autoLandRun(p.ctx, "r1");
  assert.equal(out.landed.previous, before);
  assert.equal(sh(p.root, "rev-parse", "main"), out.landed.landed);
  assert.equal(readLanding(p.runsDir, "r1").previous, before);
  assert.equal(readLanding(p.runsDir, "r1").auto, true);
  assert.equal(readItems(p.runsDir, "r1")[0].body.kind, "landed-unattended");
});

test("an opted-in red run raises a needs-you card and leaves main alone", async () => {
  const p = project(["false"]);
  const before = sh(p.root, "rev-parse", "main");
  writeSettings(p.runsDir, { autoLand: true });
  const out = await autoLandRun(p.ctx, "r1");
  assert.match(out.needsYou, /gates refused/);
  assert.equal(sh(p.root, "rev-parse", "main"), before);
  assert.equal(readItems(p.runsDir, "r1")[0].body.kind, "needs-you");
});

test("a conflicting opted-in run raises a needs-you card", async () => {
  const p = project();
  writeFileSync(join(p.root, "n.txt"), "other\n");
  sh(p.root, "add", "."); sh(p.root, "commit", "-qm", "clash");
  writeSettings(p.runsDir, { autoLand: true });
  assert.match((await autoLandRun(p.ctx, "r1")).needsYou, /merge with main refused/);
});

test("runs that are not landable or have no branch are skipped", async () => {
  const p = project();
  writeSettings(p.runsDir, { autoLand: true });
  seedRecord(p.runsDir, "r2", "failed", { branch: "b" });
  seedRecord(p.runsDir, "r3", "review", { branch: "gone" });
  seedRecord(p.runsDir, "r4", "review");
  assert.match((await autoLandRun(p.ctx, "r2")).skipped, /not a landable/);
  assert.match((await autoLandRun(p.ctx, "r3")).skipped, /no branch/);
  assert.match((await autoLandRun(p.ctx, "r4")).skipped, /not a landable/);
  assert.match((await autoLandRun(p.ctx, "ghost")).skipped, /not a landable/);
});

test("Undo prepares a revert branch off main and leaves main untouched", async () => {
  const p = project();
  writeSettings(p.runsDir, { autoLand: true });
  const { landed } = await autoLandRun(p.ctx, "r1");
  const steward = makeSteward({ runsDir: p.runsDir });
  steward.config.repoRoot = p.root;
  steward.config.landGate = ["true"];
  seedRecord(p.runsDir, "m1", "running");
  const { port } = await steward.listen();
  try {
    const browser = await withToken(`http://127.0.0.1:${port}`, { "content-type": "application/json" });
    const decide = (body) => request(port, "POST", "/api/vito/managers/m1/decision", { headers: browser, body: JSON.stringify(body), token: false });
    const undo = await decide({ action: "undo-land", taskId: "r1" });
    assert.equal(undo.status, 200);
    const out = JSON.parse(undo.text);
    assert.equal(out.branch, "undo/r1");
    assert.equal(sh(p.root, "rev-parse", "main"), landed.landed);
    assert.equal(sh(p.root, "show", `${out.branch}:a.txt`), "base");
    assert.throws(() => sh(p.root, "show", `${out.branch}:n.txt`));
    assert.equal((await decide({ action: "undo-land", taskId: "r1" })).status, 409);
    seedRecord(p.runsDir, "r9", "review");
    assert.equal((await decide({ action: "undo-land", taskId: "r9" })).status, 409);
  } finally {
    await steward.close();
  }
});

test("Undo of a true merge reverts the merge against its first parent", async () => {
  const p = project();
  writeFileSync(join(p.root, "m.txt"), "main moved\n");
  sh(p.root, "add", "."); sh(p.root, "commit", "-qm", "main moves");
  writeSettings(p.runsDir, { autoLand: true });
  const { landed } = await autoLandRun(p.ctx, "r1");
  assert.equal(sh(p.root, "rev-list", "--parents", "-n", "1", landed.landed).split(" ").length, 3);
  const { undoLanding } = await import("../src/land-undo.mjs");
  const out = undoLanding(p.ctx, { id: "r1" });
  assert.equal(sh(p.root, "show", `${out.branch}:m.txt`), "main moved");
  assert.throws(() => sh(p.root, "show", `${out.branch}:n.txt`));
});

test("project settings round-trip over the browser-token route and reject bad bodies", async () => {
  const steward = makeSteward();
  const { port } = await steward.listen();
  try {
    const browser = await withToken(`http://127.0.0.1:${port}`, { "content-type": "application/json" });
    const call = (method, body) => request(port, method, "/api/vito/project/settings", { headers: browser, body, token: false });
    assert.equal(JSON.parse((await call("GET")).text).autoLand, false);
    assert.equal((await call("PUT", JSON.stringify({ autoLand: true }))).status, 200);
    assert.equal(JSON.parse((await call("GET")).text).autoLand, true);
    assert.equal((await call("PUT", JSON.stringify({ autoLand: "yes" }))).status, 400);
    assert.equal((await call("PUT", "{nope")).status, 400);
    assert.equal((await call("POST", "{}")).status, 405);
    const manager = await request(port, "PUT", "/api/vito/project/settings", { headers: { "content-type": "application/json", "x-vito-manager-token": steward.managerToken }, body: "{}", token: false });
    assert.equal(manager.status, 403);
  } finally {
    await steward.close();
  }
});

test("a corrupt settings file reads as opted out", () => {
  const dir = mkdtempSync(join(tmpdir(), "settings-"));
  writeFileSync(join(dir, "project-settings.json"), "{bad");
  assert.equal(readSettings(dir).autoLand, false);
  assert.ok(readFileSync(join(dir, "project-settings.json"), "utf8"));
});
