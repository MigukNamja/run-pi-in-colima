import { repoOfPath, normalizeRepo } from "./vitoproxy-policy.mjs";
import { descends } from "./vitoproxy-packwalk.mjs";

const ZERO = "0".repeat(40);
export const MAX_HEAD = 64 * 1024;
export const MAX_PACK = 64 * 1024 * 1024;

export const POLICY = Object.freeze({
  "miguknamja/run-pi-in-colima": Object.freeze({ protect: Object.freeze(["refs/heads/main"]) }),
});

export function isReceivePack(method, path) {
  return method === "POST" && String(path ?? "").split("?")[0].endsWith("/git-receive-pack");
}

export function parseHead(buf) {
  const cmds = [];
  let i = 0;
  for (;;) {
    if (i + 4 > buf.length) return { more: true };
    const hex = buf.subarray(i, i + 4).toString("latin1");
    if (!/^[0-9a-f]{4}$/.test(hex)) return { error: "bad pkt-line length" };
    const len = parseInt(hex, 16);
    if (len === 0) return { cmds, headLen: i + 4 };
    if (len < 4 || i + len > MAX_HEAD) return { error: "bad or oversized pkt-line" };
    if (i + len > buf.length) return { more: true };
    const line = buf.subarray(i + 4, i + len).toString("utf8").split("\0")[0].replace(/\n$/, "");
    i += len;
    if (line.startsWith("shallow ")) continue;
    const m = /^([0-9a-f]{40}) ([0-9a-f]{40}) (\S+)$/.exec(line);
    if (!m) return { error: "unreadable command" };
    cmds.push({ old: m[1], new: m[2], ref: m[3] });
  }
}

export function judge(repo, cmds, policy = POLICY) {
  const rule = policy[normalizeRepo(repo ?? "")];
  if (!rule) return {};
  const guarded = cmds.filter((c) => rule.protect.includes(c.ref));
  const hit = guarded.find((c) => c.new === ZERO);
  if (hit) return { refuse: `delete of ${hit.ref}` };
  return { check: guarded.filter((c) => c.old !== ZERO) };
}

function withHeadLen(verdict, headLen) {
  return verdict.check?.length > 0 ? { ...verdict, headLen } : verdict;
}

function verdictOf(held, repo, final, policy) {
  const head = parseHead(held);
  if (head.error) return { refuse: `unparseable push: ${head.error}` };
  if (head.more) return final ? { refuse: "unparseable push: truncated head" } : null;
  if (head.cmds.length > 0) return withHeadLen(judge(repo, head.cmds, policy), head.headLen);
  if (held.length > head.headLen) return { refuse: "unparseable push: no commands" };
  return final ? { ended: true } : null;
}

export async function ancestryVerdict(repo, checks, pack, isAncestor) {
  for (const c of checks) {
    try {
      if (!(await descends(pack, c.old, c.new, repo, isAncestor))) return { refuse: `force-push of ${c.ref}` };
    } catch (e) {
      return { refuse: `ancestry check failed (${e.message}) for ${c.ref}` };
    }
  }
  return {};
}

async function settle(repo, verdict, held, isAncestor) {
  try {
    const checks = verdict.check ?? [];
    if (checks.length === 0) return verdict;
    return await ancestryVerdict(repo, checks, held.subarray(verdict.headLen), isAncestor);
  } catch {
    return { refuse: "push check failed" };
  }
}

function headVerdict(chunks, size, ctx) {
  if (size > MAX_HEAD) return { refuse: "unparseable push: oversized head" };
  return verdictOf(Buffer.concat(chunks), ctx.repo, ctx.final, ctx.policy);
}

export function inspectPush(req, path, onVerdict, ...checks) {
  const [isAncestor, policy = POLICY] = checks;
  const repo = repoOfPath(path);
  const chunks = [];
  let size = 0;
  let ended = false;
  let off = null;
  let pending = null;
  const decide = async (verdict) => {
    const held = Buffer.concat(chunks);
    const shape = { held, ended: ended || Boolean(verdict.ended) };
    let final;
    try {
      final = await settle(repo, verdict, held, isAncestor);
    } catch {
      final = { refuse: "push check failed" };
    }
    onVerdict({ ...final, ...shape });
  };
  const finish = (verdict) => {
    off();
    req.pause();
    void decide(verdict);
  };
  const step = (final) => {
    const verdict = headVerdict(chunks, size, { repo, final, policy });
    if (!verdict) return;
    if (verdict.check?.length > 0 && !final) pending = verdict;
    else finish(verdict);
  };
  const onData = (chunk) => {
    chunks.push(chunk);
    size += chunk.length;
    if (!pending) return step(false);
    if (size > MAX_PACK) finish({ refuse: "push too large to check against a protected ref" });
  };
  const onEnd = () => {
    ended = true;
    if (pending) finish(pending);
    else step(true);
  };
  const onError = () => finish({ refuse: "unparseable push: request error" });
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
