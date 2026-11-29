import { deflateSync } from "node:zlib";
import { createHash } from "node:crypto";

const sha1 = (type, data) => createHash("sha1").update(`${type} ${data.length}\0`).update(data).digest("hex");

export function commit(parents, msg) {
  const data = Buffer.from(`tree ${"0".repeat(40)}\n${parents.map((p) => `parent ${p}\n`).join("")}author t <t> 1 +0000\ncommitter t <t> 1 +0000\n\n${msg}\n`);
  return { type: 1, data, sha: sha1("commit", data) };
}

function sizeBytes(n) {
  const out = [];
  do {
    out.push((n & 0x7f) | (n > 0x7f ? 0x80 : 0));
    n = Math.floor(n / 128);
  } while (n > 0);
  return Buffer.from(out);
}

function head(type, size) {
  const out = [(type << 4) | (size & 15) | (size > 15 ? 0x80 : 0)];
  let rest = Math.floor(size / 16);
  while (rest > 0) {
    out.push((rest & 0x7f) | (rest > 0x7f ? 0x80 : 0));
    rest = Math.floor(rest / 128);
  }
  return Buffer.from(out);
}

function ofsBytes(rel) {
  const out = [rel & 0x7f];
  for (rel = Math.floor(rel / 128); rel > 0; rel = Math.floor((rel - 1) / 128)) out.unshift(0x80 | ((rel - 1) & 0x7f));
  return Buffer.from(out);
}

export function deltaOf(base, target, prefix) {
  const tail = target.subarray(prefix);
  const ops = [Buffer.from([0x90, prefix])];
  for (let i = 0; i < tail.length; i += 100) {
    const piece = tail.subarray(i, i + 100);
    ops.push(Buffer.from([piece.length]), piece);
  }
  return Buffer.concat([sizeBytes(base.length), sizeBytes(target.length), ...ops]);
}

export function ofsDelta(baseIndex, delta, target) {
  return { ofsOf: baseIndex, delta, sha: sha1("commit", target) };
}

export function pack(objs) {
  const parts = [Buffer.from("PACK"), Buffer.from([0, 0, 0, 2]), Buffer.from([0, 0, 0, objs.length])];
  const starts = [];
  let at = 12;
  for (const o of objs) {
    starts.push(at);
    const piece = o.ofsOf === undefined
      ? Buffer.concat([head(o.type, o.data.length), deflateSync(o.data)])
      : Buffer.concat([head(6, o.delta.length), ofsBytes(at - starts[o.ofsOf]), deflateSync(o.delta)]);
    parts.push(piece);
    at += piece.length;
  }
  return Buffer.concat([...parts, Buffer.alloc(20)]);
}
