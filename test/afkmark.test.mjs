// Seam: the byte-window marker re-chunker (#266) — bin/lib/afkmark.mjs, the
// stage bin/afk.sh's #186 watcher pipeline inserts between `tail -c +K -F`
// and the decorator's select mode. POSIX awk in a PIPE cannot emit a record
// until its terminating newline, and the runner's file logger appends the
// model's streamed prose raw: a marker lands as the head of one giant
// unterminated line that grows for the whole working phase, and its ▶ ISSUE
// banner stalled until end of turn (the #253 liveness residual — every
// earlier select-mode test fed newline-terminated stubs, so the record
// boundary was invisible). The reader re-chunks the byte stream so a
// complete marker occurrence is cut free and newline-terminated on arrival.
//
// Every liveness case below is a PIPE-SEMANTICS test with INCREMENTAL
// APPENDS (the issue's acceptance criterion 1): a file redirect or an
// EOF-carried final record would pass trivially and prove nothing — awk
// processes an unterminated final record at EOF, which is exactly the stall
// being fixed. Each case writes bytes WITHOUT the terminating newline and
// asserts the re-chunked marker crossed stdout while the input pipe was
// still open, within a bounded window (the live chain's own bound is the
// tail's poll interval; the reader adds none).
//
// Also pinned: pass-through byte-identity for everything that is not a
// marker (the firehose contract), the four shapes including a close marker
// fused mid-record (the real-run shape — criterion 3), chunk-boundary splits
// (the tail's read size is not the record's), exactly-one-render (criterion
// 2 — the late newline must not double-render), and the EOF fail-open (an
// unrefuted tail fragment flushes verbatim — the pre-#266 behavior).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const AFKMARK = resolve(import.meta.dirname, "..", "bin", "lib", "afkmark.mjs");
const AWKLOG = resolve(import.meta.dirname, "..", "bin", "lib", "afklog.awk");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A reader process with its stdin held open — the pipe the tests write into.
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
    close: () => { try { p.kill(); } catch { /* already gone */ } },
  };
}

test("#266 core: an unterminated marker re-chunks on arrival — no newline is ever written to its input", async () => {
  const r = reader();
  try {
    const t0 = Date.now();
    await r.write("AFK▶ #264 Local workaround for #258's copy hazard");
    await sleep(150);   // bounded window: the re-chunk must cross while the pipe is still open
    assert.ok(
      r.out().includes("AFK▶ #264 Local workaround for #258's copy hazard\n"),
      `the marker must be cut free and newline-terminated on arrival, got: ${JSON.stringify(r.out())} stderr: ${r.err()}`,
    );
    assert.ok(Date.now() - t0 < 2000, "the re-chunk must land in a bounded window while the input is still open");
    // The fused record keeps growing with no newline — the continuation is
    // byte-identical pass-through and the eventually-arriving newline must
    // not produce a second marker record (exactly one render per marker).
    await r.write("'s copy hazard grows for minutes without any newline");
    await sleep(100);
    await r.write("\n");   // the record finally terminates
    await sleep(100);
    assert.equal(r.out().split("AFK▶ #264").length - 1, 1, "exactly one re-chunked marker record — the late newline must not double-render");
    assert.ok(r.out().includes("grows for minutes without any newline\n"), "post-cut bytes pass through byte-identical");
  } finally { r.close(); }
});

test("#266 criterion 3: a close marker fused mid-record still renders — the real-run shape", async () => {
  const r = reader();
  try {
    await r.write("AFK▶ #200 working the ticket");
    await sleep(120);
    await r.write(" — prose continues");
    await sleep(120);
    await r.write(" AFK✔ #200 closed");   // fused into the pick's line, no newline anywhere
    await sleep(150);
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
    await sleep(120);
    await r.write("AFK✘ #42 failed\n");   // ✘'s terminator IS the newline: byte-identical record
    await sleep(120);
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
      "AFK▶ not-a-number",                                  // malformed marker — prose
      "the agent discussed AFK✔ #in prose mid-sentence",    // `#` with no digits — prose
      "the answer is A",                                    // a lone 'A' — prose
      "",
    ].join("\n") + "\n";
    await r.write(input);
    await sleep(150);
    await r.end();
    assert.equal(await r.code(), 0, `stderr: ${r.err()}`);
    assert.equal(r.out(), input, "byte-identical pass-through for every non-marker byte");
  } finally { r.close(); }
});

