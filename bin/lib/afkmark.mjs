#!/usr/bin/env node
import { stdin, stdout } from "node:process";

const TAILS = new Set([0x96b6, 0x9c94, 0x8fb8, 0x9c98]);

let held = null;

let midRecord = false;

function emit(buf) {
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
  const at = (k) => (s + k < n ? buf[s + k] : -1);
  for (const step of FIXED_STEPS) {
    if (step.need.some((k) => at(k) === -1)) return { kind: "pending" };
    if (!step.matches(buf, s)) return { kind: "fail", fail: s + step.fail };
  }
  return null;
}

function walkDigits(buf, s, n) {
  let j = s + 8;
  let digits = 0;
  while (j < n && buf[j] >= 0x30 && buf[j] <= 0x39) { j += 1; digits += 1; }
  if (digits === 0) return j >= n ? { kind: "pending" } : { kind: "fail", fail: j };
  if (j >= n) return { kind: "pending" };
  return { kind: "complete", term: j };
}

function walk(buf, s) {
  const fixed = walkFixed(buf, s, buf.length);
  if (fixed) return fixed;
  return walkDigits(buf, s, buf.length);
}

function consume(buf, i) {
  const n = buf.length;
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
  const buf = held ? Buffer.concat([held, chunk]) : chunk;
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
