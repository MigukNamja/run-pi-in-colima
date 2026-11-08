import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { classifyLine, createProbes, parseDuration, watchStream } from "../spike/observe-probe.mjs";

const PROBE = resolve(import.meta.dirname, "..", "spike", "observe-probe.mjs");
const SECRET = "TOPSECRET-PROMPT-CONTENT-SPIKE-474";

function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), "vito-observe-spike-"));
  mkdirSync(join(root, ".sandcastle", "logs"), { recursive: true });
  mkdirSync(join(root, ".sandcastle", "pi-sessions"), { recursive: true });
  mkdirSync(join(root, ".sandcastle", "worktrees", "wt-a"), { recursive: true });
  return root;
}

function writeLock(root, { ageMs = 0, started = "2026-11-08T18:00:00.000Z", pid = 42 } = {}) {
  const lockDir = join(root, ".sandcastle", "afk.lock");
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(
    join(lockDir, "holder.json"),
    `${JSON.stringify({ hostname: "mac-host", started, head: "a".repeat(40), pid })}\n`,
  );
  const t = new Date(Date.now() - ageMs);
  utimesSync(lockDir, t, t);
  return lockDir;
}

function writeSandboxId(root, id) {
  writeFileSync(join(root, ".sandcastle", "sandbox-id"), `${id}\n`);
}

function fakeDocker(states) {
  return (args) => {
    if (args[0] === "inspect") {
      const st = states.get(args[3]);
      if (!st) return { status: 1, stdout: "", stderr: "no such container" };
      return { status: 0, stdout: `${st === "running" ? "true" : "false"}\t${st}\n` };
    }
    if (args[0] === "ps") {
      const names = [...states.entries()].filter(([, v]) => v === "running").map(([k]) => `sandcastle-${k}`);
      return { status: 0, stdout: `${names.join("\n")}\n` };
    }
    return { status: 0, stdout: "" };
  };
}

const noDocker = () => ({ status: null, stdout: "", stderr: "", error: { code: "ENOENT" } });

function fakePs(lines) {
  return () => ({ status: 0, stdout: `${lines.join("\n")}\n` });
}

const emptyPs = () => ({ status: 0, stdout: "" });

function launcherLine(pid) {
  return `${pid} 0:05.00 npx tsx .sandcastle/tui.mts spike-observe`;
}

function discoverWith(root, { docker = fakeDocker(new Map()), ps = emptyPs, staleMs } = {}) {
  return createProbes({ root, dockerRunner: docker, psRunner: ps, staleMs }).discover();
}

