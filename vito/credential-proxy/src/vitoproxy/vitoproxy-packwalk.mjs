import { inflateSync } from "node:zlib";
import { createHash } from "node:crypto";

const COMMIT = 1;
const OFS_DELTA = 6;
const REF_DELTA = 7;
export const MAX_EXTERNAL = 50;

const sha1 = (type, data) => createHash("sha1").update(`${type} ${data.length}\0`).update(data).digest("hex");

function sizeVarint(buf, at) {
  let n = 0, shift = 0, b;
  do {
    b = buf[at++];
    if (b === undefined) throw new Error(`sizeVarint read past the end of the ${buf.length}-byte delta at offset ${at - 1}, not a varint inside the delta — applyDelta passes the delta bytes resolveDeltas lifted from the pushed pack`);
    n += (b & 0x7f) * 2 ** shift;
    shift += 7;
  } while (b & 0x80);
  return [n, at];
}

function copyOp(base, delta, op, at) {
  let off = 0, len = 0;
  for (let i = 0; i < 4; i++) if (op & (1 << i)) off += delta[at++] * 2 ** (8 * i);
  for (let i = 0; i < 3; i++) if (op & (0x10 << i)) len += delta[at++] * 2 ** (8 * i);
  return { piece: base.subarray(off, off + (len || 0x10000)), at };
}

export function applyDelta(base, delta) {
  let [srcSize, at] = sizeVarint(delta, 0);
  let dstSize;
  [dstSize, at] = sizeVarint(delta, at);
  if (srcSize !== base.length) throw new Error(`applyDelta got a base of ${base.length} bytes and a delta declaring ${srcSize}, not one size — resolveDeltas passes the base object it found in the same pack`);
  const out = [];
  while (at < delta.length) {
    const op = delta[at++];
    if (op & 0x80) {
      const copy = copyOp(base, delta, op, at);
      out.push(copy.piece);
      at = copy.at;
    } else if (op) {
      out.push(delta.subarray(at, at + op));
      at += op;
    } else throw new Error(`applyDelta read a 0 delta op at offset ${at - 1}, not a copy or an insert of 1 to 127 bytes — the op comes from the delta bytes resolveDeltas passes`);
  }
  const data = Buffer.concat(out);
  if (data.length !== dstSize) throw new Error(`applyDelta rebuilt ${data.length} bytes and the delta header declares ${dstSize}, not one size — resolveDeltas passes the delta bytes of the pushed pack`);
  return data;
}

function objectHead(pack, at) {
  let b = pack[at++];
  const type = (b >> 4) & 7;
  let size = b & 15, shift = 4;
  while (b & 0x80) {
    b = pack[at++];
    size += (b & 0x7f) * 2 ** shift;
    shift += 7;
  }
  return { type, size, at };
}

function ofsBase(pack, at, start) {
  let b = pack[at++];
  let rel = b & 0x7f;
  while (b & 0x80) {
    b = pack[at++];
    rel = ((rel + 1) * 128) + (b & 0x7f);
  }
  return { base: start - rel, at };
}

function inflateAt(pack, at, size) {
  const r = inflateSync(pack.subarray(at), { info: true, maxOutputLength: Math.max(size, 1) });
  if (r.buffer.length !== size) throw new Error(`inflateAt produced ${r.buffer.length} bytes at offset ${at} and the object header declares ${size}, not one size — readObject passes the size it read out of the pushed pack`);
  return { data: r.buffer, next: at + r.engine.bytesWritten };
}

function readObject(pack, start) {
  const head = objectHead(pack, start);
  let at = head.at;
  const obj = { type: head.type };
  if (head.type === OFS_DELTA) ({ base: obj.baseAt, at } = ofsBase(pack, at, start));
  else if (head.type === REF_DELTA) {
    obj.baseSha = pack.subarray(at, at + 20).toString("hex");
    at += 20;
  } else if (head.type < 1 || head.type > 4) throw new Error(`readObject found object type ${head.type} at offset ${start}, not 1 to 4 or a delta of type 6 or 7 — objectHead read the type out of the pushed pack`);
  const { data, next } = inflateAt(pack, at, head.size);
  return { obj: { ...obj, data }, next };
}

export function parsePack(pack) {
  if (pack.length < 12 || pack.subarray(0, 4).toString("latin1") !== "PACK" || pack.readUInt32BE(4) !== 2) throw new Error(`parsePack got ${pack.length} bytes that do not open with PACK and version 2, not a version 2 pack — descends passes the pack body after the push head`);
  const count = pack.readUInt32BE(8);
  const commits = new Map();
  const byOffset = new Map();
  const pending = [];
  let at = 12;
  for (let i = 0; i < count; i++) {
    const start = at;
    const { obj, next } = readObject(pack, start);
    at = next;
    if (obj.type === COMMIT) byOffset.set(start, obj.data);
    else if (obj.type >= OFS_DELTA) pending.push({ ...obj, start });
  }
  for (const [, data] of byOffset) commits.set(sha1("commit", data), data);
  resolveDeltas(pending, byOffset, commits);
  return new Map([...commits].map(([sha, data]) => [sha, parentsOf(data)]));
}

function resolveDeltas(pending, byOffset, commits) {
  let left = pending;
  for (let progress = true; progress && left.length > 0;) {
    progress = false;
    left = left.filter((d) => {
      const base = d.type === OFS_DELTA ? byOffset.get(d.baseAt) : commits.get(d.baseSha);
      if (!base) return true;
      const data = applyDelta(base, d.data);
      byOffset.set(d.start, data);
      commits.set(sha1("commit", data), data);
      progress = true;
      return false;
    });
  }
}

function parentsOf(data) {
  const header = data.toString("utf8").split("\n\n")[0];
  return header.split("\n").filter((l) => l.startsWith("parent ")).map((l) => l.slice(7).trim());
}

export async function descends(pack, oldId, newId, repo, isAncestor) {
  const commits = parsePack(pack);
  const seen = new Set();
  const external = new Set();
  const stack = [newId];
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === oldId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    if (commits.has(id)) stack.push(...commits.get(id));
    else external.add(id);
  }
  if (external.size > MAX_EXTERNAL) throw new Error(`more than ${MAX_EXTERNAL} parents outside the pack`);
  for (const id of external) if (await isAncestor(repo, oldId, id)) return true;
  return false;
}
