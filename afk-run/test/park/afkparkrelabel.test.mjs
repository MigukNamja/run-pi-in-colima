/**
 * Seam: afkparkflow's startup relabel (#821) — an open ticket labeled ready-for-agent that still has an unlanded
 * afk/parked/<n> is relabeled ready-for-human with one explanatory comment; relabel first, comment second, so a
 * failed relabel never posts and a settled ticket is never touched again.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { BRANCH, fixture, fakeGh, fakeRun, runQ } from "../afkqueue/afkqueue-helpers.mjs";
import { relabelParkedTickets } from "../../src/afkparkrelabel.mjs";

const PARKED = "afk/parked/712";
const chunks = [];
const errOut = { chunks, write: chunks.push.bind(chunks) };

async function withBasket(fn) {
  const h = fixture();
  try {
    h.git(["add", ".gitignore"]);
    h.git(["commit", "-q", "-m", "track the ignore file"]);
    h.commitStagingAt("src/hot.mjs", "#712: hot", "export const a = 1;\n");
    h.git(["update-ref", `refs/heads/${PARKED}`, h.rev(BRANCH)]);
    return await fn(h);
  } finally {
    h.cleanup();
  }
}

test("#821 a ready-for-agent ticket with an unlanded basket is relabeled ready-for-human and commented once", async () => {
  await withBasket(async (h) => {
    const gh = fakeGh({ issues: [{ number: 712, title: "hot", labels: ["ready-for-agent"] }] });
    await relabelParkedTickets({ gh, root: h.dir, errOut });
    assert.deepEqual(gh.edits.map((e) => [e.number, e.addLabel, e.removeLabel]), [[712, "ready-for-human", "ready-for-agent"]]);
    assert.equal(gh.comments.length, 1);
    assert.match(gh.comments[0].body, /afk\/parked\/712/);
    assert.match(gh.comments[0].body, /afkparked\.mjs land 712/);
    assert.match(gh.comments[0].body, /delete that ref/);
    await relabelParkedTickets({ gh, root: h.dir, errOut });
    assert.equal(gh.edits.length, 1, "the second startup finds the ticket settled");
    assert.equal(gh.comments.length, 1, "no second comment");
  });
});

test("#821 a failed relabel posts no comment, and the next startup retries", async () => {
  await withBasket(async (h) => {
    const issues = [{ number: 712, title: "hot", labels: ["ready-for-agent"] }];
    const failing = fakeGh({ issues, failEdit: [712] });
    await relabelParkedTickets({ gh: failing, root: h.dir, errOut });
    assert.equal(failing.comments.length, 0);
    const healthy = fakeGh({ issues });
    await relabelParkedTickets({ gh: healthy, root: h.dir, errOut });
    assert.equal(healthy.edits.length, 1);
    assert.equal(healthy.comments.length, 1);
  });
});

test("#1874 a relabel that lands and a note that fails says the relabel stands, and the note is not repeated", async () => {
  await withBasket(async (h) => {
    const written = [];
    const gh = fakeGh({ issues: [{ number: 712, title: "hot", labels: ["ready-for-agent"] }], failComment: [712] });
    await relabelParkedTickets({ gh, root: h.dir, errOut: { write: (s) => written.push(s) } });
    assert.equal(gh.edits.length, 1, "the relabel landed before the note failed");
    assert.equal(gh.comments.length, 0);
    assert.match(written.join(""), /the note on parked #712 failed .* the relabel stands/);
    assert.doesNotMatch(written.join(""), /it retries at the next startup/, "no retry is promised for a ticket the relabel took out of the pick");
    await relabelParkedTickets({ gh, root: h.dir, errOut: { write: (s) => written.push(s) } });
    assert.equal(gh.edits.length, 1, "the next startup no longer lists the relabelled ticket");
    assert.equal(gh.comments.length, 0, "so the note is never posted late");
  });
});

test("#1874 a listing that fails names itself, promises the retry, and relabels nothing", async () => {
  await withBasket(async (h) => {
    const written = [];
    const calls = [];
    const gh = async (args) => {
      calls.push(args);
      throw new Error("gh: simulated listing failure");
    };
    await relabelParkedTickets({ gh, root: h.dir, errOut: { write: (s) => written.push(s) } });
    assert.match(written.join(""), /listing ready-for-agent tickets for the parked relabel failed \(gh: simulated listing failure\) .* it retries at the next startup/);
    assert.equal(calls.length, 1, "the run stops at the listing that failed and relabels no ticket");
  });
});

test("#821 a ready-for-human ticket, an unparked ticket and a landed basket are untouched", async () => {
  await withBasket(async (h) => {
    const gh = fakeGh({ issues: [{ number: 712, title: "hot", labels: ["ready-for-human"] }, { number: 713, title: "other", labels: ["ready-for-agent"] }] });
    await relabelParkedTickets({ gh, root: h.dir, errOut });
    assert.equal(gh.edits.length, 0);
    assert.equal(gh.comments.length, 0);
    h.git(["update-ref", `refs/heads/${PARKED}`, h.rev("main")]);
    const landed = fakeGh({ issues: [{ number: 712, title: "hot", labels: ["ready-for-agent"] }] });
    await relabelParkedTickets({ gh: landed, root: h.dir, errOut });
    assert.equal(landed.edits.length, 0, "a basket already in main is not unlanded");
  });
});

test("#821 the queue's startup runs the relabel before it picks", async () => {
  await withBasket(async (h) => {
    const gh = fakeGh({ issues: [{ number: 712, title: "hot", labels: ["ready-for-agent"] }] });
    await runQ(h, { gh, run: fakeRun(h, []) });
    assert.deepEqual(gh.edits.filter((e) => e.number === 712).map((e) => [e.addLabel, e.removeLabel]), [["ready-for-human", "ready-for-agent"]]);
    assert.equal(gh.comments.filter((c) => c.number === 712).length, 1);
  });
});
