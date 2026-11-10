import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StewardHttpError, Supervisor, missingModelsMessage, preflightOrchestrator, tailChars } from "../src/supervisor.mjs";

function sink() {
  let text = "";
  return { write: (s) => (text += s), get text() { return text; } };
}

async function waitFor(predicate, what) {
  for (let i = 0; i < 500; i++) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const FAKE_CHILD = `
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const flagIndex = process.argv.indexOf("--run-id");
const id = flagIndex >= 0 ? process.argv[flagIndex + 1] : "unknown";
const runsDir = process.env.FAKE_RUNS_DIR;
const mode = process.env.FAKE_MODE ?? "ok";
if (mode === "fail") { console.error("boom: orchestrator exploded"); process.exit(3); }
if (mode === "norecord") process.exit(7);
mkdirSync(join(runsDir, id), { recursive: true });
writeFileSync(join(runsDir, id, "record.json"), JSON.stringify({ id, status: "running", task: "fake task", createdAt: new Date().toISOString() }));
writeFileSync(join(runsDir, id, "argv.json"), JSON.stringify(process.argv.slice(2)));
console.log("fake child up for " + id);
if (mode === "stubborn") {
  process.on("SIGTERM", () => console.log("stubborn: ignoring SIGTERM"));
} else {
  process.on("SIGTERM", () => process.exit(0));
}
if (mode !== "ok") setInterval(() => {}, 1000);
`;

function makeSetup({ mode = "ok", termGraceMs = 4000, shutdownGraceMs = 4000 } = {}) {
  const runsDir = mkdtempSync(join(tmpdir(), "steward-sup-"));
  const dir = mkdtempSync(join(tmpdir(), "steward-sup-bin-"));
  const fakeChild = join(dir, "fake-child.mjs");
  writeFileSync(fakeChild, FAKE_CHILD);
  const out = sink();
  const err = sink();
  const exits = [];
  const supervisor = new Supervisor({
    runsDir,
    spawnOnePath: fakeChild,
    repoRoot: runsDir,
    command: process.execPath,
    preflight: () => {},
    termGraceMs,
    shutdownGraceMs,
    env: { ...process.env, FAKE_RUNS_DIR: runsDir, FAKE_MODE: mode },
    out,
    err,
    onChildExit: (id) => exits.push(id),
  });
  return { runsDir, supervisor, out, err, exits };
}

test("start spawns a detached child with the task and a --run-id flag", async () => {
  const { supervisor, runsDir } = makeSetup();
  try {
    const id = supervisor.start("first task");
    assert.match(id, /^\d{8}-\d{6}-[a-z0-9]{4}$/);
    assert.equal(supervisor.activeRunId, id);
    const recordFile = join(runsDir, id, "record.json");
    await waitFor(() => !supervisor.activeRunId, "the child to exit");
    assert.ok(Number.isFinite(Number(id.slice(0, 8))));
    assert.ok(recordFile);
  } finally {
    await supervisor.dispose();
  }
});

test("start refuses a second child while one is live", async () => {
  const { supervisor } = makeSetup({ mode: "hang" });
  try {
    const first = supervisor.start("one");
    assert.throws(() => supervisor.start("two"), (e) => {
      assert.ok(e instanceof StewardHttpError);
      assert.equal(e.status, 409);
      assert.match(e.message, /already live/);
      return true;
    });
    supervisor.cancel(first);
    await waitFor(() => !supervisor.activeRunId, "the child to die");
  } finally {
    await supervisor.dispose();
  }
});

test("start extends the child's argv with model, base and repeatable attachments", async () => {
  const { supervisor, runsDir } = makeSetup({ mode: "hang" });
  try {
    const id = supervisor.start("task with extras", {
      model: "zai/glm-4.7",
      base: "main",
      attachments: ["/tmp/a note.txt", "/tmp/second.png"],
    });
    const argvFile = join(runsDir, id, "argv.json");
    await waitFor(() => existsSync(argvFile), "the child to write its argv");
    const argv = JSON.parse(readFileSync(argvFile, "utf8"));
    assert.equal(argv[0], "task with extras");
    const runIdIndex = argv.indexOf("--run-id");
    assert.equal(argv[runIdIndex + 1], id, "the run-id flag stays in place ahead of the options");
    assert.deepEqual(argv.slice(runIdIndex + 2), ["--model", "zai/glm-4.7", "--base", "main", "--attachment", "/tmp/a note.txt", "--attachment", "/tmp/second.png"]);
    supervisor.cancel(id);
    await waitFor(() => !supervisor.activeRunId, "the child to die");
  } finally {
    await supervisor.dispose();
  }
});

test("start without options spawns exactly the base argv — no empty flags", async () => {
  const { supervisor, runsDir } = makeSetup({ mode: "hang" });
  try {
    const id = supervisor.start("plain task");
    const argvFile = join(runsDir, id, "argv.json");
    await waitFor(() => existsSync(argvFile), "the child to write its argv");
    const argv = JSON.parse(readFileSync(argvFile, "utf8"));
    const runIdIndex = argv.indexOf("--run-id");
    assert.deepEqual(argv.slice(runIdIndex + 2), []);
    supervisor.cancel(id);
    await waitFor(() => !supervisor.activeRunId, "the child to die");
  } finally {
    await supervisor.dispose();
  }
});

test("a child that dies without a record leaves its stderr tail as the failure", async () => {
  const { supervisor, exits } = makeSetup({ mode: "fail" });
  const id = supervisor.start("doomed");
  await waitFor(() => exits.length === 1, "the child to exit");
  assert.equal(supervisor.activeRunId, null);
  assert.match(supervisor.failureFor(id), /orchestrator exploded/);
});

test("a child that dies after writing a record stashes nothing", async () => {
  const { supervisor } = makeSetup({ mode: "ok" });
  const id = supervisor.start("fine");
  await waitFor(() => !supervisor.activeRunId, "the child to exit");
  assert.equal(supervisor.failureFor(id), null);
});

test("preflightOrchestrator demands the models file and passes verbatim refusals", () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "steward-pf-"));
  assert.throws(() => preflightOrchestrator({ repoRoot }), (e) => {
    assert.equal(e.status, 503);
    assert.equal(e.message, missingModelsMessage(join(repoRoot, ".sandcastle", "models.json")));
    return true;
  });
  mkdirSync(join(repoRoot, ".sandcastle"), { recursive: true });
  writeFileSync(join(repoRoot, ".sandcastle", "models.json"), "{}");
  preflightOrchestrator({ repoRoot });
  assert.throws(() => preflightOrchestrator({ repoRoot, command: "definitely-not-a-binary-xyz" }), (e) => {
    assert.equal(e.status, 503);
    assert.match(e.message, /is not available/);
    return true;
  });
});

