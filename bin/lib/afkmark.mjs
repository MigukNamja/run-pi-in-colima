#!/usr/bin/env node
// afkmark.mjs — the byte-window marker re-chunker in bin/afk.sh's per-run-log
// tail (#266). The runner's file logger appends the model's streamed prose
// raw, so an agent marker (AFK▶/AFK✔/AFK⏸/AFK✘) lands as the head of one
// giant UNTERMINATED line that keeps growing for the whole working phase —
// and POSIX awk in a PIPE cannot emit a record until its terminating newline:
// the ▶ ISSUE banner stalled until end of turn (the #253 liveness residual;
// every earlier select-mode test fed newline-terminated stubs, so the record
// boundary was invisible). This stage sits between `tail -c +K -F` and the
// decorator's select mode and re-chunks the BYTE stream: a complete marker
// occurrence is cut free and newline-terminated ON ARRIVAL, so the select awk
// renders its banner immediately while the fused record is still open.
//
// Contract, pinned by test/afkmark.test.mjs:
//   - bin/lib/afklog.awk's grammar is untouched — banner shapes, resolved()
//     fallback and titlemap rendering stay its; this stage only moves WHEN a
//     render may fire, never what. The trusted payload in a marker remains
//     the issue number (#193): everything after `#<digits>` is untrusted and
//     only ever rides the record's cut, never a banner of its own.
//   - Pass-through is byte-identical for every byte that is not a marker
//     boundary — heartbeats, the completion line, the startup pair, prose,
//     malformed/near-miss markers all cross verbatim. The ONLY bytes ever
//     added are newlines that cut a complete marker occurrence free of its
//     fused record: one AFTER the occurrence when its record had no newline
//     yet, and one BEFORE it when unfused prose precedes it mid-record (the
//     awk renders a shape only from a record start — the cut separates the
//     fused line into its two records, insert-only: no input byte is dropped
//     or rewritten).
//   - The late newline must not double-render: a marker is cut free exactly
//     once, so the record that finally terminates downstream never carries a
//     marker head again (exactly one banner per marker, every sink).
//   - A close marker fused mid-record (the real-run shape: one line carries
//     the pick through AFK✔) is detected like any other occurrence — the
//     fused shapes are the ones the record boundary hid.
//   - Fail-open: a marker still unrefuted at EOF (digits still pending) is
//     flushed verbatim, no synthetic newline — the awk's final-record
//     semantics decide, which is exactly the pre-#266 behavior. A dead stage
//     ends its pipeline segment; the launcher wires it with `|| true` and the
//     chain drains — today's behavior, never a failed launch.
// Raw capture and the child-stream pass-through contract are untouched: this
// stage exists only in the per-run-log tail, and the child's stdout never
// carries the shapes (#253).
import { stdin, stdout } from "node:process";

// The four marker glyphs, as the UTF-8 byte pair following the literal "AFK"
// (0x41 0x46 0x4b): ▶ E2 96 B6 · ✔ E2 9C 94 · ⏸ E2 8F B8 · ✘ E2 9C 98.
// Matched as exact pairs — a looser byte-class match would fire inside other
// multibyte prose.
const TAILS = new Set([0x96b6, 0x9c94, 0x8fb8, 0x9c98]);

// held — candidate bytes kept across a chunk boundary while the shape is
// still refutable ("AFK", "AFK▶ #2", a digit run …). Bounded: only a marker
// prefix plus its number can be held. null = plain scanning.
let held = null;

// midRecord — the stream position sits inside an unterminated record (bytes
// emitted since the last newline, input or inserted). The tail joins at a
// byte edge the reader cannot classify, so it assumes a record start — the
// same assumption awk's first record makes. A cut-free marker mid-record
// must be preceded by a newline, or the cut record concatenates onto the
// fused prose and the awk sees one prose-headed record (no shape match).
let midRecord = false;

function emit(buf) {
  if (buf.length > 0) {
    stdout.write(buf);
    midRecord = buf[buf.length - 1] !== 0x0a;
  }
}

