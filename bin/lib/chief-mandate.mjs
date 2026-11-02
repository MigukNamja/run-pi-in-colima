import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

export const MANDATE_ACTIVE = "active";
export const MANDATE_STALE = "stale";
export const MANDATE_REVOKED = "revoked";
export const MANDATE_STATUSES = new Set([MANDATE_ACTIVE, MANDATE_STALE, MANDATE_REVOKED]);
export const MANDATE_SCOPE = new Set(["prompt", "read", "backfill"]);
export const DEFAULT_SKEW_WINDOW_MS = 120000;
export const LEDGER_GENESIS = "0".repeat(64);

export function sha256Hex(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

export function canonicalizeSessionPath(candidate, roots) {
  if (typeof candidate !== "string" || candidate.length === 0 || !Array.isArray(roots) || roots.length === 0) {
    return { ok: false, reason: "path-and-roots-required" };
  }
  const realRoots = [];
  for (const root of roots) {
    if (typeof root !== "string" || root.length === 0) continue;
    try {
      const real = realpathSync(root);
      if (!realRoots.some((r) => r.real === real)) realRoots.push({ orig: root, real });
    } catch {
    }
  }
  if (realRoots.length === 0) return { ok: false, reason: "no-readable-roots" };
  const resolved = resolve(candidate);
  try {
    const realPath = realpathSync(resolved);
    for (const { real } of realRoots) {
      if (realPath.startsWith(real + sep)) return { ok: true, path: realPath };
    }
    return { ok: false, reason: "outside-allowlist" };
  } catch {
  }
  for (const { orig, real } of realRoots) {
    let anchored = null;
    if (resolved.startsWith(real + sep)) anchored = resolved;
    else if (resolved === orig || resolved.startsWith(orig + sep)) anchored = real + resolved.slice(orig.length);
    if (anchored === null) continue;
    try {
      const parentReal = realpathSync(dirname(anchored));
      if (parentReal.startsWith(real + sep)) return { ok: true, path: anchored };
    } catch {
    }
  }
  return { ok: false, reason: "outside-allowlist" };
}

export function prefixDigest(bytes, offset) {
  const n = Number(offset);
  if (!Number.isInteger(n) || n < 0) return { ok: false, reason: "bad-offset" };
  if (!bytes || bytes.length < n) return { ok: false, reason: "short-prefix" };
  return { ok: true, digest: sha256Hex(bytes.subarray(0, n)) };
}

export function prefixCheck(bytes, anchor) {
  if (!anchor || !Number.isInteger(anchor.offset) || anchor.offset < 0 || typeof anchor.digest !== "string") {
    return { ok: false, reason: "bad-anchor" };
  }
  const len = bytes ? bytes.length : 0;
  if (len < anchor.offset) return { ok: false, reason: "shrunk", advanced: false };
  const digest = sha256Hex(bytes.subarray(0, anchor.offset));
  if (digest !== anchor.digest) return { ok: false, reason: "diverged", advanced: len > anchor.offset };
  return { ok: true, advanced: len > anchor.offset, newOffset: len };
}

function statStarttime(statText) {
  const close = statText.lastIndexOf(")");
  if (close === -1) return null;
  const fields = statText.slice(close + 2).trim().split(/\s+/);
  const starttime = fields[19];
  return /^\d+$/.test(starttime ?? "") ? starttime : null;
}

function readProcSampler(pid) {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  const starttime = statStarttime(stat);
  if (starttime === null) throw new Error("unparseable /proc stat");
  const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  return { kind: "proc", boot, start: starttime };
}

async function macPsSampler(pid, run) {
  const lstart = await run("ps", ["-o", "lstart=", "-p", String(pid)]);
  if (!lstart || !lstart.trim()) throw new Error("ps returned no lstart");
  const boottime = await run("sysctl", ["-n", "kern.boottime"]);
  if (!boottime || !boottime.trim()) throw new Error("sysctl returned no kern.boottime");
  return { kind: "ps", boot: boottime.trim(), start: lstart.trim() };
}

function runMacCmd(cmd, args) {
  return new Promise((resolveRun, rejectRun) => {
    execFile(cmd, args, { env: { ...process.env, LC_ALL: "C" } }, (error, stdout) => {
      if (error) rejectRun(error);
      else resolveRun(stdout);
    });
  });
}

export async function sampleProcessStart(pid, opts = {}) {
  const platform = opts.platform ?? process.platform;
  const readStat = opts.readProc ?? readProcSampler;
  const runMac = opts.runMac ?? runMacCmd;
  if (!Number.isInteger(pid) || pid <= 0) return { ok: false, reason: "bad-pid" };
  try {
    if (platform === "linux" || (platform !== "darwin" && existsSync("/proc"))) {
      return { ok: true, pid, ...readStat(pid) };
    }
    return { ok: true, pid, ...(await macPsSampler(pid, runMac)) };
  } catch (error) {
    return { ok: false, reason: "sample-failed", detail: String(error?.message ?? error) };
  }
}

export function livenessAnchorMatches(anchor, sample) {
  if (!anchor || !sample || !sample.ok) return false;
  if (anchor.kind !== sample.kind) return false;
  if (Number(anchor.pid) !== Number(sample.pid)) return false;
  if (String(anchor.boot) !== String(sample.boot)) return false;
  if (String(anchor.start) !== String(sample.start)) return false;
  return true;
}

export function argvLegMatches(anchorArgv, currentArgv) {
  if (anchorArgv === undefined || anchorArgv === null) return true;
  if (currentArgv === undefined || currentArgv === null) return true;
  return JSON.stringify(anchorArgv) === JSON.stringify(currentArgv);
}

export function looksLikePiHarness(argv) {
  if (!Array.isArray(argv) || argv.length === 0 || typeof argv[0] !== "string") return false;
  const bin = basename(argv[0]);
  return bin === "pi" || argv[0].endsWith("/pi");
}

export function newMandate(fields, now = Date.now()) {
  const record = {
    mandate_id: fields.mandate_id,
    pane_anchor: { workspace: fields.workspace, tab: fields.tab, pane: fields.pane },
    agent_session_path: fields.agent_session_path,
    liveness_anchor: fields.liveness_anchor,
    transcript_offset: fields.transcript_offset,
    prefix_digest: fields.prefix_digest,
    crew_name: fields.crew_name,
    scope: [...fields.scope],
    grant: { ...fields.grant },
    status: MANDATE_ACTIVE,
    created_at: new Date(now).toISOString(),
    history: [],
    nonce: 0,
  };
  const check = validateMandate(record);
  if (!check.ok) throw new Error(`invalid mandate: ${check.reason}`);
  return record;
}

export function validateMandate(record) {
  if (!record || typeof record !== "object") return { ok: false, reason: "not-an-object" };
  const idOk = typeof record.mandate_id === "string" && /^[A-Za-z0-9._-]{8,128}$/.test(record.mandate_id);
  if (!idOk) return { ok: false, reason: "bad-mandate-id" };
  const pa = record.pane_anchor;
  if (!pa || typeof pa !== "object" || typeof pa.pane !== "string" || pa.pane.length === 0) {
    return { ok: false, reason: "bad-pane-anchor" };
  }
  if (typeof record.agent_session_path !== "string" || !isAbsolute(record.agent_session_path)) {
    return { ok: false, reason: "bad-session-path" };
  }
  const la = record.liveness_anchor;
  if (!la || typeof la !== "object" || !Number.isInteger(la.pid) || typeof la.kind !== "string" || typeof la.boot !== "string" || typeof la.start !== "string") {
    return { ok: false, reason: "bad-liveness-anchor" };
  }
  if (!Number.isInteger(record.transcript_offset) || record.transcript_offset < 0) return { ok: false, reason: "bad-transcript-offset" };
  if (typeof record.prefix_digest !== "string" || !/^[0-9a-f]{64}$/.test(record.prefix_digest)) return { ok: false, reason: "bad-prefix-digest" };
  if (typeof record.crew_name !== "string" || record.crew_name.length === 0) return { ok: false, reason: "bad-crew-name" };
  if (!Array.isArray(record.scope) || record.scope.length === 0 || record.scope.some((s) => !MANDATE_SCOPE.has(s))) {
    return { ok: false, reason: "bad-scope" };
  }
  const g = record.grant;
  if (!g || typeof g !== "object" || typeof g.at !== "string" || typeof g.client !== "string" || typeof g.dialog_id !== "string" || !Number.isInteger(g.audit_seq)) {
    return { ok: false, reason: "bad-grant" };
  }
  if (!MANDATE_STATUSES.has(record.status)) return { ok: false, reason: "bad-status" };
  if (!Array.isArray(record.history)) return { ok: false, reason: "bad-history" };
  if (!Number.isInteger(record.nonce) || record.nonce < 0) return { ok: false, reason: "bad-nonce" };
  return { ok: true };
}

export function flipStatus(record, to, { reason, now = Date.now() } = {}) {
  if (!MANDATE_STATUSES.has(to)) throw new Error(`bad status flip target: ${to}`);
  if (record.status === to) return record;
  return {
    ...record,
    status: to,
    history: [...(record.history ?? []), { at: new Date(now).toISOString(), from: record.status, to, reason: String(reason ?? "") }],
  };
}

export function readMandateStore(dir) {
  const out = { records: [], errors: [] };
  let files;
  try {
    files = readdirSync(dir);
  } catch {
    out.errors.push({ file: dir, reason: "store-unreadable" });
    return out;
  }
  for (const f of files) {
    if (!f.endsWith(".json")) continue;
    try {
      const record = JSON.parse(readFileSync(join(dir, f), "utf8"));
      const check = validateMandate(record);
      if (!check.ok) {
        out.errors.push({ file: f, reason: check.reason });
        continue;
      }
      out.records.push(record);
    } catch {
      out.errors.push({ file: f, reason: "unparseable-record" });
    }
  }
  return out;
}

export function writeMandateRecord(dir, record) {
  const check = validateMandate(record);
  if (!check.ok) throw new Error(`refusing to write invalid mandate: ${check.reason}`);
  mkdirSync(dir, { recursive: true });
  const target = join(dir, `${record.mandate_id}.json`);
  const tmp = join(dir, `.${record.mandate_id}.tmp`);
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, `${JSON.stringify(record, null, 2)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, target);
  return target;
}

export const PHASE_LEGS = Object.freeze({
  command: Object.freeze(["pane", "path", "process"]),
  adopt: Object.freeze(["pane", "path", "process", "transcript"]),
  reconcile: Object.freeze(["pane", "path", "process", "transcript"]),
});

function paneLeg(mandate, scene) {
  const pane = (scene.panes ?? []).find((p) => String(p.pane_id) === String(mandate.pane_anchor.pane));
  if (!pane) return { fail: { reason: "pane-gone", offer: false } };
  return { pane };
}

function pathLeg(mandate, scene, ctx) {
  const canon = canonicalizeSessionPath(ctx.pane.agent_session_path, scene.allowlistRoots ?? []);
  if (!canon.ok || canon.path !== mandate.agent_session_path) {
    return { fail: { reason: "session-changed", offer: true } };
  }
  return { ok: true };
}

function processLeg(mandate, scene, ctx) {
  const info = ctx.pane.process_info;
  if (!info || !Number.isInteger(info.pid)) return { fail: { reason: "process-unknown", offer: false } };
  const sample = scene.samples ? scene.samples.get(info.pid) : undefined;
  if (!sample || !sample.ok) return { fail: { reason: "process-unknown", offer: false } };
  const samePid = Number(sample.pid) === Number(mandate.liveness_anchor.pid);
  if (samePid && !livenessAnchorMatches(mandate.liveness_anchor, sample)) {
    return { fail: { reason: "process-changed", offer: true } };
  }
  if (!samePid && !looksLikePiHarness(info.argv)) {
    return { fail: { reason: "process-changed", offer: true } };
  }
  if (!argvLegMatches(mandate.liveness_anchor.argv, info.argv)) {
    return { fail: { reason: "process-changed", offer: true } };
  }
  return { samePid, sample, info };
}

function transcriptLeg(mandate, scene) {
  const transcript = scene.transcripts ? scene.transcripts.get(mandate.agent_session_path) : undefined;
  if (!transcript || !transcript.bytes) return { fail: { reason: "transcript-unknown", offer: false } };
  const check = prefixCheck(transcript.bytes, { offset: mandate.transcript_offset, digest: mandate.prefix_digest });
  if (!check.ok) {
    const reason = check.reason === "shrunk" ? "transcript-shrunk" : check.reason === "diverged" ? "transcript-diverged" : "transcript-unknown";
    return { fail: { reason, offer: reason !== "transcript-unknown" } };
  }
  if (check.advanced) return { fail: { reason: "transcript-advanced", offer: true } };
  return { check };
}

const LEGS = { pane: paneLeg, path: pathLeg, process: processLeg, transcript: transcriptLeg };

export function runLegs(mandate, scene, phase) {
  const ctx = {};
  for (const leg of PHASE_LEGS[phase] ?? []) {
    const out = LEGS[leg](mandate, scene, ctx);
    if (out.fail) return { ok: false, ...out.fail };
    Object.assign(ctx, out);
  }
  return { ok: true, ...ctx };
}

export function commandCheck(mandate, scene) {
  return runLegs(mandate, scene, "command");
}

export function reconcileMandates({ mandates, panes, transcripts, samples, allowlistRoots, now = Date.now() } = {}) {
  const scene = { panes, transcripts, samples, allowlistRoots };
  const verdicts = [];
  for (const mandate of mandates ?? []) {
    if (mandate.status !== MANDATE_ACTIVE) {
      verdicts.push({ mandate_id: mandate.mandate_id, verdict: "skipped", reason: `status-${mandate.status}` });
      continue;
    }
    const legs = runLegs(mandate, scene, "reconcile");
    if (!legs.ok) {
      verdicts.push({ mandate_id: mandate.mandate_id, verdict: "stale", reason: legs.reason, offer: legs.offer });
      continue;
    }
    verdicts.push({
      mandate_id: mandate.mandate_id,
      verdict: "resume",
      reason: legs.samePid ? "identity-verified" : "identity-verified-rebound",
      anchorRebind: legs.samePid
        ? null
        : { pid: legs.sample.pid, kind: legs.sample.kind, boot: legs.sample.boot, start: legs.sample.start, argv: legs.info.argv ?? mandate.liveness_anchor.argv },
      advanced: false,
      newOffset: legs.check.newOffset,
      at: new Date(now).toISOString(),
    });
  }
  return { verdicts };
}

function ledgerCanonicalBase(entry) {
  return JSON.stringify({ ...entry, hash: undefined });
}

export function ledgerEntryHash(entry) {
  return sha256Hex(ledgerCanonicalBase(entry));
}

export function readLedgerTail(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return { ok: true, entries: [], lastHash: LEDGER_GENESIS, lastSeq: 0 };
    return { ok: false, reason: "ledger-unreadable", detail: String(error?.code ?? error) };
  }
  return verifyLedgerText(text);
}

export function verifyLedgerText(text) {
  if (text.length === 0) return { ok: true, entries: [], lastHash: LEDGER_GENESIS, lastSeq: 0 };
  const endsClean = text.endsWith("\n");
  const lines = text.split("\n").filter((l) => l.length > 0);
  const entries = [];
  let prev = LEDGER_GENESIS;
  for (let i = 0; i < lines.length; i++) {
    let entry;
    try {
      entry = JSON.parse(lines[i]);
    } catch {
      if (i === lines.length - 1 && !endsClean) return { ok: false, reason: "truncated-tail", entries, line: i + 1 };
      return { ok: false, reason: "corrupt-line", entries, line: i + 1 };
    }
    if (!entry || typeof entry !== "object" || !Number.isInteger(entry.seq) || typeof entry.ts !== "string" || typeof entry.type !== "string" || typeof entry.prev !== "string" || typeof entry.hash !== "string") {
      return { ok: false, reason: "bad-entry-shape", entries, line: i + 1 };
    }
    if (entry.seq !== i + 1) return { ok: false, reason: "seq-discontinuity", entries, line: i + 1 };
    if (entry.prev !== prev) return { ok: false, reason: "chain-break", entries, line: i + 1 };
    const expect = ledgerEntryHash({ ...entry, hash: undefined });
    if (expect !== entry.hash) return { ok: false, reason: "hash-mismatch", entries, line: i + 1 };
    prev = entry.hash;
    entries.push(entry);
  }
  return { ok: true, entries, lastHash: prev, lastSeq: entries.length };
}

export function verifyLedger(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return { ok: true, entries: [], lastHash: LEDGER_GENESIS, lastSeq: 0 };
    return { ok: false, reason: "ledger-unreadable", detail: String(error?.code ?? error) };
  }
  return verifyLedgerText(text);
}

export function appendLedgerEntry(path, entry, { now = Date.now() } = {}) {
  const tail = readLedgerTail(path);
  if (!tail.ok) return { ok: false, reason: `ledger-fail-closed:${tail.reason}` };
  mkdirSync(dirname(path), { recursive: true });
  const record = {
    seq: tail.lastSeq + 1,
    ts: new Date(now).toISOString(),
    type: entry.type,
    ...entry,
    prev: tail.lastHash,
  };
  record.hash = ledgerEntryHash(record);
  const line = `${JSON.stringify(record)}\n`;
  const fd = openSync(path, "a", 0o600);
  try {
    writeSync(fd, line);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return { ok: true, entry: record };
}

export function ledgerState(entries) {
  const grants = new Map();
  const revoked = new Set();
  const denies = [];
  const attests = [];
  for (const entry of entries) {
    if (entry.type === "grant" && entry.mandate_id) grants.set(entry.mandate_id, entry);
    else if (entry.type === "revoke" && entry.mandate_id) revoked.add(entry.mandate_id);
    else if (entry.type === "deny") denies.push(entry);
    else if (entry.type === "attest" && entry.mandate_id) attests.push(entry);
  }
  const active = new Map();
  for (const [id, grant] of grants) {
    if (!revoked.has(id)) active.set(id, grant);
  }
  return { grants, revoked, denies, attests, active };
}

export function nonceOk(lastNonce, nextNonce) {
  if (!Number.isInteger(nextNonce) || nextNonce < 0) return { ok: false, reason: "bad-nonce" };
  if (Number.isInteger(lastNonce) && nextNonce <= lastNonce) return { ok: false, reason: "nonce-replay" };
  return { ok: true };
}

export function skewOk(ts, now = Date.now(), windowMs = DEFAULT_SKEW_WINDOW_MS) {
  const t = Date.parse(ts);
  if (!Number.isFinite(t)) return { ok: false, reason: "bad-timestamp" };
  if (Math.abs(now - t) > windowMs) return { ok: false, reason: "clock-skew" };
  return { ok: true };
}
