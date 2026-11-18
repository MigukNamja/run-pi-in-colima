/**
 * the retry's death notice: what the previous attempt was doing rides the next prompt and clears on landing, on skip and on exhaustion
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildRepairPrompt, buildTicketPrompt, fixture, fakeGh,
  runQ,
} from "./afkqueue-helpers.mjs";

const promptTicket = (p) => p.match(/\*\*Ticket #(\d+):/)[1];

test("#671 a retried session's prompt carries what the previous attempt was doing — the watchdog's kill and the last tool call", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 671, title: "the ten-landing sweep" }] });
    const prompts = [];
    const run = async ({ prompt, logging }) => {
      prompts.push(prompt);
      if (prompts.length === 1) {
        assert.equal(logging?.type, "file", "the launcher asks the library for the run log so it can read the stream's tool calls");
        assert.match(logging.path, /\.sandcastle\/logs\/afk-staging\.log$/, "and the path is the one the human log already names");
        logging.onAgentStreamEvent({ type: "toolCall", name: "read", formattedArgs: "FILE.txt" });
        logging.onAgentStreamEvent({ type: "toolCall", name: "bash", formattedArgs: `npm run verify -- --all ${"x".repeat(400)}` });
        logging.onAgentStreamEvent({ type: "text", message: "prose after the call never displaces it" });
        throw new Error("Agent idle for 600 seconds — no output received");
      }
      h.commitStaging("#671: the work, with the sweep in the background");
      return { iterations: [{ sessionId: "s1" }] };
    };
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    assert.equal(prompts.length, 2, "the rejection bought exactly one retry");
    const retry = prompts[1];
    assert.match(retry, /The previous attempt on #671 died before it finished \(attempt 1 of 3, /);
    assert.match(retry, /Agent idle for 600 seconds/);
    assert.match(retry, /silence watchdog/, "the note names the watchdog — a crash would read the same otherwise");
    assert.match(retry, /not a failure of the work/);
    assert.match(retry, /bash\(npm run verify -- --all x+…\)/, "the last tool call and a bounded slice of its arguments reach the retry");
    assert.doesNotMatch(retry, /read\(FILE\.txt\)/, "the last call wins, not the first");
    assert.ok(!retry.includes("x".repeat(200)), "a 4 KB command is capped, never pasted whole into the prompt");
    assert.match(retry, /#670/, "the retried session is pointed at the rule that should have bound the command");
    assert.doesNotMatch(prompts[0], /previous attempt/, "the first attempt has no death notice to read");
  } finally {
    h.cleanup();
  }
});

test("#671 the note is cleared by the retry's own landing — the next ticket's prompt carries no death notice", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 671, title: "first" }, { number: 672, title: "second" }] });
    const prompts = [];
    const run = async ({ prompt }) => {
      prompts.push(prompt);
      if (prompts.length === 1) throw new Error("Agent idle for 600 seconds — no output received");
      h.commitStaging(`#${promptTicket(prompt)}: the ticket work`);
      return { iterations: [{ sessionId: "s1" }] };
    };
    const { r, err } = await runQ(h, { gh, run, maxTickets: 2 });
    assert.equal(r.exitCode, 0, err);
    assert.equal(prompts.length, 3, "671, its retry, then 672");
    assert.match(prompts[1], /previous attempt on #671/);
    assert.doesNotMatch(prompts[2], /previous attempt/);
    assert.doesNotMatch(prompts[2], /silence watchdog/);
  } finally {
    h.cleanup();
  }
});

test("#671 a skipped retry clears the note — a fresh ticket never inherits the last one's death", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 671, title: "first" }, { number: 672, title: "second" }] });
    const prompts = [];
    const run = async ({ prompt }) => {
      prompts.push(prompt);
      if (prompts.length === 1) throw new Error("Agent idle for 600 seconds — no output received");
      if (prompts.length === 2) return { iterations: [{ sessionId: "s1" }] };
      h.commitStaging(`#${promptTicket(prompt)}: the ticket work`);
      return { iterations: [{ sessionId: "s1" }] };
    };
    const { r, err } = await runQ(h, { gh, run, maxTickets: 2 });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 1, skipped: 1, absorbed: 0, failed: 0, escalated: 1 });
    assert.equal(prompts.length, 3);
    assert.match(prompts[1], /previous attempt on #671/);
    assert.doesNotMatch(prompts[2], /previous attempt/);
  } finally {
    h.cleanup();
  }
});

test("#671 an exhausted retry budget clears the note — the ticket is left to the human, not the next prompt", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 671, title: "first" }, { number: 672, title: "second" }] });
    const prompts = [];
    const run = async ({ prompt }) => {
      prompts.push(prompt);
      if (prompts.length <= 2) throw new Error("Agent idle for 600 seconds — no output received");
      h.commitStaging(`#${promptTicket(prompt)}: the ticket work`);
      return { iterations: [{ sessionId: "s1" }] };
    };
    const { r, err } = await runQ(h, { gh, run, maxTickets: 2, sessionRetries: 1 });
    assert.equal(r.exitCode, 0, err);
    assert.match(err, /retrying the same ticket \(attempt 2 of 2\)/);
    assert.match(err, /it stays open; the queue moves on/, "the budget is spent after one retry");
    assert.equal(prompts.length, 3);
    assert.match(prompts[1], /previous attempt on #671 died before it finished \(attempt 1 of 2/);
    assert.doesNotMatch(prompts[2], /previous attempt/);
  } finally {
    h.cleanup();
  }
});

test("#671 the repair prompt can carry the kill too, and ignores a note that belongs to another ticket", () => {
  const note = {
    ticket: 655,
    attempt: 1,
    attempts: 3,
    at: "2026-11-14T18:43:00Z",
    message: "run rejected: Agent idle for 600 seconds — no output received.",
    tool: { name: "bash", args: "npm run verify -- --all" },
  };
  const repair = buildRepairPrompt({ previousAttempt: note });
  assert.match(repair, /previous attempt on #655 died before it finished/);
  assert.match(repair, /silence watchdog/);
  assert.match(repair, /bash\(npm run verify -- --all\)/);
  assert.match(repair, /make the staging branch a fast-forward of main/, "the repair instruction itself is unchanged");
  assert.doesNotMatch(buildRepairPrompt({}), /previous attempt/, "no note, no block");
  assert.doesNotMatch(
    buildTicketPrompt({ issue: { number: 700, title: "another ticket", body: "b" }, previousAttempt: note }),
    /previous attempt/,
    "a note about a different ticket never leaks into this ticket's prompt",
  );
});
