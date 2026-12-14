/**
 * the generated session prompts: the boundary's shape-gate command, the verification ladder, the cut-once staging branch, the runtime bound
 */
import { test, describe, before, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildTicketPrompt, ROOT,
} from "./afkqueue-helpers.mjs";
import { queueModuleNames } from "./queuesource.mjs";

test("#525 the generated ticket prompt carries the boundary's shape-gate command and the verdict-line duty", () => {
  const p = buildTicketPrompt({ issue: { number: 525, title: "the work", body: "the spec body" }, recentCommits: [] });
  assert.match(p, /VERIFY_BASE=\$\(git merge-base main afk\/staging\) VERIFY_HEAD=afk\/staging bash \.github\/scripts\/verify-local\.sh --only health --strict/, "the exact command the boundary will run — strict, so a missing tool fails rather than skips");
  assert.match(p, /keep committing fixes until it exits 0/);
  assert.match(p, /record its verdict \(green, or the finding\) in the outbox note/, "no skip verdict exists under --strict — a did-not-run gate is a failure (#543)");
  assert.match(p, /a red verdict strands the whole branch on `afk\/staging`/);
});

test("#603 the generated ticket prompt states the verification ladder and the cut-once staging branch", () => {
  const p = buildTicketPrompt({ issue: { number: 603, title: "the ladder", body: "b" }, recentCommits: [] });
  assert.match(p, /rung 1 — the ticket's own tests/, "rung 1 names the ticket's own tests");
  assert.match(p, /a change to a surface adds or updates its test/, "the per-ticket test rule is stated in the prompt");
  assert.match(p, /Stated, not enforced: there is no test-file→surface map, so no gate or report line claims it as verified/, "the rule is stated, never enforced — nothing claims it as verified");
  assert.match(p, /rung 2 — `npm run verify`/, "rung 2's exact command is the change-scoped mirror");
  assert.match(p, /the always-run cross-domain contract group \(~37 s measured for three domains plus the contract group\)/, "rung 2's scope and measured cost");
  assert.match(p, /`npm run gate` \(3\.8 s measured\)/, "the gate's exact command and measured cost");
  assert.match(p, /Whole-tree runs \(`--all`, the landing form\) belong to the invocation/, "whole-tree runs are the invocation's job, never a per-ticket step");
  assert.match(p, /The launcher cut `afk\/staging` once, from the main it saw at launch/, "the staging branch is cut once, from the main the launch saw");
  assert.match(p, /a session never re-cuts it and never lands it/, "a session never re-cuts the branch and never lands it");
});

describe("#670 both prompt surfaces bound a command by its runtime, not its shape, and carry the 600s arithmetic", () => {
  let template, p;
  before(() => {
    template = readFileSync(join(ROOT, ".sandcastle", "prompt.md"), "utf8");
    p = buildTicketPrompt({ issue: { number: 670, title: "t", body: "b" }, recentCommits: [] });
  });

  it("states the arithmetic as a budget of silence in the template", () => {
    assert.match(template, /600 s with no line from your stream/, "the template states the arithmetic as a budget of silence");
    assert.match(template, /warnings go to the human console only — you never see them/, "the human-only warning channel is named, so watching for warnings is not a strategy");
    assert.match(template, /each streamed output line resets the timer/, "the measured mechanism (tool output feeds the stream) is stated as the reason printing works at all");
    assert.match(template, /longer than ~5 minutes/, "the trigger is the expected runtime");
  });

  it("names the sanctioned background-and-bounded-poll form in the template", () => {
    assert.match(template, /in the background with its output going to a file/, "the sanctioned form is background + file");
    assert.match(template, /bounded polls \(`tail -n 20 tmp\/x\.log`, `grep -c …`, `kill -0 <pid>`\)/, "the polls are bounded and named");
    assert.match(template, /The polls are what keeps the stream alive; a backgrounded command on its own is silence too/, "backgrounding alone is not a fix either");
    assert.match(template, /`timeout` around such a command is not a fix either — it converts the kill into a truncated result/, "a timeout around the whole batch truncates data, never bounds silence");
    assert.match(template, /`tail -f`\/`tail -F`, `watch`, long-running servers or dev daemons/, "the bare follower the old rule forbade stays forbidden");
  });

  it("carries the same arithmetic and pattern in the session rules", () => {
    assert.match(p, /Bound every command by runtime, not shape/, "SESSION_RULES' one-line form triggers on runtime");
    assert.match(p, /the runner rejects the session after 600s with no line from your stream/, "the session rules carry the same arithmetic in their own spelling");
    assert.match(p, /its idle warnings are the human console's, never yours/, "the session is told it cannot see the warnings");
    assert.match(p, /runs in the background writing to a file and is checked with bounded `tail -n`\/`grep` polls/, "the sanctioned background + poll pattern is in the session rules too");
    assert.match(p, /a `timeout` around the whole batch only truncates the result into data that looks real/, "the timeout-as-fix is refused in both surfaces");
    assert.match(p, /the bare follower — `tail -f`, `watch`, a never-closing pipe — stays forbidden/, "the session rules keep the follower prohibition");
  });

  it("ships the twin byte-identical to its source", () => {
    assert.ok(
      queueModuleNames().every((f) => readFileSync(join(ROOT, ".sandcastle", f)).equals(readFileSync(join(ROOT, "afk-run", "src", f)))),
      "the shipped twin stays byte-identical to its source",
    );
  });
});

test("#701 both prompt surfaces require the code-review step with an exact Review base sha and a verdict line", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const p = buildTicketPrompt({ issue: { number: 701, title: "t", body: "b" }, recentCommits: [], reviewBase: sha });
  assert.match(p, new RegExp(`Review base: ${sha}`), "the generated prompt renders the captured sha");
  assert.match(p, /call the `code-review` skill with the `Review base: <sha>` commit sha/, "the session rules name the skill and the sha range");
  assert.match(p, /never a branch or tag name/);
  assert.match(p, /review: <n> findings, fixed <m>/);
  assert.match(p, /review: unavailable — <why>/);
  assert.match(p, /after the shape-gate output so the stream is not silent/, "the 600 s silence budget is mind-ed");

  const template = readFileSync(join(ROOT, ".sandcastle", "prompt.md"), "utf8");
  assert.match(template, /\*\*Review\*\* — before committing, call the `code-review` skill with the `Review base: <sha>` line/);
  assert.match(template, /review: <n> findings, fixed <m>/);
  assert.match(template, /review: unavailable — <why>/);
});

test("#900 both prompt surfaces close the skip excuses: no exemption, no stand-in, unavailable only after an errored call", () => {
  const p = buildTicketPrompt({ issue: { number: 900, title: "t", body: "b" }, recentCommits: [], reviewBase: "0123456789abcdef0123456789abcdef01234567" });
  const template = readFileSync(join(ROOT, ".sandcastle", "prompt.md"), "utf8");
  for (const text of [p, template]) {
    assert.match(text, /No ticket is exempt: a pure relocation or a small diff still gets the call/);
    assert.match(text, /an inline review or a subagent of your own is not the call/);
    assert.match(text, /only for a call that returned an error/);
    assert.match(text, /the whole ticket is redone/);
  }
});

test("#701 the shipped afkqueue twin is byte-identical to its source", () => {
  assert.ok(
    queueModuleNames().every((f) => readFileSync(join(ROOT, ".sandcastle", f)).equals(readFileSync(join(ROOT, "afk-run", "src", f)))),
  );
});

test("#850 the ticket prompt asks for the completion signal after both the blocked and the failed marker", () => {
  const p = buildTicketPrompt({ issue: { number: 850, title: "the signal", body: "b" }, recentCommits: [] });
  assert.match(p, /print `AFK⏸ #<n> blocked`, then print `<promise>COMPLETE<\/promise>` on its own line and stop/);
  assert.match(p, /print `AFK✘ #<n> failed`, then print `<promise>COMPLETE<\/promise>` on its own line and stop/);
});
