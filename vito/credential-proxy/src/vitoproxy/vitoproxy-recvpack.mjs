import assert from "node:assert/strict";
import { repoOfPath, normalizeRepo } from "./vitoproxy-policy.mjs";
import { descends } from "./vitoproxy-packwalk.mjs";

const ZERO = "0".repeat(40);
export const MAX_HEAD = 64 * 1024;
export const MAX_PACK = 64 * 1024 * 1024;

export const POLICY = Object.freeze({
  "miguknamja/run-pi-in-colima": Object.freeze({ protect: Object.freeze(["refs/heads/main"]) }),
});

export function isReceivePack(method, path) {
  assert(typeof method === "string", `isReceivePack reads the request method as ${typeof method}, and vitoproxy-forward asks it of req.method of a request it is about to relay`);
  const receive = method === "POST" && String(path ?? "").split("?")[0].endsWith("/git-receive-pack");
  assert(typeof receive === "boolean", `isReceivePack answers ${typeof receive} for the path ${JSON.stringify(path)}, and a request either is a push or it is not`);
  return receive;
}

export function parseHead(buf) {
  assert(buf instanceof Uint8Array, `parseHead reads ${typeof buf} as a head, and its caller concatenates the chunks the request held into one buffer`);
  const cmds = [];
  let i = 0;
  while (i + 4 <= buf.length) {
    const hex = buf.subarray(i, i + 4).toString("latin1");
    if (!/^[0-9a-f]{4}$/.test(hex)) return { error: "bad pkt-line length" };
    const len = parseInt(hex, 16);
    if (len === 0) return { cmds, headLen: i + 4 };
    if (len < 4 || i + len > MAX_HEAD) return { error: "bad or oversized pkt-line" };
    if (i + len > buf.length) return { more: true };
    const line = buf.subarray(i + 4, i + len).toString("utf8").split("\0")[0].replace(/\n$/, "");
    i += len;
    assert(i <= MAX_HEAD, `parseHead stepped to byte ${i} of a head capped at ${MAX_HEAD}, and the pkt-line length is refused before it can carry the head past that cap`);
    if (line.startsWith("shallow ")) continue;
    const m = /^([0-9a-f]{40}) ([0-9a-f]{40}) (\S+)$/.exec(line);
    if (!m) return { error: "unreadable command" };
    cmds.push({ old: m[1], new: m[2], ref: m[3] });
  }
  return { more: true };
}

export function judgeCommands(repo, cmds, policy = POLICY) {
  assert(Array.isArray(cmds), `judgeCommands weighs ${typeof cmds}, and verdictOf hands it the cmds a parsed head holds`);
  assert(policy instanceof Object, `judgeCommands weighs commands against ${typeof policy}, and a caller hands it POLICY or the grants-built rules`);
  const rule = policy[normalizeRepo(repo ?? "")];
  if (!rule) return {};
  const guarded = cmds.filter((c) => rule.protect.includes(c.ref));
  const hit = guarded.find((c) => c.new === ZERO);
  if (hit) return { refuse: `delete of ${hit.ref}` };
  const check = guarded.filter((c) => c.old !== ZERO);
  assert(check.every((c) => typeof c.ref === "string"), `judgeCommands kept ${check.length} of ${guarded.length} protected commands to check, and a command names the ref it updates`);
  return { check };
}

function withHeadLen(verdict, headLen) {
  assert(Number.isSafeInteger(headLen), `withHeadLen carries the head length ${JSON.stringify(headLen)}, and parseHead reports the byte the commands end at`);
  const shaped = verdict.check?.length > 0 ? { ...verdict, headLen } : verdict;
  assert(shaped === verdict || shaped.headLen === headLen, `withHeadLen answers a verdict whose head length is not the ${headLen} it was handed, so the pack would be read from the wrong byte`);
  return shaped;
}

function verdictOf(held, repo, final, policy) {
  assert(held instanceof Uint8Array, `verdictOf parses ${typeof held} as the held body, and headVerdict concatenates the request's chunks into one buffer`);
  assert(typeof final === "boolean", `verdictOf judges ${typeof final} for the end of the body, and step passes false per chunk and true once the request ends`);
  const head = parseHead(held);
  if (head.error) return { refuse: `unparseable push: ${head.error}` };
  if (head.more) return final ? { refuse: "unparseable push: truncated head" } : null;
  if (head.cmds.length > 0) return withHeadLen(judgeCommands(repo, head.cmds, policy), head.headLen);
  if (held.length > head.headLen) return { refuse: "unparseable push: no commands" };
  return final ? { ended: true } : null;
}

export async function ancestryVerdict(repo, checks, pack, isAncestor) {
  assert(Array.isArray(checks), `ancestryVerdict's checks is ${typeof checks}, not an array of commands — settle hands it the commands judgeCommands kept`);
  assert(pack instanceof Uint8Array, `ancestryVerdict's pack is ${typeof pack}, not the bytes of the pushed pack — settle hands it the body after the head`);
  assert(typeof isAncestor === "function", `ancestryVerdict's isAncestor is ${typeof isAncestor}, not a function — inspectPush hands it the compare the request's credential answers`);
  for (const c of checks) {
    try {
      if (!(await descends(pack, c, repo, isAncestor))) return { refuse: `force-push of ${c.ref}` };
    } catch (e) {
      return { refuse: `ancestry check failed (${e.message}) for ${c.ref}` };
    }
  }
  return {};
}