// walk(buf, s) — examine a candidate marker starting at index s (buf[s] is
// the 'A'). Returns:
//   { kind: "fail", fail }     bytes [s, fail) are prose — the scan resumes
//                              AT fail (that byte may itself start a marker);
//   { kind: "pending" }        the buffer ended before the shape could be
//                              confirmed or refuted — hold for the next chunk;
//   { kind: "complete", term } a full marker: AFK <glyph> ' ' '#' <digits>
//                              <terminator>; term is the terminator's index.
function walk(buf, s) {
  const n = buf.length;
  const at = (k) => (s + k < n ? buf[s + k] : -1);
  if (at(1) === -1 || at(2) === -1) return { kind: "pending" };
  if (buf[s + 1] !== 0x46) return { kind: "fail", fail: s + 1 }; // F
  if (buf[s + 2] !== 0x4b) return { kind: "fail", fail: s + 2 }; // K
  if (at(3) === -1 || at(4) === -1 || at(5) === -1) return { kind: "pending" };
  if (buf[s + 3] !== 0xe2 || !TAILS.has(buf[s + 4] * 256 + buf[s + 5]))
    return { kind: "fail", fail: s + 3 };                        // the glyph
  if (at(6) === -1) return { kind: "pending" };
  if (buf[s + 6] !== 0x20) return { kind: "fail", fail: s + 6 }; // ' '
  if (at(7) === -1) return { kind: "pending" };
  if (buf[s + 7] !== 0x23) return { kind: "fail", fail: s + 7 }; // '#'
  let j = s + 8;
  let digits = 0;
  while (j < n && buf[j] >= 0x30 && buf[j] <= 0x39) { j += 1; digits += 1; }
  if (digits === 0) return j >= n ? { kind: "pending" } : { kind: "fail", fail: j };
  if (j >= n) return { kind: "pending" };   // the number may continue — hold
  return { kind: "complete", term: j };
}

function handle(chunk) {
  const buf = held ? Buffer.concat([held, chunk]) : chunk;
  held = null;
  const n = buf.length;
  let i = 0;
  while (i < n) {
    const a = buf.indexOf(0x41, i);   // 0x41 = 'A' — the only first byte
    if (a === -1) {
      emit(buf.subarray(i));
      return;
    }
    emit(buf.subarray(i, a));
    i = a;
    const m = walk(buf, i);
    if (m.kind === "fail") {
      emit(buf.subarray(i, m.fail));  // the candidate was prose — pass it through verbatim
      i = m.fail;                     // re-examine the deviating byte (it may itself start a marker)
      continue;
    }
    if (m.kind === "pending") {
      held = Buffer.from(buf.subarray(i));
      return;
    }
    // Complete marker. Cut the record free at the chunk edge — everything
    // received so far rides it (a map miss keeps its model-text fallback
    // exactly as the late render had it) — and terminate it, unless the real
    // newline is already here (then the record passes whole, byte-identical,
    // just earlier). Mid-record, the unfused prose before the marker is
    // terminated first: the awk renders a shape only from a record start,
    // and without that cut the marker record would concatenate onto the
    // fused prose and stay dropped. The awk renders the banner; the fused
    // remainder never re-matches: exactly one render per marker.
    if (midRecord) emit(Buffer.from("\n"));
    const cut = buf[m.term] === 0x0a ? m.term + 1 : n;
    emit(buf.subarray(i, cut));
    if (cut === n && buf[n - 1] !== 0x0a) emit(Buffer.from("\n"));
    i = cut;
  }
}

stdout.on("error", () => process.exit(0));   // EPIPE — the select stage died; fail open, quietly
stdin.on("error", () => process.exit(0));
stdin.on("data", (chunk) => {
  handle(chunk);
  if (!stdout.writableNeedDrain) return;     // honor backpressure on a slow downstream
  stdin.pause();
  stdout.once("drain", () => stdin.resume());
});
stdin.on("end", () => {
  if (held) emit(held);                      // an unrefuted tail fragment passes raw — pre-#266 behavior
});
