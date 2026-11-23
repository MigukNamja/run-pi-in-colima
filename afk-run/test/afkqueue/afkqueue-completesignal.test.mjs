/**
 * Seam: a ticket session that ends on a blocked or failed marker plus the completion signal and commits nothing is a skip (#850) — never closed, never merged, never re-run; the queue moves to the next ticket.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture, fakeGh, fakeRun, runQ } from "./afkqueue-helpers.mjs";

for (const marker of ["AFK⏸ #1 blocked", "AFK✘ #1 failed"]) {
  test(`#850: a session ending on "${marker}" plus the completion signal with no commits is skipped and the queue moves on`, async () => {
    const h = fixture();
    try {
      const gh = fakeGh({ issues: [{ number: 1, title: "needs a human" }, { number: 2, title: "the next ticket" }] });
      const prompts = [];
      const run = fakeRun(h, [], prompts, { iterations: [{ sessionId: "s1" }], stdout: `${marker}\n<promise>COMPLETE</promise>\n`, commits: [] });
      const { r, err } = await runQ(h, { gh, run });
      assert.equal(r.exitCode, 0, err);
      assert.equal(gh.closes.length, 0, "never closed");
      assert.equal(prompts.length, 2, "one session per ticket, no re-prompt of ticket 1");
      assert.match(prompts[1], /\*\*Ticket #2: the next ticket\*\*/);
      assert.equal(r.summary.landed, 0);
    } finally {
      h.cleanup();
    }
  });
}
