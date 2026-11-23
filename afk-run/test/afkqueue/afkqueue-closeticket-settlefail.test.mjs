import { test } from "node:test";
import assert from "node:assert/strict";
import { closeLandedTicket } from "../../src/afkq/afkq-closeticket.mjs";

test("#1001: a failing umbrella settle after a close is reported and does not throw", async () => {
  const calls = [];
  const gh = async (args) => {
    calls.push(args[0]);
    if (args[0] === "issue" && args[1] === "view" && args.includes("state")) return JSON.stringify({ state: "OPEN" });
    if (args[0] === "issue" && args[1] === "close") return "";
    throw new Error("tracker down");
  };
  let err = "";
  let out = "";
  await closeLandedTicket({
    gh,
    root: "/nonexistent-root",
    state: { landed: new Set(), runLanded: new Set() },
    out: { write: (t) => { out += t; } },
    errOut: { write: (t) => { err += t; } },
    head: "abcdef0123456789",
    commits: [{ short: "abcdef0", subject: "#900: done" }],
    hostBranch: "main",
    n: 900,
  });
  assert.match(out, /#900 closed on merge/);
  assert.match(err, /settling the umbrella parents of #900 failed \(tracker down\)/);
});
