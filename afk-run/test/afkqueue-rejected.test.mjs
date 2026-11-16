/**
 * a rejected or errored session over empty staging: the retry, the no-progress breaker, the cleanup-path refusal and the quiet sweep end
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  BRANCH, fixture, fakeGh, fakeRun,
  agentSession, ERRORED_SESSION, runQ,
} from "./afkqueue-helpers.mjs";

test("#715 a ticket that exhausts its attempts fails alone — the queue moves on and the run ends clean", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 483, title: "a" }] });
    const run = async () => {
      throw new Error("session exploded");
    };
    const { r, out, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.match(err, /retrying the same ticket \(attempt 3 of 3\)/);
    assert.match(err, /on #483 — it stays open; the queue moves on/);
    assert.doesNotMatch(out, /made no progress/);
  } finally {
    h.cleanup();
  }
});

test("#715 a ticket that exhausts its attempts is not picked again — the next ticket lands and the run ends clean", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 483, title: "a" }, { number: 484, title: "b" }] });
    let calls = 0;
    const run = async () => {
      calls++;
      if (calls <= 3) throw new Error("session exploded");
      h.commitStaging("#484: the work");
    };
    const { r, out, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 1 });
    assert.equal(calls, 4, "three attempts on #483, one on #484, nothing re-picked");
    assert.match(err, /on #483 — it stays open; the queue moves on/);
    assert.doesNotMatch(out, /made no progress/);
  } finally {
    h.cleanup();
  }
});

test("#483 #715 three tickets in a row that exhaust their attempts trip the no-progress breaker", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 483, title: "a" }, { number: 484, title: "b" }, { number: 485, title: "c" }, { number: 486, title: "d" }] });
    const run = async () => {
      throw new Error("session exploded");
    };
    const { r, out, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 1);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 3 }, "each exhausted ticket counts as failed");
    assert.match(err, /AFK run rejected: session exploded/);
    assert.match(err, /retrying the same ticket \(attempt 2 of 3\)/);
    assert.match(out, /stop: 3 sessions in a row made no progress — every ticket in a row exhausted its attempts/);
    assert.doesNotMatch(err, /#486/, "the fourth ticket is never attempted");
    assert.doesNotMatch(err, /merge-blocked bug/, "nothing is stranded, so nothing is filed");
  } finally {
    h.cleanup();
  }
});

test("#561 a rejected run whose cleanup boundary the gate refuses files the merge-blocked bug with the gate's kind, the rejection kept as the trigger", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "the work" }] });
    const run = async () => {
      h.commitStagingAt("test/templategolden.test.mjs", "#260: the work");
      throw new Error("Agent idle for 600 seconds — no output received");
    };
    const { r, out, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 1, "a rejected run whose cleanup refused still ends the invocation non-zero");
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.match(err, /AFK run rejected: Agent idle for 600 seconds/);
    assert.match(err, /this session's own commits touch the refused path\(s\): test\/templategolden\.test\.mjs — evidence, not blame/, "the fixture proves the refused path is the session's own commit");
    assert.match(out, /stop: sync refused \(capability\) — this session's commits cannot land/, "#699: its own doing stops through the refusal budget");
    assert.match(out, /stranded 1 · bug #400 filed/, "the exit hook files the merge-blocked bug — never a silent strand");
    assert.equal(gh.creates.length, 1, "exactly one merge-blocked bug");
    assert.match(gh.creates[0].title, /AFK cannot merge afk\/staging to main — capability/, "the title names the gate, not unknown");
    assert.ok(gh.creates[0].labels.includes("ready-for-human"), "an image-pin refusal is the human's edit, never a session's");
    assert.match(gh.creates[0].body, /classified reason: capability/);
    assert.doesNotMatch(gh.creates[0].body, /classified reason: unknown/, "the gate kind replaces the unknown classification");
    assert.match(gh.creates[0].body, /trigger: run rejected: Agent idle for 600 seconds/, "the rejection stays readable as the trigger");
    assert.notEqual(h.rev(BRANCH), null, "the commits stay on staging for the next invocation");
  } finally {
    h.cleanup();
  }
});

test("#483 an errored final turn over an empty staging branch fails through the cleanup path, never a refusal", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 483, title: "a" }] });
    const run = fakeRun(h, [() => {}], [], { iterations: [{ sessionId: "s1" }] });
    const { r, err } = await runQ(h, { gh, run, agent: agentSession(ERRORED_SESSION) });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.match(err, /final model turn errored \(model exploded\)/);
    assert.doesNotMatch(err, /refused/, "an empty boundary is nothing-to-sync, never a refusal");
  } finally {
    h.cleanup();
  }
});

test("#483 drained-queue repair: a tracker query failure ends the sweep quietly and the invocation still ends normally", async () => {
  const h = fixture();
  try {
    let listCalls = 0;
    const flaky = async (args) => {
      if (args[0] === "issue" && args[1] === "list" && ++listCalls > 3) throw new Error("gh: flake");
      return fakeGh({ issues: [{ number: 260, title: "a" }] })(args);
    };
    const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)]);
    const { r, out, err } = await runQ(h, { gh: flaky, run });
    assert.equal(r.exitCode, 0);
    assert.match(err, /could not query the tracker \(gh: flake\) — the invocation ends normally/);
    assert.match(out, /stop: no unblocked, untried ticket/);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
  } finally {
    h.cleanup();
  }
});

function silentSession(h) {
  const snapshot = {
    ok: true,
    agentFound: true,
    agentPids: [11],
    active: true,
    processes: [
      { pid: 11, ppid: 1, role: "agent", state: "S", cmd: "pi -p --mode json", cpuMsDelta: 0, writeBytesDelta: 0, fdFiles: [] },
      { pid: 12, ppid: 11, role: "descendant", state: "S", cmd: "bash -c npm run verify", cpuMsDelta: 40, writeBytesDelta: 0, fdFiles: [] },
    ],
    fdFiles: [],
    newestFiles: [],
    errors: [],
  };
  return {
    sandbox: {
      tag: "fake",
      create: () => ({
        worktreePath: h.dir,
        exec(command, options = {}) {
          if (command.includes("watchdog-sample.mjs")) return Promise.resolve({ exitCode: 0, stdout: `${JSON.stringify(snapshot)}\n`, stderr: "" });
          options.onLine?.("a line");
          return new Promise(() => {});
        },
        close: () => Promise.resolve(),
      }),
    },
    run: async ({ sandbox: provider }) => {
      const handle = provider.create({});
      void handle.exec("agent", { onLine: () => {} });
      await handle.close();
      throw new Error("Agent idle for 600 seconds — no output received");
    },
  };
}

test("#700 a silent session writes the capture artifact and posts the observation, not a diagnosis", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 700, title: "silent" }] });
    const { sandbox, run } = silentSession(h);
    const { r, err } = await runQ(h, { gh, run, sandbox, sessionRetries: 0 });
    assert.equal(r.exitCode, 0, "one silent attempt with no retries leaves the ticket open and the queue drains");
    assert.match(err, /AFK watchdog: #700 went silent/, err);
    assert.doesNotMatch(err, /artifact unwritten/, err);
    const artifacts = readdirSync(join(h.dir, ".sandcastle", "logs")).filter((f) => f.startsWith("watchdog-") && f.endsWith(".json"));
    assert.equal(artifacts.length, 1, `${err}\nALL: ${artifacts.join(", ")}`);
    const record = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "logs", artifacts[0]), "utf8"));
    assert.equal(record.ticket, 700);
    assert.equal(record.reading, "descendant-active");
    assert.equal(record.processTree.processes.length, 2);
    const posted = gh.comments.map((c) => c.body ?? c.comment ?? c).join("\n");
    assert.match(posted, /observation of the silence, not proof/);
    assert.match(posted, /not a timeout recommendation/);
  } finally {
    h.cleanup();
  }
});
