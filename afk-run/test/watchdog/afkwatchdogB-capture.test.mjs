import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { evidenceFor, isWatchdogKill, streamWatch, writeWatchdogArtifact } from "../../src/watchdogevidence.mjs";
import { scrubSecrets } from "../../src/watchdogreport.mjs";
import { sampleFromHandle, watchdogSandbox } from "../../src/watchdogcapture.mjs";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

const REJECTED = { message: "no output received" };
const GITHUB_TOKEN = ["ghp_", "b".repeat(36)].join("");

function scratch() {
  return mkdtempSync(join(tmpdir(), "afkwatchdogB-capture-"));
}

test("the sampler command line quotes the worktree path as one word the shell cannot split", async () => {
  const root = scratch();
  try {
    const spaced = join(root, "my tree");
    mkdirSync(spaced);
    const calls = [];
    const handle = {
      worktreePath: spaced,
      exec(command) {
        calls.push(command);
        return Promise.resolve({ exitCode: 0, stdout: `${JSON.stringify({ ok: true, seen: command })}\n` });
      },
    };
    const parsed = await sampleFromHandle({ handle });
    const command = calls[0];
    assert.equal(parsed.ok, true);
    assert.match(command, /^node '/);
    assert.equal(command.split("'").length % 2, 1, "the command is built from quoted words, not spliced text");
    assert.equal(parsed.seen, command, "the sampler reports the command line the handle actually ran");
    const escaped = spaced.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    assert.equal(command.split(` --worktree '${escaped}' --sample-ms `).length, 2, "the worktree path is quoted as the whole word sampleFromHandle built for it");
    assert.equal(command.startsWith(`node '${join(spaced, ".sandcastle", "watchdog-sample.mjs")}'`), true, "the sampler's own path is quoted too, so a space in the tree does not split it into two words");
    assert.equal(command.endsWith("--sample-ms 1200"), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a path with a single quote in it survives the shell the sampler command line goes through", () => {
  const root = scratch();
  try {
    const script = join(root, "s.mjs");
    const target = join(root, "a 'b' c");
    writeFileSync(script, "process.stdout.write(process.argv[2])\n");
    const quoted = [script, target].map((word) => `'${word.replace(/'/g, `'\\''`)}'`).join(" ");
    const out = execFileSync("/bin/sh", ["-c", `node ${quoted}`], { encoding: "utf8", timeout: spawnBackstopMs() });
    assert.equal(out, target);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the capture files one artifact per evidence record and names it from that record", () => {
  const root = scratch();
  try {
    const watch = streamWatch({ now: () => 1_000 });
    const evidence = evidenceFor({ watch, rejected: REJECTED, now: () => 61_000, ticket: 700 });
    const rel = writeWatchdogArtifact({ root, evidence, now: () => 2_000 });
    const written = JSON.parse(readFileSync(join(root, rel), "utf8"));
    assert.equal(rel.startsWith(join(".sandcastle", "logs")), true);
    assert.match(rel, /-#700\.json$/);
    assert.equal(written.ticket, 700);
    assert.equal(written.idleTimeoutSecs, 600);
    assert.equal(written.writtenAt, new Date(2_000).toISOString());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the wrapped provider closes exactly once and stamps the watch it was given", async () => {
  const watch = streamWatch({ now: () => 3_000 });
  let closed = 0;
  const provider = {
    tag: "fake",
    create: () => ({
      exec: () => Promise.resolve({ exitCode: 0 }),
      close: () => {
        closed += 1;
        return Promise.resolve();
      },
    }),
  };
  const handle = watchdogSandbox({ provider, watch, sample: async () => ({ ok: true }) }).create({});
  await handle.close();
  assert.equal(closed, 1);
  assert.equal(watch.activeExec(), 0);
  assert.equal(isWatchdogKill(REJECTED), true);
  const evidence = evidenceFor({ watch, rejected: REJECTED, now: () => watch.closedAt });
  assert.equal(evidence.idleSecs, 0);
});

test("the redaction covers the token shapes the note must not carry into the ticket", () => {
  const OPENAI = ["sk-", "c".repeat(24)].join("");
  const PAT = ["github_pat_", "d".repeat(24)].join("");
  const SLACK = ["xoxb-", "e".repeat(16)].join("");
  assert.equal(scrubSecrets(OPENAI), "[redacted]");
  assert.equal(scrubSecrets(PAT), "[redacted]");
  assert.equal(scrubSecrets(SLACK), "[redacted]");
  assert.equal(scrubSecrets(`key ${GITHUB_TOKEN} end`), "key [redacted] end");
});
