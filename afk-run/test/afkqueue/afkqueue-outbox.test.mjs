/**
 * the outbox note contract: posted on landing and on skip, consumed, preserved on gh failure, cleared when stale, never a gh comment order
 */
import { renderedEntryPath } from "../../../harness/lib/renderedentry.mjs";
import { STOCK_CLI_SKIP } from "../../../harness/lib/stockcli.mjs";
import { queueSource } from "./queuesource.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { postAgentNote } from "../../src/afkq/afkq-gh.mjs";
import { clearOutboxFor } from "../../src/afkq/afkq-session.mjs";
import {
  buildTicketPrompt, ROOT, fixture, writeNote,
  noteAt, fakeGh, fakeRun, runQ,
} from "./afkqueue-helpers.mjs";

test("#356 outbox: the agent's note is posted as the ticket comment and the entry is consumed", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "the work" }] });
    const prompts = [];
    const run = fakeRun(h, [
      () => {
        writeNote(h, 260, "**What was done** — the change.\n\n**How to verify** — `npm test`.\n");
        h.commitStaging("#260: the ticket work");
      },
    ], prompts);
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(gh.comments, [{ number: 260, body: "**What was done** — the change.\n\n**How to verify** — `npm test`." }]);
    assert.equal(existsSync(noteAt(h, 260)), false, "a posted note is consumed — it never lingers to post twice");
    assert.match(prompts[0], /\/home\/agent\/outbox\/<n>\.md/, "the prompt names the outbox path the note is written to");
    assert.match(prompts[0], /`gh` has no credential inside this sandbox/, "and says why gh is unusable there");
    assert.match(prompts[0], /needs a package that is not installed, stop: comment on the ticket naming the package/, "and tells the agent to stop and name a missing package");
    assert.match(prompts[0], /Never install it and never edit the manifest or lockfile/, "and forbids installing it");
  } finally {
    h.cleanup();
  }
});

test("#356 outbox: a blocked session's note still reaches the tracker — the skip path posts it without a sync or a close", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 300, title: "needs a human decision" }] });
    const run = fakeRun(h, [() => writeNote(h, 300, "Blocked: needs an owner decision on the custody model.")], []);
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 0, skipped: 1, absorbed: 0, failed: 0, escalated: 1 });
    assert.deepEqual(gh.comments[0], { number: 300, body: "Blocked: needs an owner decision on the custody model." }, "the blocked explanation is the one signal a stranded agent had lost");
    assert.equal(gh.comments.length, 2, "the note, then the one handoff comment");
    assert.equal(gh.closes.length, 0, "posting the note never closes the ticket");
    assert.equal(h.rev("main"), h.rev("HEAD"), "main never moved");
  } finally {
    h.cleanup();
  }
});

