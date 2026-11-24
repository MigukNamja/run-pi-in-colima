/**
 * Seam: afk-run/src/sessionrecord.mjs — what a session's own host record says
 * about the run that produced it (#698).
 *
 * The queue must never invent a refusal. These cases pin the three readings:
 * a transcript is read per iteration and an unreadable iteration is skipped
 * rather than thrown; the observed tool calls are evidence ONLY for a silent
 * session's rejection (a transport or auth rejection keeps the observed calls
 * out of the classification); and the blocked sentence names the ticket, the
 * path and the declared set's own filename.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { attemptedCalls, blockedLine, humanOnlyDenialFor, rememberedCall } from "../src/sessionrecord.mjs";

const DECLARED = "bin/lib/slice/tpl/Dockerfile.tpl";
const DENIED = `sh: 1: cannot create /home/agent/workspace/${DECLARED}: Read-only file system\n`;

function fixtureRepo() {
  const dir = mkdtempSync(join(tmpdir(), "sessionrecord-"));
  mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
  mkdirSync(dirname(join(dir, DECLARED)), { recursive: true });
  writeFileSync(join(dir, DECLARED), "FROM node:22-bookworm\n");
  writeFileSync(join(dir, ".github", "scripts", "human-only-paths.json"), `${JSON.stringify({ paths: [{ path: DECLARED, reason: "fixture" }] })}\n`);
  for (const args of [["init", "-q", "-b", "main"], ["config", "user.email", "t@t"], ["config", "user.name", "t"], ["add", "-A", "-f"], ["commit", "-q", "-m", "fixture"]]) {
    const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  }
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function transcript(text) {
  return [
    JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "bash", arguments: { command: `echo x > ${DECLARED}` } }] } }),
    JSON.stringify({ type: "message", message: { role: "toolResult", toolCallId: "c1", toolName: "bash", isError: true, content: [{ type: "text", text }] } }),
  ].join("\n") + "\n";
}

function agentWith(sessions) {
  const read = [];
  return {
    read,
    agent: {
      sessionStorage: {
        readHostSession: async (_root, sessionId) => {
          read.push(sessionId);
          const value = sessions[sessionId];
          if (value instanceof Error) throw value;
          return value;
        },
      },
    },
  };
}

const write = { name: "bash", args: `printf x > ${DECLARED}` };

test("#698: the denial is read from every iteration's transcript, and an unreadable one is skipped", async () => {
  const repo = fixtureRepo();
  try {
    const { agent, read } = agentWith({ s1: new Error("gone"), s2: transcript(DENIED) });
    const denial = await humanOnlyDenialFor({
      agent,
      root: repo.dir,
      runResult: { iterations: [{ sessionId: "s1" }, { sessionId: "s2" }, {}] },
    });
    assert.equal(denial, DECLARED);
    assert.deepEqual(read, ["s1", "s2"], "an iteration with no session id is not read, and a failed read does not end the scan");
  } finally {
    repo.cleanup();
  }
});

test("#698: a tree with no declared set yields no denial instead of throwing at the queue", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sessionrecord-empty-"));
  try {
    const { agent } = agentWith({ s1: transcript(DENIED) });
    assert.equal(await humanOnlyDenialFor({ agent, root: dir, runResult: { iterations: [{ sessionId: "s1" }] } }), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#698: observed calls are evidence only for a silent session's rejection", () => {
  const killed = { message: "the session was idle for 900 seconds with no output received" };
  assert.deepEqual(attemptedCalls({ rejected: killed, attempts: [write] }), [write]);
  assert.deepEqual(attemptedCalls({ rejected: new Error("401 unauthorized"), attempts: [write] }), [], "an auth rejection is not the wall firing");
  assert.deepEqual(attemptedCalls({ rejected: null, attempts: [write] }), []);

  const lastCall = { name: null, args: null };
  const attempts = [];
  rememberedCall({ lastCall, attempts, event: { name: "edit", formattedArgs: `file_path=${DECLARED}` } });
  assert.deepEqual(lastCall, { name: "edit", args: `file_path=${DECLARED}` });
  assert.deepEqual(attempts, [{ name: "edit", args: `file_path=${DECLARED}` }]);
});

test("#698: the blocked sentence names the ticket, the path and the declared set", () => {
  const line = blockedLine({ ticket: 698, denial: DECLARED });
  assert.match(line, /^AFK queue: #698 blocked — a write to the human-only path `bin\/lib\/slice\/tpl\/Dockerfile\.tpl` was refused/);
  assert.match(line, /\.github\/scripts\/human-only-paths\.json\) is mounted read-only/);
  assert.match(line, /The ticket stays open and the queue moves on/);
});