test("AFK discovery: a fresh lock heartbeat is a live invocation", () => {
  const root = makeRoot();
  try {
    writeLock(root, { ageMs: 0 });
    writeFileSync(join(root, ".sandcastle", "logs", "main-sandcastle-1.log"), "iteration line\n");
    const { instances, context } = discoverWith(root, { docker: noDocker });
    const afk = instances.filter((i) => i.kind === "afk");
    assert.equal(afk.length, 1);
    assert.equal(afk[0].live, true);
    assert.equal(afk[0].liveness, "live");
    assert.equal(afk[0].status, "running");
    assert.equal(afk[0].branch, "afk/staging");
    assert.equal(afk[0].ticket, null);
    assert.match(afk[0].session ?? "", /main-sandcastle-1\.log$/);
    assert.ok(afk[0].holderAgeMs < 30_000);
    assert.equal(context.dockerAvailable, false);
    assert.ok(context.notes.some((n) => n.includes("docker CLI unavailable")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("AFK discovery: a lock past the stale window is not live — crashed, never trusted by pid", () => {
  const root = makeRoot();
  try {
    writeLock(root, { ageMs: 60_000, pid: 999999 });
    const { instances } = discoverWith(root);
    const afk = instances.find((i) => i.kind === "afk");
    assert.equal(afk.live, false);
    assert.equal(afk.liveness, "stale-lock");
    assert.equal(afk.status, "failed");
    assert.equal(afk.holderPid, 999999);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("AFK discovery: a stale-note names the ended invocation after a takeover", () => {
  const root = makeRoot();
  try {
    writeFileSync(
      join(root, ".sandcastle", "afk.lock.stale-note.json"),
      `${JSON.stringify({ takenOverAt: "2026-11-08T19:00:00.000Z", previousHolder: { hostname: "mac-host", started: "2026-11-08T18:00:00.000Z", head: "", pid: 7 } })}\n`,
    );
    const { instances } = discoverWith(root);
    const ended = instances.find((i) => i.liveness === "ended-takeover");
    assert.ok(ended, "the stale-note instance is listed");
    assert.equal(ended.live, false);
    assert.equal(ended.startedAt, "2026-11-08T18:00:00.000Z");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("TUI discovery: sandbox-id + running container + launcher process is live", () => {
  const root = makeRoot();
  try {
    writeSandboxId(root, "a1b2c3d4e5f6");
    writeFileSync(join(root, ".sandcastle", "pi-sessions", "s1.jsonl"), `{"type":"session","id":"x"}\n`);
    const { instances } = discoverWith(root, { docker: fakeDocker(new Map([["a1b2c3d4e5f6", "running"]])), ps: fakePs([launcherLine(111)]) });
    const tui = instances.find((i) => i.kind === "tui");
    assert.equal(tui.live, true);
    assert.equal(tui.liveness, "live");
    assert.equal(tui.container.id, "a1b2c3d4e5f6");
    assert.equal(tui.status, "running");
    assert.match(tui.session ?? "", /s1\.jsonl$/);
    assert.equal(tui.concurrency, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("TUI discovery: container running with the launcher process gone is an orphaned container", () => {
  const root = makeRoot();
  try {
    writeSandboxId(root, "a1b2c3d4e5f6");
    const { instances } = discoverWith(root, { docker: fakeDocker(new Map([["a1b2c3d4e5f6", "running"]])), ps: fakePs([]) });
    const tui = instances.find((i) => i.kind === "tui");
    assert.equal(tui.live, true);
    assert.equal(tui.liveness, "orphaned-container");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("TUI discovery: container exited vs removed are distinct negatives, both not live", () => {
  const root = makeRoot();
  try {
    writeSandboxId(root, "a1b2c3d4e5f6");
    const exited = discoverWith(root, { docker: fakeDocker(new Map([["a1b2c3d4e5f6", "exited"]])), ps: fakePs([launcherLine(111)]) });
    assert.equal(exited.instances.find((i) => i.kind === "tui").liveness, "container-exited");
    assert.equal(exited.instances.find((i) => i.kind === "tui").live, false);
    const removed = discoverWith(root, { docker: fakeDocker(new Map()), ps: fakePs([]) });
    assert.equal(removed.instances.find((i) => i.kind === "tui").liveness, "container-removed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("TUI discovery: without docker the container fact is undecidable (live null)", () => {
  const root = makeRoot();
  try {
    writeSandboxId(root, "a1b2c3d4e5f6");
    const { instances } = discoverWith(root, { docker: noDocker, ps: fakePs([launcherLine(111)]) });
    const tui = instances.find((i) => i.kind === "tui");
    assert.equal(tui.live, null);
    assert.equal(tui.liveness, "unknown-docker");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("TUI discovery: two concurrent launcher processes trip the singular-sandbox-id ambiguity", () => {
  const root = makeRoot();
  try {
    writeSandboxId(root, "a1b2c3d4e5f6");
    const { instances, context } = discoverWith(root, {
      docker: fakeDocker(new Map([["a1b2c3d4e5f6", "running"]])),
      ps: fakePs([launcherLine(111), launcherLine(222)]),
    });
    const tui = instances.find((i) => i.kind === "tui");
    assert.equal(tui.concurrency.ambiguous, true);
    assert.equal(tui.concurrency.launcherProcesses, 2);
    assert.ok(context.notes.some((n) => n.includes("undercounts concurrent TUI runs")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Discovery context: running sandcastle-* containers are counted but unattributable — the Q1 blocker", () => {
  const root = makeRoot();
  try {
    const { context } = discoverWith(root, { docker: fakeDocker(new Map([["f00d", "running"]])) });
    assert.deepEqual(context.unattributedSandcastleContainers, ["sandcastle-f00d"]);
    assert.ok(context.notes.some((n) => n.includes("attribution unknown")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("vito-spawn discovery: the orchestrator's own records carry real identity, task text redacted to a byte count", () => {
  const root = makeRoot();
  try {
    const runDir = join(root, "vito", "orchestrator", ".runs", "20261108-120000-abcd");
    mkdirSync(runDir, { recursive: true });
    writeFileSync(
      join(runDir, "record.json"),
      `${JSON.stringify({ id: "20261108-120000-abcd", status: "running", task: `${SECRET} do the thing`, branch: "vito/20261108-120000-abcd", worktree: ".sandcastle/worktrees/vito-20261108-120000-abcd", container: { name: "vito-20261108-120000-abcd" }, createdAt: "2026-11-08T12:00:00.000Z" })}\n`,
    );
    const { instances } = discoverWith(root);
    const vito = instances.find((i) => i.kind === "vito-spawn");
    assert.equal(vito.live, true);
    assert.equal(vito.status, "running");
    assert.ok(vito.taskBytes > 0);
    assert.ok(!JSON.stringify(instances).includes(SECRET), "task text must never appear in the observation payload");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("classifyLine: AFK markers map to kinds with the issue number only; jsonl lines expose type only", () => {
  assert.equal(classifyLine("AFK▶ #474 Some title").kind, "marker:pick");
  assert.equal(classifyLine("AFK▶ #474 Some title").issue, 474);
  assert.equal(classifyLine("AFK⏸ #474 blocked").kind, "marker:blocked");
  assert.equal(classifyLine("AFK✘ #474 failed").kind, "marker:failed");
  assert.equal(classifyLine("AFK✔ #474 closed").kind, "marker:closed");
  assert.equal(classifyLine(`{"type":"message","content":"${SECRET}"}`).type, "message");
  assert.equal(classifyLine(`{"type":"message","content":"${SECRET}"}`).kind, "type:message");
  assert.equal(classifyLine("plain prose line").kind, "line");
  assert.equal(classifyLine("   \n"), null);
});

test("watchStream: replays complete lines from start, holds a torn final line, redacts content", async () => {
  const root = makeRoot();
  try {
    const file = join(root, ".sandcastle", "pi-sessions", "s.jsonl");
    writeFileSync(file, `{"type":"session","id":"x"}\n{"type":"mess`);
    const events = [];
    const run = watchStream({ file, from: "start", intervalMs: 40, forMs: 300, sink: (ev) => events.push(ev) });
    appendFileSync(file, `age","content":"${SECRET}"}\nAFK▶ #474 title\nplain\n`);
    const state = await run;
    assert.deepEqual(
      events.map((e) => e.kind),
      ["type:session", "type:message", "marker:pick", "line"],
    );
    assert.equal(events[1].issue, null);
    assert.equal(events[2].issue, 474);
    assert.equal(state.events, 4);
    assert.ok(!JSON.stringify(events).includes(SECRET), "no event may carry line content");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("watchStream: truncation mid-watch emits one gap with the lost byte count and continues at 0", async () => {
  const root = makeRoot();
  try {
    const file = join(root, ".sandcastle", "logs", "afk.log");
    writeFileSync(file, "line-one\nline-two\nline-three\n");
    const events = [];
    const run = watchStream({ file, from: "start", intervalMs: 40, forMs: 400, sink: (ev) => events.push(ev) });
    await new Promise((r) => setTimeout(r, 120));
    truncateSync(file, 9);
    appendFileSync(file, "fresh\n");
    const state = await run;
    const gap = events.find((e) => e.kind === "gap");
    assert.ok(gap, "a gap marker must appear");
    assert.equal(gap.gap, "truncated");
    assert.equal(gap.lostBytes, 14);
    const gapIdx = events.indexOf(gap);
    assert.deepEqual(
      events.slice(gapIdx + 1).filter((e) => e.kind === "line").map((e) => e.bytes),
      [9, 6],
      "post-gap the watcher re-reads from 0 and follows new appends",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("watchStream: rotation (rename + recreate) emits a rotated gap and follows the new file", async () => {
  const root = makeRoot();
  try {
    const file = join(root, ".sandcastle", "logs", "afk.log");
    writeFileSync(file, "old-run\n");
    const events = [];
    const run = watchStream({ file, from: "start", intervalMs: 40, forMs: 400, sink: (ev) => events.push(ev) });
    await new Promise((r) => setTimeout(r, 120));
    renameSync(file, `${file}.1`);
    writeFileSync(file, "new-run\n");
    await run;
    const gap = events.find((e) => e.kind === "gap");
    assert.ok(gap, "rotation must be marked");
    assert.equal(gap.gap, "rotated");
    assert.ok(events.some((e) => e.kind === "line"), "the new file's lines are read");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("watchStream: resuming at the printed offset re-reads nothing and misses nothing", async () => {
  const root = makeRoot();
  try {
    const file = join(root, ".sandcastle", "logs", "main-sandcastle-1.log");
    writeFileSync(file, "a\nb\n");
    const first = [];
    const firstState = await watchStream({ file, from: "start", intervalMs: 40, forMs: 150, sink: (ev) => first.push(ev) });
    assert.equal(firstState.offset, 4);
    appendFileSync(file, "c\nd\n");
    const second = [];
    const secondState = await watchStream({ file, from: firstState.offset, intervalMs: 40, forMs: 150, sink: (ev) => second.push(ev) });
    assert.deepEqual(
      second.filter((e) => e.kind === "line").map((e) => e.bytes),
      [2, 2],
    );
    assert.equal(secondState.offset, 8);
    assert.equal(secondState.seq, 2);
    assert.ok(
      second.filter((e) => e.kind === "line").every((e) => e.offset > firstState.offset),
      "a resumed watch reads only bytes past the resume offset",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("watchStream: the AFK liveness poll ends the watch when the lock disappears", async () => {
  const root = makeRoot();
  try {
    const lockDir = writeLock(root, { ageMs: 0 });
    const probes = createProbes({ root, dockerRunner: noDocker, psRunner: emptyPs });
    const file = join(root, ".sandcastle", "logs", "main-sandcastle-1.log");
    writeFileSync(file, "work\n");
    const events = [];
    const run = watchStream({
      file,
      from: "start",
      intervalMs: 50,
      forMs: 5_000,
      poll: probes.afkLivenessPoll(),
      sink: (ev) => events.push(ev),
    });
    await new Promise((r) => setTimeout(r, 150));
    rmSync(lockDir, { recursive: true, force: true });
    const state = await run;
    assert.ok(events.some((e) => e.kind === "ended"), "the watch must end with an ended event");
    assert.ok(state.wallMs < 5_000, "the watch exited before the --for bound");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("watchStream: an observer attached at eof mid-run sees only new lines and measures attach latency", async () => {
  const root = makeRoot();
  try {
    const file = join(root, ".sandcastle", "logs", "main-sandcastle-2.log");
    writeFileSync(file, "earlier-run-content\n");
    const events = [];
    const run = watchStream({ file, from: "eof", intervalMs: 40, forMs: 400, sink: (ev) => events.push(ev) });
    await new Promise((r) => setTimeout(r, 100));
    appendFileSync(file, "later\n");
    const state = await run;
    assert.deepEqual(
      events.filter((e) => e.kind === "line").map((e) => e.bytes),
      [6],
    );
    assert.ok(state.attachLatencyMs !== null && state.attachLatencyMs < 400);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("measure smoke: the transport counters are populated over a short window", async () => {
  const root = makeRoot();
  try {
    const file = join(root, ".sandcastle", "logs", "measure.log");
    writeFileSync(file, "x\n");
    const state = await watchStream({ file, from: "start", intervalMs: 50, forMs: 300, sink: () => {} });
    assert.ok(state.wakeups >= 3, `expected several poll wakeups, got ${state.wakeups}`);
    assert.ok(state.wallMs >= 250);
    assert.equal(state.events, 1);
    assert.equal(state.bytes, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("parseDuration: 30s 2m 1500ms and bare seconds; garbage is null", () => {
  assert.equal(parseDuration("30s"), 30_000);
  assert.equal(parseDuration("2m"), 120_000);
  assert.equal(parseDuration("1500ms"), 1_500);
  assert.equal(parseDuration("90"), 90_000);
  assert.equal(parseDuration("later"), null);
});

test("CLI: list runs against a fixture root and never leaks session content", () => {
  const root = makeRoot();
  try {
    writeLock(root, { ageMs: 0 });
    writeFileSync(join(root, ".sandcastle", "pi-sessions", "s.jsonl"), `${SECRET}\n`);
    writeSandboxId(root, "a1b2c3d4e5f6");
    const res = spawnSync(process.execPath, [PROBE, "list", "--root", root], { encoding: "utf8", timeout: 15_000 });
    assert.equal(res.status, 0, `list failed: ${res.stderr}`);
    assert.match(res.stdout, /^afk /m);
    assert.match(res.stdout, /liveness=live/);
    assert.match(res.stdout, /docker CLI unavailable/);
    assert.ok(!res.stdout.includes(SECRET), "list output must be structural only");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI: watch over a file emits structural events and a state line, content redacted", () => {
  const root = makeRoot();
  try {
    const file = join(root, ".sandcastle", "logs", "cli.log");
    writeFileSync(file, "AFK▶ #474 the tracker title\n");
    const res = spawnSync(
      process.execPath,
      [PROBE, "watch", "afk-x", "--file", file, "--for", "1s", "--interval", "100ms", "--from", "start", "--root", root],
      { encoding: "utf8", timeout: 20_000 },
    );
    assert.equal(res.status, 0, `watch failed: ${res.stderr}`);
    assert.match(res.stdout, /evt seq=1 kind=marker:pick issue=474/);
    assert.match(res.stdout, /state file=/);
    assert.ok(!res.stdout.includes("the tracker title"), "marker titles must not be echoed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI: unknown flags and unknown commands refuse with usage", () => {
  const bad = spawnSync(process.execPath, [PROBE, "list", "--nope"], { encoding: "utf8", timeout: 15_000 });
  assert.equal(bad.status, 2);
  const nocmd = spawnSync(process.execPath, [PROBE], { encoding: "utf8", timeout: 15_000 });
  assert.equal(nocmd.status, 2);
  assert.match(nocmd.stderr, /usage:/);
});
