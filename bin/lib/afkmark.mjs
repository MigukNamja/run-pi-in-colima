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

function walk(buf, s) {
  const n = buf.length;
  const at = (k) => (s + k < n ? buf[s + k] : -1);
  if (at(1) === -1 || at(2) === -1) return { kind: "pending" };
  if (buf[s + 1] !== 0x46) return { kind: "fail", fail: s + 1 };
  if (buf[s + 2] !== 0x4b) return { kind: "fail", fail: s + 2 };
  if (at(3) === -1 || at(4) === -1 || at(5) === -1) return { kind: "pending" };
  if (buf[s + 3] !== 0xe2 || !TAILS.has(buf[s + 4] * 256 + buf[s + 5]))
    return { kind: "fail", fail: s + 3 };
  if (at(6) === -1) return { kind: "pending" };
  if (buf[s + 6] !== 0x20) return { kind: "fail", fail: s + 6 };
  if (at(7) === -1) return { kind: "pending" };
  if (buf[s + 7] !== 0x23) return { kind: "fail", fail: s + 7 };
  let j = s + 8;
  let digits = 0;
  while (j < n && buf[j] >= 0x30 && buf[j] <= 0x39) { j += 1; digits += 1; }
  if (digits === 0) return j >= n ? { kind: "pending" } : { kind: "fail", fail: j };
  if (j >= n) return { kind: "pending" };
  return { kind: "complete", term: j };
}

function handle(chunk) {
  const buf = held ? Buffer.concat([held, chunk]) : chunk;
  held = null;
  const n = buf.length;
  let i = 0;
  while (i < n) {
    const a = buf.indexOf(0x41, i);
    if (a === -1) {
      emit(buf.subarray(i));
      return;
    }
    emit(buf.subarray(i, a));
    i = a;
    const m = walk(buf, i);
    if (m.kind === "fail") {
      emit(buf.subarray(i, m.fail));
      i = m.fail;
      continue;
    }
    if (m.kind === "pending") {
      held = Buffer.from(buf.subarray(i));
      return;
    }
    if (midRecord) emit(Buffer.from("\n"));
    const cut = buf[m.term] === 0x0a ? m.term + 1 : n;
    emit(buf.subarray(i, cut));
    if (cut === n && buf[n - 1] !== 0x0a) emit(Buffer.from("\n"));
    i = cut;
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