test("#266 a marker split across chunk boundaries re-chunks once — the tail's read size is not the record's", async () => {
  const r = reader();
  try {
    await r.write("AFK▶ #2");
    await sleep(120);
    assert.equal(r.out(), "", "a refutable-so-far prefix holds — the number may continue");
    await r.write("64 fused title text");
    await sleep(150);
    assert.equal(r.out().split("AFK▶ #264").length - 1, 1, "the held bytes complete into the same marker");
    assert.ok(r.out().includes("AFK▶ #264 fused title text\n"));
  } finally { r.close(); }
});

test("#266 a close fused after unfused prose cuts BOTH records — the prose terminates first, or the shape concatenates and stays dropped", async () => {
  const r = reader();
  try {
    await r.write("word ends with A");
    await sleep(100);
    await r.write("FK✔ #7 closed\nmore prose\n");
    await sleep(150);
    await r.end();
    assert.equal(await r.code(), 0, `stderr: ${r.err()}`);
    // `word ends with AFK✔ #7 closed` is one fused line — the held 'A'
    // rejoins its bytes, and the mid-record cut separates the two records
    // (awk renders a shape only from a record start).
    assert.equal(r.out(), "word ends with \nAFK✔ #7 closed\nmore prose\n", `got: ${JSON.stringify(r.out())}`);
  } finally { r.close(); }
});

test("#266 EOF with an unrefuted tail fragment flushes verbatim — the pre-#266 behavior, awk's final record decides", async () => {
  const r = reader();
  try {
    await r.write("AFK✔ #18");
    await sleep(100);
    await r.end();
    assert.equal(await r.code(), 0, `stderr: ${r.err()}`);
    assert.equal(r.out(), "AFK✔ #18", "held bytes flush raw — no synthetic newline");
  } finally { r.close(); }
});

// --- the live chain's shape: reader | awk mode=select ------------------------
// The banner must cross the PIPE while the fused record is still open
// (criterion 1), with the tracker title (criterion 4), and the record's late
// newline must not render a second banner (criterion 2).
test("#266 end-to-end with the real decorator: ▶ ISSUE banner crosses the pipe mid-record, exactly once", async () => {
  const mapdir = mkdtempSync(join(tmpdir(), "afkmark-map-"));
  const mapfile = join(mapdir, "titles.tsv");
  writeFileSync(mapfile, "264\tFused-marker banner lands live (tracker)\n");
  // The launcher's own flush resolution (#253): on a mawk host the select awk
  // holds pipe output until EOF even with fflush() unless -W interactive is
  // given — resolve it here exactly as bin/afk.sh does.
  const awkw = spawnSync("awk", ["-W", "interactive", "BEGIN{exit 0}"], { input: "", encoding: "utf8" });
  const wflag = awkw.status === 0 ? "-W interactive" : "";
  const p = spawn("sh", ["-c", `node "$1" | awk ${wflag} -v mode=select -v titlemap="$2" -f "$3"`, "sh", AFKMARK, mapfile, AWKLOG], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  p.stdout.setEncoding("utf8");
  p.stderr.setEncoding("utf8");
  p.stdout.on("data", (d) => { out += d; });
  p.stderr.on("data", (d) => { err += d; });
  const write = (s) => new Promise((res) => p.stdin.write(s, "utf8", res));
  try {
    await write("AFK▶ #264 Local workaround for #258's copy hazard");
    await sleep(200);   // the record is still open — no newline has been written
    assert.ok(
      out.includes("▶ ISSUE #264 : Fused-marker banner lands live (tracker)"),
      `the banner must render while the record is open, got: ${JSON.stringify(out)} stderr: ${err}`,
    );
    await write(" and the prose keeps flowing with no newline");
    await sleep(100);
    await write("\n");   // the fused record finally terminates
    await write("Iteration 1/3\n");
    await p.stdin.end();
    await new Promise((res) => p.on("close", (c) => res(c)));
    assert.equal(out.split("▶ ISSUE #264").length - 1, 1, "exactly one banner — the late newline must not double-render");
    assert.ok(out.includes("▶ ITERATION 1/3"), "the still-flowing firehose keeps decorating (the tail is alive)");
    assert.ok(!out.includes("prose keeps flowing"), "the fused remainder stays dropped — select admits banners only");
  } finally {
    try { p.kill(); } catch { /* already gone */ }
    rmSync(mapdir, { recursive: true, force: true });
  }
});
