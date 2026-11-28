import { repoOfPath, normalizeRepo } from "./vitoproxy-policy.mjs";

const ZERO = "0".repeat(40);
export const MAX_HEAD = 64 * 1024;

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

export function judge(repo, cmds) {
  const rule = POLICY[normalizeRepo(repo ?? "")];
  if (!rule) return null;
  const hit = cmds.find((c) => rule.protect.includes(c.ref) && c.new === ZERO);
  return hit ? `delete of ${hit.ref}` : null;
}

function verdictOf(held, repo, final) {
  const head = parseHead(held);
  if (head.error) return { refuse: `unparseable push: ${head.error}` };
  if (head.more) return final ? { refuse: "unparseable push: truncated head" } : null;
  if (head.cmds.length > 0) {
    const why = judge(repo, head.cmds);
    return why ? { refuse: why } : {};
  }
  if (held.length > head.headLen) return { refuse: "unparseable push: no commands" };
  return final ? { ended: true } : null;
}

export function inspectPush(req, path, onVerdict) {
  const repo = repoOfPath(path);
  const chunks = [];
  let size = 0;
  let ended = false;
  let off = null;
  const finish = (verdict) => {
    off();
    req.pause();
    onVerdict({ ...verdict, held: Buffer.concat(chunks), ended: ended || Boolean(verdict.ended) });
  };
  const step = (final) => {
    const verdict = size > MAX_HEAD ? { refuse: "unparseable push: oversized head" } : verdictOf(Buffer.concat(chunks), repo, final);
    if (verdict) finish(verdict);
  };
  const onData = (chunk) => {
    chunks.push(chunk);
    size += chunk.length;
    step(false);
  };
  const onEnd = () => {
    ended = true;
    step(true);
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