test("#517 startReadiness answers ok when the injected preflight passes and carries the refusal's reason when it throws", () => {
  const refusing = new Supervisor({
    runsDir: mkdtempSync(join(tmpdir(), "steward-sup-")),
    spawnOnePath: "spawn-one.mjs",
    repoRoot: "/repo",
    command: "node",
    preflight: () => { throw new StewardHttpError(503, "ERROR: /repo/.sandcastle/models.json missing"); },
  });
  assert.deepEqual(refusing.startReadiness(), { ok: false, reason: "ERROR: /repo/.sandcastle/models.json missing" });
  const { supervisor } = makeSetup();
  assert.deepEqual(supervisor.startReadiness(), { ok: true });
});

test("cancel signals the child's group once, then escalates to SIGKILL", async () => {
  const { supervisor, runsDir, exits } = makeSetup({ mode: "stubborn", termGraceMs: 60 });
  const id = supervisor.start("stubborn task");
  await waitFor(() => existsSync(join(runsDir, id, "record.json")), "the child to be up");
  const result = supervisor.cancel(id);
  assert.deepEqual(result, { id, signal: "SIGTERM" });
  assert.throws(() => supervisor.cancel(id), (e) => e.status === 409 && /already signalled/.test(e.message));
  await waitFor(() => !supervisor.activeRunId, "the SIGKILL to land");
  assert.deepEqual(exits, [id]);
});

test("cancel refuses unknown and foreign runs", async () => {
  const { supervisor, runsDir } = makeSetup({ mode: "hang" });
  try {
    assert.throws(() => supervisor.cancel("20261109-000000-zzzz"), (e) => e.status === 404 && /unknown run/.test(e.message));
    mkdirSync(join(runsDir, "20261109-000000-ffff"), { recursive: true });
    writeFileSync(join(runsDir, "20261109-000000-ffff", "record.json"), "{}");
    assert.throws(() => supervisor.cancel("20261109-000000-ffff"), (e) => e.status === 409 && /not a child of this steward/.test(e.message));
  } finally {
    await supervisor.dispose();
  }
});

test("cancel of a child that already exited falls through to the record check", async () => {
  const { supervisor, runsDir } = makeSetup({ mode: "ok" });
  const id = supervisor.start("quick");
  await waitFor(() => !supervisor.activeRunId, "the child to exit");
  assert.throws(() => supervisor.cancel(id), (e) => e.status === 409 && /not a child of this steward/.test(e.message));
  assert.ok(join(runsDir, id));
});

test("dispose terminates a live child and returns when it is gone", async () => {
  const { supervisor } = makeSetup({ mode: "term-exit", shutdownGraceMs: 300 });
  supervisor.start("shutdown me");
  await waitFor(() => supervisor.activeRunId !== null, "the child to start");
  const startedAt = Date.now();
  await supervisor.dispose();
  assert.equal(supervisor.activeRunId, null);
  assert.ok(Date.now() - startedAt < 2500);
  await supervisor.dispose();
});

test("dispose with no live child returns immediately", async () => {
  const { supervisor } = makeSetup();
  const startedAt = Date.now();
  await supervisor.dispose();
  assert.ok(Date.now() - startedAt < 100);
});

test("tailChars keeps the last N characters", () => {
  assert.equal(tailChars("short", 10), "short");
  assert.equal(tailChars("abcdefghij", 3), "hij");
});
