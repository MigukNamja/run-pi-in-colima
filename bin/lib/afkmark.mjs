#!/usr/bin/env node
import assert from "node:assert";
import { stdin, stdout } from "node:process";

const TAILS = new Set([0x96b6, 0x9c94, 0x8fb8, 0x9c98]);

let held = null;

let midRecord = false;

function emit(buf) {
  assert(Buffer.isBuffer(buf), `a record leaves for stdout as bytes, got ${typeof buf}`);
  assert(Number.isInteger(buf.length), `a record carries ${buf.length} bytes to stdout`);
  if (buf.length > 0) {
    stdout.write(buf);
    midRecord = buf[buf.length - 1] !== 0x0a;
  }
}

const FIXED_STEPS = [
  { need: [1, 2], matches: (buf, s) => buf[s + 1] === 0x46, fail: 1 },
  { need: [], matches: (buf, s) => buf[s + 2] === 0x4b, fail: 2 },
  { need: [3, 4, 5], matches: (buf, s) => buf[s + 3] === 0xe2 && TAILS.has(buf[s + 4] * 256 + buf[s + 5]), fail: 3 },
  { need: [6], matches: (buf, s) => buf[s + 6] === 0x20, fail: 6 },
  { need: [7], matches: (buf, s) => buf[s + 7] === 0x23, fail: 7 },
];

function walkFixed(buf, s, n) {
  assert(Number.isInteger(s), `the fixed markers are read from byte ${s}`);
  assert(n <= buf.length, `the fixed markers stop at byte ${n} of ${buf.length}`);
  for (const step of FIXED_STEPS) {
    const { need, matches, fail } = step;
    if (need.some((k) => s + k >= n)) return { kind: "pending" };
    if (!matches(buf, s)) return { kind: "fail", fail: s + fail };
  }
  return null;
}

function walkDigits(buf, s, n) {
  assert(n <= buf.length, `the digits are counted up to byte ${n} of ${buf.length}`);
  let j = s + 8;
  let digits = 0;
  while (j < n && buf[j] >= 0x30 && buf[j] <= 0x39) { j += 1; digits += 1; }
  assert(digits <= n, `the digit walk counted ${digits} digits inside ${n} bytes`);
  if (digits === 0) return j >= n ? { kind: "pending" } : { kind: "fail", fail: j };
  if (j >= n) return { kind: "pending" };
  return { kind: "complete", term: j };
}

function walk(buf, s) {
  assert(Buffer.isBuffer(buf), `a record is walked as bytes, got ${typeof buf}`);
  assert(Number.isInteger(s), `a record is walked from byte ${s}`);
  const fixed = walkFixed(buf, s, buf.length);
  if (fixed) return fixed;
  return walkDigits(buf, s, buf.length);
}

function consume(buf, i) {
  const n = buf.length;
  assert(Number.isInteger(i), `a record starts at byte ${i}`);
  assert(i < n, `the record starts at byte ${i} inside ${n} bytes`);
  const m = walk(buf, i);
  if (m.kind === "fail") {
    emit(buf.subarray(i, m.fail));
    return m.fail;
  }
  if (m.kind === "pending") {
    held = Buffer.from(buf.subarray(i));
    return -1;
  }
  if (midRecord) emit(Buffer.from("\n"));
  const cut = buf[m.term] === 0x0a ? m.term + 1 : n;
  emit(buf.subarray(i, cut));
  if (cut === n && buf[n - 1] !== 0x0a) emit(Buffer.from("\n"));
  return cut;
}

function handle(chunk) {
  assert(Buffer.isBuffer(chunk), `a chunk arrives from stdin as bytes, got ${typeof chunk}`);
  const buf = held ? Buffer.concat([held, chunk]) : chunk;
  assert(buf.length >= chunk.length, `the held tail and the chunk walk as ${buf.length} bytes over the chunk's own ${chunk.length}`);
  held = null;
  let i = 0;
  while (i < buf.length) {
    const a = buf.indexOf(0x41, i);
    if (a === -1) {
      emit(buf.subarray(i));
      return;
    }
    emit(buf.subarray(i, a));
    const next = consume(buf, a);
    if (next === -1) return;
    i = next;
  }
}

stdout.on("error", () => process.exit(0));
stdin.on("error", () => process.exit(0));
stdin.on("data", (chunk) => {
  handle(chunk);
  if (!stdout.writableNeedDrain) return;
  stdin.pause();
  stdout.once("drain", () => stdin.resume());
});
stdin.on("end", () => {
  if (held) emit(held);
});
