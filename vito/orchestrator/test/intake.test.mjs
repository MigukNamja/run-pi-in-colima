import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { intakeOnce, parkedTickets } from "../src/intake.mjs";
import { stewardClient } from "../src/intake-steward.mjs";
import { initTempRepo } from "./spawn-one-fixture.mjs";

const issue = (number, extra = {}) => ({ number, title: `t${number}`, body: `b${number}`, labels: [{ name: "ready-for-agent" }], ...extra });

function fakeGh({ issues, blockedBy = {} }) {
  return async (args) => {
    if (args[0] === "issue") return JSON.stringify(issues);
    const n = Number(/issues\/(\d+)\//.exec(args[1])[1]);
    return JSON.stringify((blockedBy[n] ?? []).map((b) => ({ number: b, state: "open" })));
  };
}

function fakeSteward(rows = []) {
  const calls = [];
  return { calls, listRuns: async () => rows, startRun: async (body) => (calls.push(body), { id: `r${calls.length}` }) };
}

test("a ready ticket is started through the start-run API with its title and body as the task", async () => {
  const steward = fakeSteward();
  const out = await intakeOnce({ gh: fakeGh({ issues: [issue(7)] }), steward });
  assert.deepEqual(out.started, [{ issue: 7, runId: "r1" }]);
  assert.equal(steward.calls[0].task, "Work GitHub issue #7: t7\n\nb7");
});

test("tickets start in ascending order, umbrellas are never started", async () => {
  const steward = fakeSteward();
  const issues = [issue(9), issue(3, { labels: [{ name: "ready-for-agent" }, { name: "umbrella" }] }), issue(5)];
  const out = await intakeOnce({ gh: fakeGh({ issues }), steward });
  assert.deepEqual(out.started.map((s) => s.issue), [5, 9]);
});

test("an open blocker holds a ticket back and a closed one does not", async () => {
  const steward = fakeSteward();
  const gh = async (args) => {
    if (args[0] === "issue") return JSON.stringify([issue(1), issue(2)]);
    return JSON.stringify(args[1].includes("/1/") ? [{ number: 8, state: "open" }] : [{ number: 9, state: "closed" }]);
  };
  const out = await intakeOnce({ gh, steward });
  assert.deepEqual(out.started.map((s) => s.issue), [2]);
});

test("a parked ticket and a ticket depending on a parked one are skipped with a reason", async () => {
  const steward = fakeSteward();
  const log = [];
  const gh = fakeGh({ issues: [issue(1), issue(2), issue(3)], blockedBy: { 2: [1] } });
  const out = await intakeOnce({ gh, steward, parked: new Set([1]), log: (l) => log.push(l) });
  assert.deepEqual(out.started.map((s) => s.issue), [3]);
  assert.deepEqual(log, ["#1 skipped — parked", "#2 skipped — depends on parked #1"]);
});

test("at most N runs are live: occupied slots count, waiting and review release theirs", async () => {
  const rows = [{ status: "running" }, { status: "queued" }, { status: "waiting" }, { status: "review" }, { status: "done" }];
  const steward = fakeSteward(rows);
  const out = await intakeOnce({ gh: fakeGh({ issues: [issue(1), issue(2), issue(3)] }), steward, max: 3 });
  assert.deepEqual(out.started.map((s) => s.issue), [1]);
  const full = await intakeOnce({ gh: fakeGh({ issues: [issue(2)] }), steward: fakeSteward(rows), max: 2 });
  assert.equal(full.reason, "no free slot");
});

test("a ticket already started is not started twice across passes", async () => {
  const steward = fakeSteward();
  const started = new Map();
  const gh = fakeGh({ issues: [issue(4)] });
  await intakeOnce({ gh, steward, started });
  const again = await intakeOnce({ gh, steward, started });
  assert.equal(steward.calls.length, 1);
  assert.equal(again.reason, "no unblocked ticket");
});

test("parkedTickets lists an unlanded afk/parked ref and ignores a landed one", () => {
  const repo = initTempRepo();
  const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" }).trim();
  const head = git("rev-parse", "HEAD");
  git("branch", "afk/parked/11", head);
  git("-c", "user.name=a", "-c", "user.email=a@example.invalid", "commit", "--allow-empty", "-qm", "ahead");
  git("checkout", "-q", "-b", "side");
  git("-c", "user.name=a", "-c", "user.email=a@example.invalid", "commit", "--allow-empty", "-qm", "unlanded");
  git("branch", "afk/parked/12");
  git("checkout", "-q", "-");
  assert.deepEqual([...parkedTickets(repo)], [12]);
});

test("the steward client sends the host token, fetches the run token and posts the task", async () => {
  const seen = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ url: req.url, method: req.method, host: req.headers["x-vito-host-token"], token: req.headers["x-vito-token"], body });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(req.url === "/api/vito/token" ? { token: "T" } : req.method === "POST" ? { id: "r9" } : []));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const file = join(mkdtempSync(join(tmpdir(), "vito-intake-")), "tok");
  writeFileSync(file, "H\n");
  try {
    const client = stewardClient({ baseUrl: `http://127.0.0.1:${server.address().port}`, hostTokenFile: file });
    assert.deepEqual(await client.listRuns(), []);
    assert.deepEqual(await client.startRun({ task: "x" }), { id: "r9" });
    const post = seen.at(-1);
    assert.deepEqual([post.method, post.host, post.token, post.body], ["POST", "H", "T", '{"task":"x"}']);
    assert.ok(seen.every((s) => s.host === "H"));
  } finally {
    server.close();
  }
});
