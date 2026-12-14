import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { createHash } from "node:crypto";

const COMMIT = 1;
const OFS_DELTA = 6;
const REF_DELTA = 7;
export const MAX_EXTERNAL = 50;

const sha1 = (type, data) => {
  assert(typeof type === "string", `sha1 frames ${typeof type} into the object header, and parsePack frames every object it hashes as a commit`);
  assert(Buffer.isBuffer(data), `sha1 hashes ${typeof data}, and the object bytes it hashes come out of the pushed pack as a buffer`);
  return createHash("sha1").update(`${type} ${data.length}\0`).update(data).digest("hex");
};

function sizeVarint(buf, at) {
  assert(Buffer.isBuffer(buf), `sizeVarint reads ${typeof buf}, and applyDelta passes the delta bytes resolveDeltas lifted from the pushed pack`);
  assert(Number.isInteger(at) && at >= 0, `sizeVarint reads at offset ${at}, and applyDelta walks the delta forward from the offset its last read ended at`);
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
  assert(op >= 0 && op <= 255, `copyOp decoded op ${op}, and applyDelta passes the one byte it read from the delta`);
  assert(Number.isInteger(at) && at >= 0, `copyOp reads from offset ${at}, and applyDelta hands it the offset just past the op byte`);
  let off = 0, len = 0;
  for (let i = 0; i < 4; i++) if (op & (1 << i)) off += delta[at++] * 2 ** (8 * i);
  for (let i = 0; i < 3; i++) if (op & (0x10 << i)) len += delta[at++] * 2 ** (8 * i);
  return { piece: base.subarray(off, off + (len || 0x10000)), at };
}

export function applyDelta(base, delta) {
  assert(Buffer.isBuffer(base), `applyDelta copies from ${typeof base}, and resolveDeltas passes the base object it resolved inside the same pack`);
  assert(Buffer.isBuffer(delta), `applyDelta walks ${typeof delta}, and resolveDeltas passes the delta bytes the pushed pack carried`);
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
  assert(Buffer.isBuffer(pack), `objectHead reads ${typeof pack}, and readObject walks the pushed pack it was handed`);
  assert(Number.isInteger(at) && at >= 0, `objectHead reads at offset ${at}, and the offsets it gets are the pack positions parsePack walked to`);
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
  assert(Buffer.isBuffer(pack), `ofsBase reads ${typeof pack}, and readObject hands it the pushed pack its delta header sits in`);
  assert(Number.isInteger(start) && start >= 0, `ofsBase measures back from object start ${start}, and readObject hands it the offset the object begins at`);
  let b = pack[at++];
  let rel = b & 0x7f;
  while (b & 0x80) {
    b = pack[at++];
    rel = ((rel + 1) * 128) + (b & 0x7f);
  }
  return { base: start - rel, at };
}

function inflateAt(pack, at, size) {
  assert(Buffer.isBuffer(pack), `inflateAt inflates ${typeof pack}, and the bytes it inflates come from the pushed pack readObject walked`);
  assert(Number.isInteger(size) && size >= 0, `inflateAt inflates ${size} bytes, and readObject passes the size the object header declared`);
  const r = inflateSync(pack.subarray(at), { info: true, maxOutputLength: Math.max(size, 1) });
  if (r.buffer.length !== size) throw new Error(`inflateAt produced ${r.buffer.length} bytes at offset ${at} and the object header declares ${size}, not one size — readObject passes the size it read out of the pushed pack`);
  return { data: r.buffer, next: at + r.engine.bytesWritten };
}

function readObject(pack, start) {
  assert(Buffer.isBuffer(pack), `readObject reads ${typeof pack}, and parsePack walks the pushed pack it was handed`);
  assert(Number.isInteger(start) && start >= 0, `readObject starts at offset ${start}, and the offsets it gets are positions inside the pack`);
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
  assert(Buffer.isBuffer(pack), `parsePack walks ${typeof pack}, and descends passes the pack body after the push head`);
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
  assert(commits.size <= count, `parsePack kept ${commits.size} commits from a pack of ${count} objects, and more commits than objects would mean it invented a history`);
  return new Map([...commits].map(([sha, data]) => [sha, parentsOf(data)]));
}

function resolveDeltas(pending, byOffset, commits) {
  assert(Array.isArray(pending), `resolveDeltas resolves ${typeof pending}, and parsePack collects the deltas it could not resolve yet`);
  assert(byOffset instanceof Map && commits instanceof Map, `resolveDeltas resolves against ${typeof byOffset} and ${typeof commits}, and parsePack passes the maps it built from the pack`);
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
  assert(Buffer.isBuffer(data), `parentsOf reads ${typeof data}, and parsePack passes the commit bytes it read from the pack`);
  const header = data.toString("utf8").split("\n\n")[0];
  const parents = header.split("\n").filter((l) => l.startsWith("parent ")).map((l) => l.slice(7).trim());
  assert(parents.every((p) => p.length > 0), `parentsOf kept an empty parent, and an empty parent id would send the ancestry walk outside the pack for a commit that does not exist`);
  return parents;
}

export async function descends(pack, change, repo, isAncestor) {
  assert(Buffer.isBuffer(pack), `descends walks ${typeof pack}, and ancestryVerdict hands it the pack body after the push head`);
  assert(typeof isAncestor === "function", `descends asks ${typeof isAncestor} about the parents outside the pack, and ancestryVerdict hands it the github compare behind the request's credential`);
  const { old: oldId, new: newId } = change;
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
