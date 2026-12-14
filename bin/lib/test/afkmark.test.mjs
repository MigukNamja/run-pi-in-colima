import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { runCaptured } from "../../../harness/lib/runcaptured.mjs";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { awaitCond } from "../../../harness/lib/awaitcond.mjs";

const AFKMARK = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "afkmark.mjs");
const AWKLOG = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "afklog.awk");

function killIfRunning(p) {
  if (p.exitCode === null && p.signalCode === null && p.killed === false) p.kill();
}

async function waitFor(predicate, timeoutMs = 3000) {
  return awaitCond("afkmark test condition", predicate, { budgetMs: timeoutMs, intervalMs: 10 }).then(() => true, () => false);
}

function reader() {
  const p = spawn(process.execPath, [AFKMARK], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  let err = "";
  p.stdout.setEncoding("utf8");
  p.stderr.setEncoding("utf8");
  p.stdout.on("data", (d) => { out += d; });
  p.stderr.on("data", (d) => { err += d; });
  return {
    proc: p,
    out: () => out,
    err: () => err,
    write: (s) => new Promise((res) => p.stdin.write(s, "utf8", res)),
    end: () => new Promise((res) => p.stdin.end(res)),
    code: () => new Promise((res) => p.on("close", (c) => res(c))),
    close: () => killIfRunning(p),
  };
}

test("#266 core: an unterminated marker re-chunks on arrival — no newline is ever written to its input", async () => {
  const r = reader();
  try {
    await r.write("AFK▶ #264 Local workaround for #258's copy hazard");
    assert.ok(
      await waitFor(() => r.out().includes("AFK▶ #264 Local workaround for #258's copy hazard\n")),
      `the marker must be cut free and newline-terminated on arrival, got: ${JSON.stringify(r.out())} stderr: ${r.err()}`,
    );
    await r.write("'s copy hazard grows for minutes without any newline");
    assert.ok(
      await waitFor(() => r.out().includes("'s copy hazard grows for minutes without any newline")),
      `the open record's prose leaves while the marker is still unterminated, got: ${JSON.stringify(r.out())}`,
    );
    await r.write("\n");
    assert.ok(
      await waitFor(() => r.out().includes("grows for minutes without any newline\n")),
      `the late newline terminates the open record, got: ${JSON.stringify(r.out())}`,
    );
    assert.equal(r.out().split("AFK▶ #264").length - 1, 1, "exactly one re-chunked marker record — the late newline must not double-render");
    assert.ok(r.out().includes("grows for minutes without any newline\n"), "post-cut bytes pass through byte-identical");
  } finally { r.close(); }
});

test("#266 criterion 3: a close marker fused mid-record still renders — the real-run shape", async () => {
  const r = reader();
  try {
    await r.write("AFK▶ #200 working the ticket");
    assert.ok(await waitFor(() => r.out().includes("AFK▶ #200 working the ticket\n")), `the pick is cut free on arrival, got: ${JSON.stringify(r.out())}`);
    await r.write(" — prose continues");
    await r.write(" AFK✔ #200 closed");
    assert.ok(await waitFor(() => r.out().includes("AFK✔ #200 closed\n")), `the fused close is cut free on arrival, got: ${JSON.stringify(r.out())}`);
    const out = r.out();
    assert.equal(out.split("AFK▶ #200").length - 1, 1, "the pick is cut free exactly once");
    assert.ok(out.includes("AFK✔ #200 closed\n"), `the fused close is cut free and newline-terminated on arrival, got: ${JSON.stringify(out)}`);
    assert.ok(out.includes(" — prose continues \n"), "the fused prose is terminated first — the shape must render from its own record start");
    assert.equal(out.split("AFK✔ #200").length - 1, 1, "exactly one close record");
  } finally { r.close(); }
});

test("#266 ⏸ and ✘ re-chunk too; a newline-terminated marker passes whole — no inserted blank line", async () => {
  const r = reader();
  try {
    await r.write("AFK⏸ #169 blocked");
    assert.ok(await waitFor(() => r.out().includes("AFK⏸ #169 blocked\n")), `got: ${JSON.stringify(r.out())}`);
    await r.write("AFK✘ #42 failed\n");
    assert.ok(await waitFor(() => r.out().includes("AFK✘ #42 failed\n")));
    const out = r.out();
    assert.ok(out.includes("AFK⏸ #169 blocked\n"), `got: ${JSON.stringify(out)}`);
    assert.ok(out.includes("AFK✘ #42 failed\n"));
    assert.equal(out.split("\n\n").length - 1, 0, "no synthetic blank where the record already ended");
  } finally { r.close(); }
});

test("#266 the firehose passes through byte-identical — heartbeats, prose, near-miss markers", async () => {
  const r = reader();
  try {
    const input = [
      "--- Run started: 2026-10-22T22:00:00.000Z",
      "Iteration 1/3",
      "prose paragraph — the firehose must stay untouched",
      "AFK▶ not-a-number",
      "the agent discussed AFK✔ #in prose mid-sentence",
      "the answer is A",
      "",
    ].join("\n") + "\n";
    await r.write(input);
    await r.end();
    assert.equal(await r.code(), 0, `stderr: ${r.err()}`);
    assert.equal(r.out(), input, "byte-identical pass-through for every non-marker byte");
  } finally { r.close(); }
});

test("#266 a marker split across chunk boundaries re-chunks once — the tail's read size is not the record's", async () => {
  const r = reader();
  try {
    await r.write("prose before the split\n");
    assert.ok(
      await waitFor(() => r.out() === "prose before the split\n"),
      `the child must be live and draining before the split is written, got: ${JSON.stringify(r.out())} stderr: ${r.err()}`,
    );
    await r.write("AFK▶ #2");
    assert.equal(
      await waitFor(() => r.out() !== "prose before the split\n", 100),
      false,
      "a refutable-so-far prefix holds instead of leaving — the number may still continue",
    );
    await r.write("64 fused title text");
    assert.ok(
      await waitFor(() => r.out().includes("AFK▶ #264 fused title text\n")),
      `the held bytes complete into the same marker, got: ${JSON.stringify(r.out())} stderr: ${r.err()}`,
    );
    assert.equal(r.out().split("AFK▶ #264").length - 1, 1, "the held bytes complete into the same marker");
  } finally { r.close(); }
});

test("#1657 a chunk ending inside the fixed marker holds at every truncation offset — the pending verdict is bytes running out, not a mismatch", async () => {
  const head = "prose before the split\n";
  const mark = Buffer.from("AFK▶ #264 title text\n", "utf8");
  for (let cut = 1; cut <= 7; cut += 1) {
    const r = reader();
    try {
      await r.write(head);
      assert.ok(await waitFor(() => r.out() === head), `cut ${cut}: the child must be live and draining, got: ${JSON.stringify(r.out())} stderr: ${r.err()}`);
      await r.write(mark.subarray(0, cut));
      assert.equal(
        await waitFor(() => r.out() !== head, 150),
        false,
        `cut ${cut}: ${JSON.stringify(mark.subarray(0, cut).toString("utf8"))} is not refutable yet, so the bytes hold instead of leaving`,
      );
      await r.write(mark.subarray(cut));
      assert.ok(
        await waitFor(() => r.out() === head + mark.toString("utf8")),
        `cut ${cut}: the held bytes complete the record, got: ${JSON.stringify(r.out())} stderr: ${r.err()}`,
      );
      assert.equal(r.out().split("AFK▶ #264").length - 1, 1, `cut ${cut}: the completed marker renders exactly once`);
    } finally { r.close(); }
  }
});

test("#266 a close fused after unfused prose cuts BOTH records — the prose terminates first, or the shape concatenates and stays dropped", async () => {
  const r = reader();
  try {
    await r.write("word ends with A");
    assert.ok(
      await waitFor(() => r.out() === "word ends with "),
      `the unfused prose leaves and the trailing 'A' is held for the close that has not arrived, got: ${JSON.stringify(r.out())}`,
    );
    await r.write("FK✔ #7 closed\nmore prose\n");
    await r.end();
    assert.equal(await r.code(), 0, `stderr: ${r.err()}`);
    assert.equal(r.out(), "word ends with \nAFK✔ #7 closed\nmore prose\n", `got: ${JSON.stringify(r.out())}`);
  } finally { r.close(); }
});

test("#266 EOF with an unrefuted tail fragment flushes verbatim — the pre-#266 behavior, awk's final record decides", async () => {
  const r = reader();
  try {
    await r.write("AFK✔ #18");
    await r.end();
    assert.equal(await r.code(), 0, `stderr: ${r.err()}`);
    assert.equal(r.out(), "AFK✔ #18", "held bytes flush raw — no synthetic newline");
  } finally { r.close(); }
});

test("#266 end-to-end with the real decorator: ▶ ISSUE banner crosses the pipe mid-record, exactly once", async () => {
  const mapdir = mkdtempSync(join(tmpdir(), "afkmark-map-"));
  const mapfile = join(mapdir, "titles.tsv");
  writeFileSync(mapfile, "264\tFused-marker banner lands live (tracker)\n");
  const awkw = await runCaptured("awk", ["-W", "interactive", "BEGIN{exit 0}"]);
  const wflag = awkw.status === 0 && awkw.stderr === "" ? "-W interactive" : "";
  const p = spawn("sh", ["-c", `node "$1" | awk ${wflag} -v mode=select -v titlemap="$2" -f "$3"`, "sh", AFKMARK, mapfile, AWKLOG], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  p.stdout.setEncoding("utf8");
  p.stderr.setEncoding("utf8");
  p.stdout.on("data", (d) => { out += d; });
  p.stderr.on("data", (d) => { err += d; });
  try {
    const write = (s) => new Promise((res) => p.stdin.write(s, "utf8", res));
    await write("AFK▶ #264 Local workaround for #258's copy hazard");
    assert.ok(
      await waitFor(() => out.includes("▶ ISSUE #264 : Fused-marker banner lands live (tracker)")),
      `the banner must render while the record is open, got: ${JSON.stringify(out)} stderr: ${err}`,
    );
    await write(" and the prose keeps flowing with no newline");
    await write("\n");
    await write("Iteration 1/3\n");
    await p.stdin.end();
    await new Promise((res) => p.on("close", (c) => res(c)));
    assert.equal(out.split("▶ ISSUE #264").length - 1, 1, "exactly one banner — the late newline must not double-render");
    assert.ok(await waitFor(() => out.includes("▶ ITERATION 1/3")), "the still-flowing firehose keeps decorating (the tail is alive)");
    assert.ok(!out.includes("prose keeps flowing"), "the fused remainder stays dropped — select admits banners only");
  } finally {
    killIfRunning(p);
    rmSync(mapdir, { recursive: true, force: true });
  }
});