test("#356 outbox: no note means no comment, and a gh failure keeps the note for the next pick", async () => {
  const h = fixture();
  try {
    const quiet = fakeGh({ issues: [{ number: 260, title: "silent agent" }] });
    const silent = fakeRun(h, [() => h.commitStaging("#260: work without a note")], []);
    const first = await runQ(h, { gh: quiet, run: silent });
    assert.equal(first.r.exitCode, 0, first.err);
    assert.deepEqual(quiet.comments, [], "an absent note posts nothing — never an empty comment");

    const failing = fakeGh({ issues: [{ number: 261, title: "lost the comment" }], failComment: [261] });
    const run = fakeRun(h, [
      () => {
        writeNote(h, 261, "the evidence");
        h.commitStaging("#261: work with a failing comment call");
      },
    ], []);
    const second = await runQ(h, { gh: failing, run });
    assert.equal(second.r.exitCode, 0, second.err);
    assert.match(second.err, /posting the agent's note for #261 failed/);
    assert.equal(readFileSync(noteAt(h, 261), "utf8"), "the evidence", "a failed post leaves the note in place — the evidence is never silently dropped");
  } finally {
    h.cleanup();
  }
});

test("#1876 outbox: a note that posts but cannot be removed reports the removal, not the post", { skip: process.getuid?.() === 0 ? "permission bits do not deny root an unlink" : false }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "afkq-outbox-"));
  const lines = [];
  const comments = [];
  const gh = async (args) => {
    comments.push(args);
    return "";
  };
  const errOut = { write: (s) => lines.push(s) };
  const post = () => postAgentNote({ gh, outboxDir: dir, number: 262, errOut });
  writeFileSync(join(dir, "262.md"), "the evidence");

  let posted;
  chmodSync(dir, 0o555);
  try {
    posted = await post();
  } finally {
    chmodSync(dir, 0o755);
  }
  try {
    assert.equal(posted, true, "the note reached the tracker, so the caller hears that it posted");
    assert.equal(comments.length, 1);
    assert.match(lines.join(""), /the agent's note for #262 posted but could not be removed from .*262\.md/);
    assert.doesNotMatch(lines.join(""), /posting the agent's note for #262 failed/, "a failed removal is never reported as a failed post");
    assert.match(lines.join(""), /the ticket can carry the note twice/, "and names the duplicate a later guard in the same run can post");

    lines.length = 0;
    assert.equal(await post(), true, "no clear happened between the two posts, so the leftover posts again");
    assert.equal(comments.length, 2, "the duplicate the warning names is real — guardRun posts, then blockedSkip posts the same note");

    lines.length = 0;
    clearOutboxFor({ mode: "ticket", pick: { issue: { number: 262 } } }, dir);
    assert.equal(existsSync(join(dir, "262.md")), false, "a later pick clears the leftover before its session runs");
    assert.equal(await post(), false);
    assert.equal(comments.length, 2, "so across picks the leftover adds no comment of its own");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#356 outbox: a stale note from an earlier session is cleared before the run, so only the current note posts", async () => {
  const h = fixture();
  try {
    writeNote(h, 260, "STALE — an earlier session's note");
    const gh = fakeGh({ issues: [{ number: 260, title: "fresh session" }] });
    const run = fakeRun(h, [
      () => {
        writeNote(h, 260, "fresh note");
        h.commitStaging("#260: the ticket work");
      },
    ], []);
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(gh.comments.map((c) => c.body), ["fresh note"]);
  } finally {
    h.cleanup();
  }
});

test("#356 outbox: the ticket prompt and the queue-loop rules carry the same note contract, and no longer order a gh comment", () => {
  const p = buildTicketPrompt({ issue: { number: 356, title: "the comment is back", body: "b" } });
  assert.match(p, /write the what-was-done\/how-to-verify note to `\/home\/agent\/outbox\/<n>\.md`/);
  assert.doesNotMatch(p, /gh issue comment <n>/, "the prompt must not order a call the sandbox cannot make");
  assert.doesNotMatch(p, /gh issue view/, "nor a read the sandbox cannot make");
  const template = readFileSync(join(ROOT, ".sandcastle", "prompt.md"), "utf8");
  assert.match(template, /\/home\/agent\/outbox\/<number>\.md/);
  assert.doesNotMatch(template, /gh issue comment <number>/, "the appended template body carries the same contract");
  assert.doesNotMatch(template, /gh issue view/, "the mid-run re-read is gone from the template too");
  assert.match(template, /Never run `gh` inside the sandbox/, "the template names the constraint explicitly");
});

test("#356 wiring: main.mts mounts the outbox and the queue loop owns the posting", { skip: STOCK_CLI_SKIP }, () => {
  const main = readFileSync(renderedEntryPath("main.mts"), "utf8");
  assert.match(main, /hostPath: "\.sandcastle\/outbox", sandboxPath: "\/home\/agent\/outbox"/, "the outbox is a rw bind mount");
  const queue = queueSource();
  assert.match(queue, /ghToken: AFK_GH_TOKEN|ghToken = ""/, "the host-side token remains the only credential");
  assert.match(queue, /await gh\(\[\"issue\", \"comment\", String\(number\), \"--body\", note\]\)/, "the launcher posts the note host-side");
});