async function settle(repo, verdict, held, isAncestor) {
  assert(verdict instanceof Object, `settle settles ${typeof verdict}, and answerPush is the only path that hands it a verdict`);
  assert(held instanceof Uint8Array, `settle checks the ancestry of ${typeof held}, and answerPush concatenates the chunks the request delivered`);
  const checks = verdict.check ?? [];
  if (checks.length === 0) return verdict;
  return await ancestryVerdict(repo, checks, held.subarray(verdict.headLen), isAncestor);
}

async function answerPush(hold, verdict) {
  assert(verdict instanceof Object, `answerPush settles ${typeof verdict}, and every exit from the held head hands it a verdict`);
  const held = Buffer.concat(hold.chunks);
  const shape = { held, ended: hold.ended || Boolean(verdict.ended) };
  let final;
  try {
    final = await settle(hold.repo, verdict, held, hold.isAncestor);
  } catch {
    final = { refuse: "push check failed" };
  }
  assert(final instanceof Object, `answerPush answers the push with ${typeof final}, and settle gives the verdict or the catch builds the refusal`);
  hold.onVerdict({ ...final, ...shape });
}

function headVerdict(chunks, size, ctx) {
  const bad = chunks.findIndex((c) => !(c instanceof Uint8Array));
  assert(bad === -1, `headVerdict got a chunk at index ${bad} that is ${typeof chunks[bad]}, not the bytes of a chunk — step passes the chunks onData buffered off the request`);
  assert(Number.isSafeInteger(size), `headVerdict weighs ${JSON.stringify(size)}, which is no safe integer byte count — size totals the lengths of those chunks`);
  if (size > MAX_HEAD) return { refuse: "unparseable push: oversized head" };
  return verdictOf(Buffer.concat(chunks), ctx.repo, ctx.final, ctx.policy);
}

export function inspectPush(req, path, onVerdict, options = {}) {
  assert(options instanceof Object, `inspectPush takes its ancestry and its policy as ${JSON.stringify(options)}, and its caller hands it one object naming them or nothing at all`);
  assert(typeof req.on === "function", `inspectPush arms ${typeof req} for the body, and vitoproxy-forward hands it the request it is about to relay`);
  assert(typeof onVerdict === "function", `inspectPush answers its verdict to ${typeof onVerdict}, and the caller either forwards the held body or refuses it`);
  const { isAncestor, policy = POLICY } = options;
  assert(policy instanceof Object, `inspectPush weighs commands against ${typeof policy}, and a caller hands it POLICY or the grants-built rules`);
  const hold = { repo: repoOfPath(path), chunks: [], isAncestor, policy, onVerdict, ended: false };
  let size = 0;
  let off = null;
  let pending = null;
  const finish = (verdict) => {
    assert(verdict instanceof Object, `finish closes the push on ${typeof verdict}, and step, onData, onEnd and onError all hand it a verdict`);
    assert(typeof req.pause === "function", `finish pauses ${typeof req}, and the request stops delivering the moment a verdict is out`);
    off();
    req.pause();
    void answerPush(hold, verdict);
  };
  const step = (final) => {
    assert(typeof final === "boolean", `step judges ${typeof final} for the end of the body, and onData reports a chunk while onEnd reports the whole body`);
    const verdict = headVerdict(hold.chunks, size, { repo: hold.repo, final, policy });
    if (!verdict) return;
    assert(verdict instanceof Object, `step holds ${typeof verdict} as a verdict, and headVerdict answers a verdict or the null of a head still arriving`);
    if (verdict.check?.length > 0 && !final) pending = verdict;
    else finish(verdict);
  };
  const onData = (chunk) => {
    assert(chunk instanceof Uint8Array, `onData got ${typeof chunk} to buffer, which is no Uint8Array of bytes — the request delivers the body as buffers`);
    hold.chunks.push(chunk);
    size += chunk.length;
    assert(Number.isSafeInteger(size), `onData counted the held push at ${size}, which is no safe integer byte count — size totals the lengths of the chunks it buffered`);
    if (!pending) return step(false);
    if (size > MAX_PACK) finish({ refuse: "push too large to check against a protected ref" });
  };
  const onEnd = () => {
    const bad = hold.chunks.findIndex((c) => !(c instanceof Uint8Array));
    assert(bad === -1, `onEnd closed on a chunk at index ${bad} that is ${typeof hold.chunks[bad]}, not the bytes of a chunk — onData buffered the chunks the request delivered`);
    assert(Number.isSafeInteger(size), `onEnd closed a body counted at ${size}, which is no safe integer byte count — size totals the lengths of the chunks it added up`);
    hold.ended = true;
    if (pending) finish(pending);
    else step(true);
  };
  const onError = () => {
    const bad = hold.chunks.findIndex((c) => !(c instanceof Uint8Array));
    assert(bad === -1, `onError refused a chunk at index ${bad} that is ${typeof hold.chunks[bad]}, not the bytes of a chunk — onData buffered the chunks the request delivered`);
    assert(Number.isSafeInteger(size), `onError refused a push counted at ${size}, which is no safe integer byte count — size totals the lengths of the chunks it added up`);
    finish({ refuse: "unparseable push: request error" });
  };
  off = () => {
    req.off("data", onData);
    req.off("end", onEnd);
    req.off("error", onError);
    off = () => {};
  };
  const encoding = req.headers["content-encoding"];
  if (encoding) return queueMicrotask(() => finish({ refuse: `unparseable push: content-encoding ${encoding}` }));
  req.on("data", onData);
  req.on("end", onEnd);
  req.on("error", onError);
}
