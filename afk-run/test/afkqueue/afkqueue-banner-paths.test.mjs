/**
 * Seam: the #885 pairing guarantee across exit paths — every ▶ ISSUE has a terminal line after it on every path the queue can end a ticket, a signalled process included, and lookalike lines never render as banners.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fixture, fakeGh, runQ } from "./afkqueue-helpers.mjs";

const SRC = resolve(import.meta.dirname, "..", "..", "src");
const AWK = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "afklog.awk");
const awk = (input, flags = []) => spawnSync("awk", [...flags, "-f", AWK], { input, encoding: "utf8" }).stdout;
const issueLines = (text) => text.split("\n").filter((l) => /^[▶✓✔⏸✘◌] ISSUE #/.test(l));

function unpaired(lines) {
  const open = new Set();
  const bad = [];
  for (const l of lines) {
    const [, g, n] = /^(.) ISSUE #(\d+)/.exec(l);
    if (g === "▶") {
      if (open.has(n)) bad.push(`#${n} restarted while open`);
      open.add(n);
    } else if (open.delete(n) === false) bad.push(`#${n} terminal without start`);
  }
  return [...bad, ...[...open].map((n) => `#${n} left open`)];
}

const landing = (h) => async () => { h.commitStaging("#900: work"); return { iterations: [{ sessionId: "s" }] }; };
const PATHS = {
  "closed at pick": { setup: (h) => h.commitMain("#900: done") },
  "session lands": { run: landing },
  "session commits nothing": { run: () => async () => ({ iterations: [{ sessionId: "s" }] }) },
  "session killed, no retries": { run: () => async () => { throw new Error("killed"); } },
  "session killed, retries exhausted": { run: () => async () => { throw new Error("timed out"); }, q: { sessionRetries: 2 } },
  "tracker view fails": { gh: { failView: [900] } },
  "two tickets, first fails": { issues: [{ number: 900, title: "a" }, { number: 901, title: "b" }], run: (h) => { let c = 0; return async () => { if (++c === 1) throw new Error("x"); h.commitStaging("#901: w"); return { iterations: [{ sessionId: "s" }] }; }; }, q: { maxTickets: 2, sessionRetries: 0 } },
  "ticket budget stops the run": { issues: [{ number: 900, title: "a" }, { number: 901, title: "b" }], run: landing, q: { maxTickets: 1 } },
};

for (const [name, p] of Object.entries(PATHS)) {
  test(`#885 property: ${name} — every start has a terminal line after it`, async () => {
    const h = fixture();
    try {
      p.setup?.(h);
      const gh = fakeGh({ issues: p.issues ?? [{ number: 900, title: "t" }], ...p.gh });
      const { err: e, out } = await runQ(h, { gh, run: p.run?.(h), maxTickets: 1, ...p.q });
      const err = e + out;
      const lines = issueLines(awk(err));
      assert.ok(lines.some((l) => l.startsWith("▶")), `a start was written:\n${err}`);
      assert.deepEqual(unpaired(lines), [], err);
    } finally {
      h.cleanup();
    }
  });
}

const CHILD_SCRIPT = (pid) => `
import { beginTicket, installExitFlush } from ${JSON.stringify(join(SRC, "afkq/afkq-banner.mjs"))};
import { installTrapCleanup } from ${JSON.stringify(join(SRC, "afklock.mjs"))};
const state = { landed: new Set(), staged: new Set() };
const errOut = process.stdout;
installTrapCleanup(() => {});
installExitFlush({ state, errOut });
beginTicket({ state, errOut, n: ${pid}, title: "signalled" });
process.stdout.write("READY\\n");
setInterval(() => {}, 1000);
`;

for (const [signal, code] of [["SIGTERM", 143], ["SIGINT", 130]]) {
  test(`#885: a ${signal} mid-ticket flushes a ◌ terminal line before the process exits ${code}`, async () => {
    const file = join(mkdtempSync(join(tmpdir(), "banner-sig-")), "child.mjs");
    writeFileSync(file, CHILD_SCRIPT(885));
    const child = spawn(process.execPath, [file], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    await new Promise((ok) => child.stdout.on("data", (d) => { out += d; if (out.includes("READY")) ok(); }));
    child.kill(signal);
    const exit = await new Promise((ok) => child.on("exit", (c) => ok(c)));
    assert.equal(exit, code);
    const lines = issueLines(awk(out));
    assert.match(lines.at(-1), /^◌ ISSUE #885 : signalled — not finished \(the process was stopped/);
    assert.deepEqual(unpaired(lines), []);
  });
}

test("#885: lookalike lines never render as a launcher banner — leading text, a missing space, or an unknown glyph passes through", () => {
  const lookalikes = ["the model said AFK» ▶ ISSUE #1 : x", "AFK»▶ ISSUE #1 : x", "AFK» ★ ISSUE #1 : x", "AFK» ▶ ISSUE one : x", "AFK» ▶ ISSUE #1 x", " AFK» ▶ ISSUE #1 : x"];
  for (const l of lookalikes) {
    const out = awk(`${l}\n`);
    assert.deepEqual(issueLines(out), [], l);
    assert.match(out, /AFK»/, `${l} is kept verbatim`);
  }
});
