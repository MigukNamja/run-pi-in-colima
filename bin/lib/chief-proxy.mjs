
import net from "node:net";
import crypto from "node:crypto";
import constants from "node:constants";
import { execFile } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  existsSync,
  fsyncSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_SKEW_WINDOW_MS,
  MANDATE_ACTIVE,
  MANDATE_REVOKED,
  MANDATE_SCOPE,
  MANDATE_STALE,
  appendLedgerEntry,
  canonicalizeSessionPath,
  commandCheck,
  flipStatus,
  ledgerEntryHash,
  ledgerState,
  looksLikePiHarness,
  newMandate,
  nonceOk,
  prefixDigest,
  readLedgerTail,
  readMandateStore,
  reconcileMandates,
  sampleProcessStart,
  sha256Hex,
  skewOk,
  verifyLedger,
  writeMandateRecord,
} from "./chief-mandate.mjs";


export const HELLO_METHOD = "broker.hello";
export const REPORT_METHODS = new Set([
  "pane.report_agent",
  "pane.report_agent_session",
  "pane.report_metadata",
  "pane.release_agent",
]);
export const FEED_METHOD = "chief.feed";
export const CHIEF_SOURCE = "custom:chief-v1";
export const CREW_PANE_RE = /^chief-crew-[A-Za-z0-9._-]{1,64}$/;
export const DEFAULT_MAX_CONNECTIONS = 16;
export const DEFAULT_MAX_FRAMES_PER_CONNECTION = 128;
export const DEFAULT_MAX_BUFFER_BYTES = 1024 * 1024;
export const AUDIT_SEGMENT_LINES = 1000;
export const AUDIT_LOCK_WAIT_MS = 5000;
export const AUDIT_LOCK_STALE_MS = 2000;
export const FEED_TAIL_LINES = 40;
export const FEED_TAIL_BYTES = 8 * 1024;
export const FEED_WINDOW_MS = 24 * 60 * 60 * 1000;
export const FEED_CAP_BYTES = 256 * 1024;
export const CENSUS_SLA_MS = 3000;
export const UPSTREAM_TIMEOUT_MS = 5000;
export const MANDATE_PROPOSE_METHOD = "chief.mandate.propose";
export const MANDATE_LIST_METHOD = "chief.mandate.list";
export const MANDATE_REVOKE_METHOD = "chief.mandate.revoke";
export const MANDATE_PENDING_METHOD = "chief.mandate.pending";
export const MANDATE_RESOLVE_METHOD = "chief.mandate.resolve";
export const CMD_PROMPT_METHOD = "chief.cmd.prompt";
export const CMD_READ_METHOD = "chief.cmd.read";
export const BACKFILL_METHOD = "chief.backfill";
export const CHIEF_ROLE_METHODS = new Set([
  MANDATE_PROPOSE_METHOD,
  MANDATE_LIST_METHOD,
  MANDATE_REVOKE_METHOD,
  CMD_PROMPT_METHOD,
  CMD_READ_METHOD,
  BACKFILL_METHOD,
]);
export const DRIVER_ROLE_METHODS = new Set([MANDATE_PENDING_METHOD, MANDATE_RESOLVE_METHOD]);
export const BACKFILL_MAX_BYTES = 256 * 1024;
export const READBACK_WINDOW_MS = 15 * 60 * 1000;
export const RECONCILE_TICK_MS = 30000;
export const STALL_TIMEOUT_MS = 6 * 60 * 60 * 1000;
export const MAX_OPEN_PROPOSALS = 16;
export const GRANT_PREFIX_CAP = 8 * 1024 * 1024;
export const O_NOFOLLOW = constants.O_NOFOLLOW ?? 0;


export function constantTimeEqual(a, b) {
  const da = crypto.createHash("sha256").update(String(a ?? "")).digest();
  const db = crypto.createHash("sha256").update(String(b ?? "")).digest();
  return crypto.timingSafeEqual(da, db);
}

export function generateToken() {
  return crypto.randomBytes(32).toString("hex");
}

export function errorFrameLine(id, code, message) {
  return `${JSON.stringify({ id: id ?? "?", error: { code, ...(message ? { message } : {}) } })}\n`;
}


function lastLines(text, maxLines, maxBytes) {
  let lines = text.length ? text.split(/\r?\n/) : [];
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  if (lines.length > maxLines) lines = lines.slice(lines.length - maxLines);
  let chunk = lines.slice();
  const bytesOf = (arr) => Buffer.byteLength(arr.join("\n"), "utf8");
  if (bytesOf(chunk) > maxBytes) {
    while (chunk.length > 1 && bytesOf(chunk) > maxBytes) chunk = chunk.slice(1);
    if (bytesOf(chunk) > maxBytes) return "";
    return chunk.join("\n");
  }
  return chunk.join("\n");
}

export function buildUniverseFeed({ sessionsDir, census, mandates, now = Date.now() } = {}) {
  const out = { ok: true, census: { ok: false, output: "", error: "not-run" }, sessions: [], feedTruncated: false };
  if (census !== undefined) {
    out.census = census;
  }
  if (mandates !== undefined) {
    out.mandates = mandates;
  }
  if (!sessionsDir) {
    out.ok = false;
    out.reason = "no sessions dir configured";
    return out;
  }
  let files;
  try {
    files = readdirSync(sessionsDir);
  } catch {
    out.ok = false;
    out.reason = "sessions dir unreadable";
    return out;
  }
  let total = 0;
  const entries = [];
  for (const f of files) {
    if (!f.endsWith(".jsonl")) continue;
    let st;
    try {
      st = statSync(join(sessionsDir, f));
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    if (now - st.mtimeMs > FEED_WINDOW_MS) continue;
    entries.push({ f, mtimeMs: st.mtimeMs, size: st.size });
  }
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const { f, mtimeMs } of entries) {
    let text = "";
    try {
      text = readFileSync(join(sessionsDir, f), "utf8");
    } catch {
      continue;
    }
    const tail = lastLines(text, FEED_TAIL_LINES, FEED_TAIL_BYTES);
    const cost = Buffer.byteLength(tail, "utf8");
    if (total + cost > FEED_CAP_BYTES) {
      out.feedTruncated = true;
      break;
    }
    out.sessions.push({
      id: f.replace(/\.jsonl$/, ""),
      mtime: new Date(mtimeMs).toISOString(),
      tail,
      truncated: tail.length < text.length,
    });
    total += cost;
  }
  return out;
}

export function readTailNoFollow(path, maxBytes = BACKFILL_MAX_BYTES) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | O_NOFOLLOW);
  } catch (e) {
    return { ok: false, reason: String(e?.code || e?.message || e) };
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { ok: false, reason: "not-a-file" };
    const start = Math.max(0, st.size - maxBytes);
    const len = st.size - start;
    const buf = Buffer.alloc(len);
    let read = 0;
    while (read < len) {
      const n = readSync(fd, buf, read, len - read, start + read);
      if (n <= 0) break;
      read += n;
    }
    return { ok: true, bytes: buf.subarray(0, read), dev: st.dev, ino: st.ino, size: st.size, from: start };
  } catch (e) {
    return { ok: false, reason: String(e?.code || e?.message || e) };
  } finally {
    try {
      closeSync(fd);
    } catch {
    }
  }
}

export function readPrefixNoFollow(path, maxBytes = BACKFILL_MAX_BYTES) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | O_NOFOLLOW);
  } catch (e) {
    return { ok: false, reason: String(e?.code || e?.message || e) };
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { ok: false, reason: "not-a-file" };
    const len = Math.min(st.size, maxBytes);
    const buf = Buffer.alloc(len);
    let read = 0;
    while (read < len) {
      const n = readSync(fd, buf, read, len - read, read);
      if (n <= 0) break;
      read += n;
    }
    return { ok: true, bytes: buf.subarray(0, read), dev: st.dev, ino: st.ino, size: st.size };
  } catch (e) {
    return { ok: false, reason: String(e?.code || e?.message || e) };
  } finally {
    try {
      closeSync(fd);
    } catch {
    }
  }
}

export function parseCensusPanes(census) {
  if (!census?.ok) return { ok: false, reason: census ? `census: ${census.error || "not-ok"}` : "no census", panes: [] };
  const text = String(census.output ?? "");
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start === -1 || end === -1 || end < start) return { ok: false, reason: "census output not JSON", panes: [] };
  let rows;
  try {
    rows = JSON.parse(text.slice(start, end + 1));
  } catch {
    return { ok: false, reason: "census JSON unparseable", panes: [] };
  }
  if (!Array.isArray(rows)) return { ok: false, reason: "census rows not a list", panes: [] };
  const panes = [];
  for (const row of rows) {
    const paneId = row?.pane_id ?? row?.pane ?? row?.id;
    if (paneId === undefined || paneId === null) continue;
    const pid = Number(row?.process_info?.pid ?? row?.pid);
    const argv = row?.process_info?.argv ?? row?.argv;
    panes.push({
      pane_id: String(paneId),
      workspace: String(row?.workspace ?? row?.workspace_name ?? ""),
      tab: String(row?.tab ?? row?.tab_name ?? ""),
      agent_session_path: typeof row?.agent_session_path === "string" ? row.agent_session_path : "",
      process_info: Number.isInteger(pid) && pid > 0 ? { pid, argv: Array.isArray(argv) ? argv.map(String) : [] } : undefined,
    });
  }
  return { ok: true, panes };
}

export function createMandateBroker({
  mandateDir,
  ledgerPath,
  allowlistRoots = [],
  audit,
  log = () => {},
  samplePanes,
  forwardPrompt,
  readbackWindowMs = READBACK_WINDOW_MS,
  stallTimeoutMs = STALL_TIMEOUT_MS,
  now = () => Date.now(),
} = {}) {
  let ledgerOk = false;
  let records = new Map();
  const nonceState = new Map();
  const cmdState = new Map();
  const pending = new Map();
  const resolvingProposals = new Set();
  const lastVerdicts = new Map();

  const persistProposal = (proposal) => {
    const dir = join(mandateDir, "proposals");
    mkdirSync(dir, { recursive: true });
    const target = join(dir, `${proposal.proposal_id}.json`);
    const tmp = join(dir, `.${proposal.proposal_id}.tmp`);
    const fd = openSync(tmp, "w", 0o600);
    try {
      writeSync(fd, `${JSON.stringify(proposal, null, 2)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, target);
    return target;
  };

  const dropProposal = (proposalId) => {
    pending.delete(proposalId);
    try {
      rmSync(join(mandateDir, "proposals", `${proposalId}.json`), { force: true });
    } catch {
    }
  };

  async function buildScene() {
    const sample = await samplePanes();
    if (!sample?.ok) return { ok: false, reason: sample?.reason || "census-unavailable" };
    const panes = sample.panes;
    const samples = new Map();
    for (const pane of panes) {
      if (!pane.process_info) continue;
      const s = await sampleProcessStart(pane.process_info.pid);
      if (s.ok) samples.set(s.pid, s);
    }
    return { ok: true, panes, samples, allowlistRoots };
  }

  function findPane(scene, paneId) {
    return (scene.panes ?? []).find((p) => String(p.pane_id) === String(paneId));
  }

  function activeMandateForPath(path) {
    for (const record of records.values()) {
      if (record.agent_session_path === path && record.status === MANDATE_ACTIVE) return record;
    }
    return null;
  }

  function proposePolicy(scene, paneId) {
    const pane = findPane(scene, paneId);
    if (!pane) return { ok: false, code: "pane-not-found" };
    if (!pane.agent_session_path) return { ok: false, code: "no-session-path" };
    const canon = canonicalizeSessionPath(pane.agent_session_path, allowlistRoots);
    if (!canon.ok) return { ok: false, code: `path-${canon.reason}` };
    if (!pane.process_info || !Number.isInteger(pane.process_info.pid)) return { ok: false, code: "process-unknown" };
    if (!looksLikePiHarness(pane.process_info.argv)) return { ok: false, code: "not-a-pi-agent" };
    return { ok: true, pane, path: canon.path };
  }

  async function propose(params = {}) {
    if (!ledgerOk) return { ok: false, code: "ledger-fail-closed" };
    const scope = Array.isArray(params.scope) ? params.scope.filter((s) => MANDATE_SCOPE.has(s)) : [];
    if (scope.length === 0) return { ok: false, code: "bad-scope" };
    const scene = await buildScene();
    if (!scene.ok) return { ok: false, code: scene.reason };
    const policy = proposePolicy(scene, params.pane_id);
    if (!policy.ok) return policy;
    const existing = activeMandateForPath(policy.path);
    if (existing) return { ok: false, code: "already-adopted", mandate_id: existing.mandate_id };
    for (const proposal of pending.values()) {
      if (proposal.path === policy.path) {
        return { ok: true, proposal, duplicate: true };
      }
    }
    if (pending.size >= MAX_OPEN_PROPOSALS) return { ok: false, code: "proposal-cap" };
    const proposal = {
      proposal_id: `prop-${crypto.randomBytes(8).toString("hex")}`,
      pane_id: policy.pane.pane_id,
      path: policy.path,
      scope,
      crew_name: String(params.crew_name ?? `chief-crew-adopted-${policy.pane.pane_id}`),
      facts: {
        workspace: policy.pane.workspace,
        tab: policy.pane.tab,
        pid: policy.pane.process_info.pid,
        argv: policy.pane.process_info.argv,
      },
      status: "pending",
      proposed_at: new Date(now()).toISOString(),
    };
    pending.set(proposal.proposal_id, proposal);
    persistProposal(proposal);
    audit({ actor: "firstmate", action_class: "mandate:propose", target: policy.path, decision: "ALLOW", origin: "spawned-crew" });
    return { ok: true, proposal };
  }

  function listMandates() {
    return {
      ok: true,
      ledger_ok: ledgerOk,
      mandates: [...records.values()].map((r) => ({
        mandate_id: r.mandate_id,
        pane: r.pane_anchor.pane,
        path: r.agent_session_path,
        status: r.status,
        scope: r.scope,
        last_verdict: lastVerdicts.get(r.mandate_id) ?? null,
      })),
      pending: [...pending.values()],
    };
  }

  async function revoke(params = {}) {
    if (!ledgerOk) return { ok: false, code: "ledger-fail-closed" };
    const record = records.get(String(params.mandate_id ?? ""));
    if (!record) return { ok: false, code: "unknown-mandate" };
    if (record.status === MANDATE_REVOKED) return { ok: true, already: true, mandate_id: record.mandate_id };
    const flipped = flipStatus(record, MANDATE_REVOKED, { reason: "human-revoke", now: now() });
    writeMandateRecord(mandateDir, flipped);
    const entry = appendLedgerEntry(ledgerPath, { type: "revoke", mandate_id: record.mandate_id }, { now: now() });
    if (!entry.ok) return { ok: false, code: entry.reason };
    records.set(record.mandate_id, flipped);
    audit({ actor: "human", action_class: "mandate:revoke", target: record.mandate_id, decision: "ALLOW", origin: "self" });
    return { ok: true, mandate_id: record.mandate_id };
  }

  function pendingList() {
    const ledgerLive = ledgerOk && verifyLedger(ledgerPath).ok;
    return { ok: true, ledger_ok: ledgerLive, proposals: [...pending.values()] };
  }

  async function resolveProposal(params = {}) {
    const ledgerLive = verifyLedger(ledgerPath);
    if (!ledgerLive.ok) {
      ledgerOk = false;
      return { ok: false, code: `ledger-fail-closed:${ledgerLive.reason}` };
    }
    const proposalId = String(params.proposal_id ?? "");
    const proposal = pending.get(proposalId);
    if (!proposal) return { ok: false, code: "unknown-proposal" };
    const decision = String(params.decision ?? "");
    if (decision !== "grant" && decision !== "deny") return { ok: false, code: "bad-decision" };
    const dialog = {
      dialog_id: String(params.dialog_id ?? ""),
      request_id: String(params.request_id ?? ""),
      response_id: String(params.response_id ?? ""),
    };
    if (!dialog.dialog_id || !dialog.request_id || !dialog.response_id) return { ok: false, code: "bad-dialog-binding" };
    if (ledgerLive.entries.some((e) => (e.type === "grant" || e.type === "deny") && e.proposal_id === proposalId)) {
      return { ok: false, code: "already-resolved" };
    }
    if (resolvingProposals.has(proposalId)) return { ok: false, code: "resolution-in-flight" };
    resolvingProposals.add(proposalId);
    try {
      if (decision === "deny") {
        const denyEntry = appendLedgerEntry(ledgerPath, { type: "deny", proposal_id: proposalId, dialog }, { now: now() });
        if (!denyEntry.ok) return { ok: false, code: denyEntry.reason };
        dropProposal(proposalId);
        audit({ actor: "human", action_class: "mandate:deny", target: proposal.path, decision: "DENY", origin: "self" });
        return { ok: true, decision };
      }
      const refuse = (code) => {
        try {
          appendLedgerEntry(ledgerPath, { type: "grant-refused", proposal_id: proposalId, reason: code, dialog }, { now: now() });
        } catch {
        }
        audit({ actor: "human", action_class: `mandate:grant-refused:${code}`, target: proposal.path, decision: "DENY", origin: "self" });
        return { ok: false, code };
      };
      const scene = await buildScene();
      if (!scene.ok) return refuse(scene.reason);
      const policy = proposePolicy(scene, proposal.pane_id);
      if (!policy.ok || policy.path !== proposal.path) return refuse(policy.ok ? "facts-changed" : policy.code);
      const anchor = await sampleProcessStart(policy.pane.process_info.pid);
      if (!anchor.ok) return refuse("anchor-unavailable");
      const prefix = readPrefixNoFollow(policy.path, GRANT_PREFIX_CAP);
      if (!prefix.ok) return refuse(`transcript-${prefix.reason}`);
      const digest = prefixDigest(prefix.bytes, prefix.bytes.length);
      if (!digest.ok) return refuse(`digest-${digest.reason}`);
      const mandateId = `mandate-${crypto.randomBytes(4).toString("hex")}`;
      const grantEntry = appendLedgerEntry(
        ledgerPath,
        {
          type: "grant",
          mandate_id: mandateId,
          proposal_id: proposalId,
          offset: prefix.bytes.length,
          digest: digest.digest,
          session: { dev: prefix.dev, ino: prefix.ino },
          dialog,
        },
        { now: now() },
      );
      if (!grantEntry.ok) return refuse(grantEntry.reason);
      const record = newMandate({
        mandate_id: mandateId,
        workspace: policy.pane.workspace,
        tab: policy.pane.tab,
        pane: policy.pane.pane_id,
        agent_session_path: policy.path,
        liveness_anchor: { pid: anchor.pid, kind: anchor.kind, boot: anchor.boot, start: anchor.start, argv: policy.pane.process_info.argv },
        transcript_offset: prefix.bytes.length,
        prefix_digest: digest.digest,
        crew_name: proposal.crew_name,
        scope: proposal.scope,
        grant: { at: new Date(now()).toISOString(), client: "driver", dialog_id: dialog.dialog_id, request_id: dialog.request_id, response_id: dialog.response_id, audit_seq: grantEntry.entry.seq },
      }, now());
      writeMandateRecord(mandateDir, record);
      records.set(mandateId, record);
      dropProposal(proposalId);
      audit({ actor: "human", action_class: "mandate:grant", target: mandateId, decision: "ALLOW", origin: "self" });
      return { ok: true, decision, mandate_id: mandateId };
    } finally {
      resolvingProposals.delete(proposalId);
    }
  }

  function gateFailure(mandateId, code, decision) {
    audit({ actor: "firstmate", action_class: `mandate:refused:${code}`, target: mandateId, decision, origin: "spawned-crew" });
    return { ok: false, code };
  }

  async function commandGate(mandateId, params, neededScope) {
    const ledgerNow = verifyLedger(ledgerPath);
    if (!ledgerNow.ok) {
      ledgerOk = false;
      return { fail: gateFailure(mandateId, `ledger-fail-closed:${ledgerNow.reason}`, "DENY") };
    }
    const record = records.get(String(mandateId ?? ""));
    if (!record) return { fail: gateFailure(mandateId, "unknown-mandate", "DENY") };
    if (record.status !== MANDATE_ACTIVE) return { fail: gateFailure(mandateId, `mandate-${record.status}`, "DENY") };
    if (!Array.isArray(record.scope) || !record.scope.includes(neededScope)) return { fail: gateFailure(mandateId, "scope-exceeded", "DENY") };
    if (!skewOk(String(params.ts ?? ""), now()).ok) return { fail: gateFailure(mandateId, "clock-skew", "DENY") };
    const nonce = Number(params.nonce);
    const nonceCheck = nonceOk(nonceState.get(record.mandate_id), nonce);
    if (!nonceCheck.ok) return { fail: gateFailure(mandateId, nonceCheck.reason, "DENY") };
    const scene = await buildScene();
    if (!scene.ok) return { fail: gateFailure(mandateId, scene.reason, "DENY") };
    const legs = commandCheck(record, scene);
    if (!legs.ok) return { fail: gateFailure(mandateId, legs.reason, "DENY") };
    return { record, scene, nonce };
  }

  async function prompt(params = {}) {
    const mandateId = String(params.mandate_id ?? "");
    const gate = await commandGate(mandateId, params, "prompt");
    if (gate.fail) return gate.fail;
    const { record, nonce } = gate;
    const cmd = cmdState.get(mandateId) ?? {};
    if (
      cmd.lastPromptAt &&
      (!cmd.lastReadbackAt || cmd.lastReadbackAt < cmd.lastPromptAt) &&
      now() - cmd.lastPromptAt < readbackWindowMs
    ) {
      return gateFailure(mandateId, "readback-required", "DENY");
    }
    const text = typeof params.text === "string" ? params.text : "";
    if (!text) return gateFailure(mandateId, "bad-prompt", "DENY");
    const intent = appendLedgerEntry(
      ledgerPath,
      { type: "cmd-intent", mandate_id: mandateId, nonce, cmd: "prompt", text_sha256: sha256Hex(Buffer.from(text)), text_bytes: Buffer.byteLength(text) },
      { now: now() },
    );
    if (!intent.ok) return gateFailure(mandateId, intent.reason, "DENY");
    nonceState.set(mandateId, nonce);
    let disposition = "unknown";
    try {
      const resp = await forwardPrompt({ pane_id: record.pane_anchor.pane, text });
      const reply = resp?.result ?? null;
      const errCode = String(resp?.error?.code ?? "");
      if (errCode === "agent_blocked" || reply?.blocked === true || reply?.state === "working") {
        disposition = "refused-busy";
      } else if (resp?.error) {
        disposition = "unknown";
      } else if (reply) {
        disposition = "delivered";
      }
    } catch {
      disposition = "unknown";
    }
    appendLedgerEntry(ledgerPath, { type: "cmd-result", mandate_id: mandateId, nonce, cmd: "prompt", disposition }, { now: now() });
    cmdState.set(mandateId, { ...cmd, lastPromptAt: now() });
    audit({ actor: "firstmate", action_class: `mandate:prompt:${disposition}`, target: mandateId, decision: disposition === "delivered" ? "ALLOW" : "DENY", origin: "spawned-crew" });
    if (disposition === "delivered") return { ok: true, disposition };
    return { ok: false, code: disposition, disposition };
  }

  async function readSession(params = {}, kind = "readback") {
    const mandateId = String(params.mandate_id ?? "");
    const gate = await commandGate(mandateId, params, kind === "backfill" ? "backfill" : "read");
    if (gate.fail) return gate.fail;
    const { record, nonce } = gate;
    const grant = readLedgerTail(ledgerPath);
    if (!grant.ok) return gateFailure(mandateId, "ledger-fail-closed", "DENY");
    const grantEntry = [...grant.entries].reverse().find((e) => e.type === "grant" && e.mandate_id === mandateId);
    if (!grantEntry?.session) return gateFailure(mandateId, "session-identity-unknown", "DENY");
    const read = readTailNoFollow(record.agent_session_path, Math.min(Number(params.max_bytes) || BACKFILL_MAX_BYTES, BACKFILL_MAX_BYTES));
    if (!read.ok) return gateFailure(mandateId, `transcript-${read.reason}`, "DENY");
    if (read.dev !== grantEntry.session.dev || read.ino !== grantEntry.session.ino) {
      return gateFailure(mandateId, "path-swapped", "DENY");
    }
    if (record.transcript_offset > 0 && record.transcript_offset <= GRANT_PREFIX_CAP) {
      const prefix = readPrefixNoFollow(record.agent_session_path, record.transcript_offset);
      if (!prefix.ok || sha256Hex(prefix.bytes) !== record.prefix_digest) {
        return gateFailure(mandateId, "path-swapped", "DENY");
      }
    }
    const tailDigest = sha256Hex(read.bytes);
    const entry = appendLedgerEntry(
      ledgerPath,
      { type: kind, mandate_id: mandateId, nonce, from: read.from, to: read.from + read.bytes.length, digest: tailDigest },
      { now: now() },
    );
    if (!entry.ok) return gateFailure(mandateId, entry.reason, "DENY");
    const cmd = cmdState.get(mandateId) ?? {};
    cmdState.set(mandateId, { ...cmd, lastReadbackAt: now() });
    audit({ actor: "firstmate", action_class: `mandate:${kind}`, target: mandateId, decision: "ALLOW", origin: "spawned-crew" });
    return { ok: true, kind, bytes: read.bytes.toString("utf8"), from: read.from, size: read.size, digest: tailDigest };
  }

  async function tick() {
    if (!ledgerOk) return;
    const scene = await buildScene();
    if (!scene.ok) return;
    const actives = [...records.values()].filter((r) => r.status === MANDATE_ACTIVE);
    const transcripts = new Map();
    for (const record of actives) {
      const prefix = readPrefixNoFollow(record.agent_session_path, GRANT_PREFIX_CAP);
      if (prefix.ok) transcripts.set(record.agent_session_path, { bytes: prefix.bytes });
    }
    const { verdicts } = reconcileMandates({ mandates: actives, panes: scene.panes, transcripts, samples: scene.samples, allowlistRoots, now: now() });
    for (const verdict of verdicts) {
      lastVerdicts.set(verdict.mandate_id, verdict);
      const record = records.get(verdict.mandate_id);
      if (!record || verdict.verdict === "skipped") continue;
      if (verdict.verdict === "resume") {
        const next = verdict.anchorRebind
          ? { ...record, liveness_anchor: { ...verdict.anchorRebind, pid: Number(verdict.anchorRebind.pid) }, transcript_offset: verdict.newOffset, updated_at: new Date(now()).toISOString() }
          : { ...record, transcript_offset: verdict.newOffset, updated_at: new Date(now()).toISOString() };
        writeMandateRecord(mandateDir, next);
        records.set(verdict.mandate_id, next);
        appendLedgerEntry(ledgerPath, { type: "attest", mandate_id: verdict.mandate_id, offset: verdict.newOffset, rebind: Boolean(verdict.anchorRebind) }, { now: now() });
        audit({ actor: "chief-proxy", action_class: `mandate:resume:${verdict.reason}`, target: verdict.mandate_id, decision: "ALLOW", origin: "self" });
      } else if (verdict.verdict === "stale") {
        const flipped = flipStatus(record, MANDATE_STALE, { reason: verdict.reason, now: now() });
        writeMandateRecord(mandateDir, flipped);
        records.set(verdict.mandate_id, flipped);
        appendLedgerEntry(ledgerPath, { type: "stale", mandate_id: verdict.mandate_id, reason: verdict.reason }, { now: now() });
        audit({ actor: "chief-proxy", action_class: `mandate:stale:${verdict.reason}`, target: verdict.mandate_id, decision: "DENY", origin: "self" });
      }
    }
    for (const record of [...records.values()].filter((r) => r.status === MANDATE_ACTIVE)) {
      const updated = Date.parse(record.updated_at ?? record.grant?.at ?? "");
      if (Number.isFinite(updated) && now() - updated > stallTimeoutMs) {
        const flipped = flipStatus(record, MANDATE_STALE, { reason: "stall-timeout", now: now() });
        writeMandateRecord(mandateDir, flipped);
        records.set(record.mandate_id, flipped);
        appendLedgerEntry(ledgerPath, { type: "stale", mandate_id: record.mandate_id, reason: "stall-timeout" }, { now: now() });
        audit({ actor: "chief-proxy", action_class: "mandate:stale:stall-timeout", target: record.mandate_id, decision: "DENY", origin: "self" });
      }
    }
  }

  function boot() {
    if (!mandateDir || !ledgerPath) {
      log("mandate surface inert: CHIEF_MANDATE_DIR / CHIEF_LEDGER_PATH not configured");
      return;
    }
    const verified = verifyLedger(ledgerPath);
    if (!verified.ok) {
      log(`FAIL CLOSED: mandate ledger unusable (${verified.reason}) — command authority disabled`);
      return;
    }
    ledgerOk = true;
    const store = readMandateStore(mandateDir);
    for (const record of store.records) records.set(record.mandate_id, record);
    for (const entry of verified.entries) {
      if ((entry.type === "cmd-intent" || entry.type === "cmd-result") && entry.mandate_id) {
        nonceState.set(entry.mandate_id, Math.max(nonceState.get(entry.mandate_id) ?? -1, Number(entry.nonce)));
        if (entry.type === "cmd-result" && entry.cmd === "prompt" && entry.disposition === "delivered") {
          const cmd = cmdState.get(entry.mandate_id) ?? {};
          cmd.lastPromptAt = Date.parse(entry.ts);
          cmdState.set(entry.mandate_id, cmd);
        } else if (entry.type === "readback") {
          const cmd = cmdState.get(entry.mandate_id) ?? {};
          cmd.lastReadbackAt = Date.parse(entry.ts);
          cmdState.set(entry.mandate_id, cmd);
        }
      }
    }
    let files;
    try {
      files = readdirSync(join(mandateDir, "proposals"));
    } catch {
      files = [];
    }
    for (const f of files) {
      if (!f.endsWith(".json")) continue;
      try {
        const proposal = JSON.parse(readFileSync(join(mandateDir, "proposals", f), "utf8"));
        if (proposal?.proposal_id && proposal.status === "pending") pending.set(proposal.proposal_id, proposal);
      } catch {
      }
    }
    log(`mandate broker armed: ${records.size} records, ${pending.size} pending, ledger seq ${verified.lastSeq}`);
  }

  return {
    boot,
    tick,
    propose,
    listMandates,
    revoke,
    pendingList,
    resolveProposal,
    prompt,
    readSession,
    feedSection: () => ({
      ledger_ok: ledgerOk && verifyLedger(ledgerPath).ok,
      mandates: [...records.values()].map((r) => ({ mandate_id: r.mandate_id, pane: r.pane_anchor.pane, path: r.agent_session_path, status: r.status, last_verdict: lastVerdicts.get(r.mandate_id) ?? null })),
      pending: pending.size,
    }),
    get ledgerOk() {
      return ledgerOk;
    },
  };
}

export function defaultCensus(command = process.env.CHIEF_CENSUS_CMD || "") {
  const argv = command
    ? ["sh", "-c", command]
    : ["herdr", "agent", "list"];
  return () =>
    new Promise((resolve) => {
      execFile(argv[0], argv.slice(1), { timeout: CENSUS_SLA_MS, encoding: "utf8" }, (err, stdout) => {
        if (err) resolve({ ok: false, output: String(stdout ?? ""), error: String(err?.code || err?.message || err) });
        else resolve({ ok: true, output: String(stdout ?? ""), error: "" });
      });
    });
}


const AUDIT_LOCK_TICK_MS = 20;
const AUDIT_LOCK_CELL = new Int32Array(new SharedArrayBuffer(4));

function auditLockPath(auditPath) {
  return `${auditPath}.lock`;
}

function auditHolderAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM";
  }
}

function auditLockStale(auditPath, staleMs) {
  let mtimeMs = 0;
  try {
    mtimeMs = statSync(auditLockPath(auditPath)).mtimeMs;
  } catch {
    return true;
  }
  let holder = Number.NaN;
  try {
    holder = Number.parseInt(readFileSync(auditLockPath(auditPath), "utf8").trim(), 10);
  } catch {
  }
  if (Number.isInteger(holder) && holder > 0 && !auditHolderAlive(holder)) return true;
  return Date.now() - mtimeMs > staleMs;
}

export function auditLockAcquire(auditPath, { waitMs = AUDIT_LOCK_WAIT_MS, staleMs = AUDIT_LOCK_STALE_MS } = {}) {
  const lock = auditLockPath(auditPath);
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const fd = openSync(lock, "wx", 0o600);
      try {
        writeSync(fd, `${process.pid}\n`);
      } finally {
        closeSync(fd);
      }
      return true;
    } catch (e) {
      if (e?.code !== "EEXIST") return true;
      if (auditLockStale(auditPath, staleMs)) {
        try {
          rmSync(lock);
        } catch {
        }
        continue;
      }
      if (Date.now() >= deadline) return false;
      try {
        Atomics.wait(AUDIT_LOCK_CELL, 0, 0, AUDIT_LOCK_TICK_MS);
      } catch {
      }
    }
  }
}

export function auditLockRelease(auditPath) {
  try {
    rmSync(auditLockPath(auditPath));
  } catch {
  }
}

export function chiefAuditAppend(auditPath, { actor, action_class, target, decision, origin }) {
  mkdirSync(dirname(auditPath), { recursive: true });
  const locked = auditLockAcquire(auditPath);
  try {
    const last = chiefAuditLast(auditPath);
    let seq = 1;
    let lines = 0;
    if (last) {
      seq = last.seq + 1;
      lines = chiefAuditCount(auditPath);
    }
    if (lines >= AUDIT_SEGMENT_LINES) {
      renameSync(auditPath, `${auditPath}.1`);
      seq = 1;
    }
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      seq,
      actor: String(actor ?? "unknown"),
      action_class: String(action_class ?? "unknown"),
      target: String(target ?? "-"),
      decision: decision === "ALLOW" ? "ALLOW" : "DENY",
      origin: String(origin ?? "spawned-crew"),
    });
    appendFileSync(auditPath, `${line}\n`);
    return line;
  } finally {
    if (locked) auditLockRelease(auditPath);
  }
}

export function chiefAuditLast(auditPath) {
  let buf = "";
  try {
    buf = readFileSync(auditPath, "utf8");
  } catch {
    return null;
  }
  const lines = buf.split("\n").filter((l) => l.trim());
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const o = JSON.parse(lines[i]);
      if (typeof o.seq === "number") return o;
    } catch {
    }
  }
  return null;
}

function chiefAuditCount(auditPath) {
  try {
    return readFileSync(auditPath, "utf8").split("\n").filter((l) => l.trim()).length;
  } catch {
    return 0;
  }
}

export function chiefAuditVerify(auditPath, lookback = 20, now = Date.now()) {
  let buf = "";
  try {
    buf = readFileSync(auditPath, "utf8");
  } catch {
    return { ok: false, reason: "audit log missing" };
  }
  const lines = buf.split("\n").filter((l) => l.trim());
  if (!lines.length) return { ok: false, reason: "audit log empty" };
  const slice = lines.slice(Math.max(0, lines.length - lookback));
  let prev = null;
  let lastTs = null;
  for (const l of slice) {
    let o;
    try {
      o = JSON.parse(l);
    } catch {
      return { ok: false, reason: "unparseable audit line" };
    }
    if (typeof o.seq !== "number" || typeof o.ts !== "string" || !o.decision) {
      return { ok: false, reason: "audit line missing shape" };
    }
    if (prev !== null && o.seq !== prev + 1) return { ok: false, reason: "seq discontinuity" };
    prev = o.seq;
    lastTs = o.ts;
  }
  const t = Date.parse(lastTs);
  if (!Number.isFinite(t)) return { ok: false, reason: "unparseable last timestamp" };
  if (now - t > FEED_WINDOW_MS) return { ok: false, reason: "audit log stale" };
  return { ok: true, reason: "" };
}


export function startChiefProxy({
  socketPath,
  auditPath,
  token = generateToken(),
  driverToken = "",
  dialHost = "192.168.5.2",
  bindHost = "127.0.0.1",
  source = CHIEF_SOURCE,
  sessionsDir,
  census,
  samplePanes,
  mandateDir = "",
  ledgerPath = "",
  allowlistRoots = [],
  readbackWindowMs = READBACK_WINDOW_MS,
  stallTimeoutMs = STALL_TIMEOUT_MS,
  reconcileTickMs = RECONCILE_TICK_MS,
  maxConnections = DEFAULT_MAX_CONNECTIONS,
  maxFramesPerConnection = DEFAULT_MAX_FRAMES_PER_CONNECTION,
  maxBufferBytes = DEFAULT_MAX_BUFFER_BYTES,
  upstreamTimeoutMs = UPSTREAM_TIMEOUT_MS,
  log = () => {},
} = {}) {
  const censusFn = census || defaultCensus();
  return new Promise((resolve) => {
    if (!socketPath || !auditPath) {
      log("FAIL CLOSED: need CHIEF_SOCKET_PATH and CHIEF_AUDIT_PATH — proxy not started");
      resolve(undefined);
      return;
    }
    let lastSeq = 0;
    const nextSeq = () => {
      lastSeq = Math.max(lastSeq + 1, Date.now());
      return lastSeq;
    };

    let audit = (entry) => chiefAuditAppend(auditPath, entry);

    const connections = new Set();

    const paneSampler = samplePanes || (async () => parseCensusPanes(await censusFn()));
    const broker = createMandateBroker({
      mandateDir,
      ledgerPath,
      allowlistRoots,
      audit,
      log,
      samplePanes: paneSampler,
      forwardPrompt,
      readbackWindowMs,
      stallTimeoutMs,
    });
    broker.boot();

    function forwardUpstream(frame) {
      return new Promise((resolveFrame) => {
        let done = false;
        const finish = (line, errKind = "") => {
          if (done) return;
          done = true;
          clearTimeout(guard);
          try {
            up.destroy();
          } catch {
          }
          if (errKind) resolveFrame({ line, error: errKind });
          else resolveFrame({ line, error: null });
        };
        const guard = setTimeout(
          () => finish(errorFrameLine(frame?.id, "upstream_timeout", `no reply within ${upstreamTimeoutMs}ms`), "upstream_timeout"),
          upstreamTimeoutMs,
        );
        guard.unref?.();
        const up = net.createConnection(socketPath);
        up.write(`${JSON.stringify(frame)}\n`);
        up.on("error", (e) => {
          log(`upstream dial FAILED (${e.code || e.message}) — relaying error frame`);
          finish(errorFrameLine(frame?.id, "upstream_failed", String(e.code || e.message)), "upstream_failed");
        });
        let buf = "";
        up.on("data", (d) => {
          buf += d.toString();
          const nl = buf.indexOf("\n");
          if (nl < 0) return;
          finish(buf.slice(0, nl + 1));
        });
        up.on("end", () => finish(errorFrameLine(frame?.id, "upstream_failed", "upstream closed without a reply"), "upstream_failed"));
      });
    }

    async function forwardPrompt({ pane_id, text }) {
      const resp = await forwardUpstream({
        id: `cmd-${nextSeq()}`,
        method: "agent.prompt",
        params: { pane_id, text },
      });
      if (resp.error) return { error: { code: resp.error } };
      try {
        const parsed = JSON.parse(resp.line ?? "");
        return parsed?.error ? { error: parsed.error } : { result: parsed?.result ?? parsed };
      } catch {
        return { error: { code: "unparseable-reply" } };
      }
    }

    function rejectWith(client, reqId, code, message) {
      if (client.destroyed) return;
      client.write(errorFrameLine(reqId, code, message));
    }

    function rejectAndClose(client, reqId, code, message) {
      rejectWith(client, reqId, code, message);
      const t = setTimeout(() => {
        try {
          client.destroy();
        } catch {
        }
      }, 250);
      t.unref?.();
      client.once("close", () => clearTimeout(t));
    }

    async function serveFeed(reqId, client) {
      const universe = buildUniverseFeed({ sessionsDir, census: await censusFn(), mandates: broker.feedSection() });
      audit({
        actor: "firstmate",
        action_class: "universe-feed:pull",
        target: `census:${universe.census.ok ? "ok" : "degraded"}+tails:${universe.sessions.length}+mandates:${universe.mandates?.mandates?.length ?? 0}`,
        decision: "ALLOW",
        origin: "observation",
      });
      if (client.destroyed) return;
      client.write(`${JSON.stringify({ id: reqId ?? "?", result: { universe } })}\n`);
    }

    async function serveMandate(method, req, client) {
      const params = req?.params ?? {};
      const role = client.role;
      const allowed = role === "driver" ? DRIVER_ROLE_METHODS : CHIEF_ROLE_METHODS;
      if (!allowed.has(method)) {
        audit({ actor: role === "driver" ? "rpc-driver" : "firstmate", action_class: `refused:${method}`, target: String(params.mandate_id ?? params.pane_id ?? "-"), decision: "DENY", origin: "spawned-crew" });
        rejectWith(client, req?.id, "method_not_allowed", `method not allowed for role ${role}`);
        return;
      }
      let out;
      if (method === MANDATE_PROPOSE_METHOD) out = await broker.propose(params);
      else if (method === MANDATE_LIST_METHOD) out = broker.listMandates();
      else if (method === MANDATE_REVOKE_METHOD) out = await broker.revoke(params);
      else if (method === MANDATE_PENDING_METHOD) out = broker.pendingList();
      else if (method === MANDATE_RESOLVE_METHOD) out = await broker.resolveProposal(params);
      else if (method === CMD_PROMPT_METHOD) out = await broker.prompt(params);
      else if (method === CMD_READ_METHOD) out = await broker.readSession(params, "readback");
      else if (method === BACKFILL_METHOD) out = await broker.readSession(params, "backfill");
      if (client.destroyed) return;
      client.write(out?.ok ? `${JSON.stringify({ id: req?.id ?? "?", result: out })}\n` : errorFrameLine(req?.id, out?.code ?? "mandate-error"));
    }

    function handleHello(line, client) {
      let req;
      try {
        req = JSON.parse(line);
      } catch {
        log("REJECTED unparseable hello — closing");
        audit({ actor: "unauthenticated", action_class: "frame:unparseable", target: "hello", decision: "DENY", origin: "spawned-crew" });
        client.destroy();
        return false;
      }
      const chiefMatch = constantTimeEqual(req?.params?.token, token);
      const driverMatch = Boolean(driverToken) && constantTimeEqual(req?.params?.token, driverToken);
      if (req?.method !== HELLO_METHOD || !(chiefMatch | driverMatch)) {
        log(`REJECTED connection (bad token) id=${req?.id ?? "?"}`);
        audit({ actor: "unauthenticated", action_class: "auth:hello", target: "chief-proxy", decision: "DENY", origin: "spawned-crew" });
        rejectAndClose(client, req?.id, "unauthorized");
        return false;
      }
      client.role = chiefMatch ? "chief" : "driver";
      log(`connection authenticated id=${req.id} role=${client.role}`);
      audit({ actor: "firstmate", action_class: "auth:hello", target: "chief-proxy", decision: "ALLOW", origin: "spawned-crew" });
      client.write(`${JSON.stringify({ id: req.id, result: { ok: true } })}\n`);
      return true;
    }

    async function handleRequest(line, client, frames) {
      let req;
      try {
        req = JSON.parse(line);
      } catch {
        log(`REJECTED unparseable frame ${frames} — closing`);
        audit({ actor: "firstmate", action_class: "frame:unparseable", target: "data", decision: "DENY", origin: "spawned-crew" });
        client.destroy();
        return;
      }
      const method = req?.method;
      if (method === FEED_METHOD) {
        await serveFeed(req?.id, client);
        return;
      }
      if (CHIEF_ROLE_METHODS.has(method) || DRIVER_ROLE_METHODS.has(method)) {
        await serveMandate(method, req, client);
        return;
      }
      if (!REPORT_METHODS.has(method)) {
        log(`REJECTED ${method ?? "(no method)"} (disallowed) id=${req?.id ?? "?"}`);
        audit({ actor: String(req?.params?.agent ?? "firstmate"), action_class: `refused:${method ?? "(no method)"}`, target: String(req?.params?.pane_id ?? "-"), decision: "DENY", origin: "spawned-crew" });
        rejectWith(client, req?.id, "method_not_allowed");
        return;
      }
      const paneId = req?.params?.pane_id;
      if (!CREW_PANE_RE.test(String(paneId ?? ""))) {
        log(`REJECTED ${method} (pane outside the chief-crew namespace) id=${req?.id ?? "?"}`);
        audit({ actor: String(req?.params?.agent ?? "firstmate"), action_class: `refused:${method}`, target: String(paneId ?? "-"), decision: "DENY", origin: "spawned-crew" });
        rejectWith(client, req?.id, "invalid", "pane outside the chief-crew namespace");
        return;
      }
      const params = { ...(req.params ?? {}), source, seq: nextSeq() };
      log(`-> ${method} seq=${params.seq} pane=${paneId}`);
      audit({ actor: String(params.agent ?? "firstmate"), action_class: `report-class:${method}`, target: String(paneId), decision: "ALLOW", origin: "spawned-crew" });
      const resp = await forwardUpstream({ ...req, params });
      if (resp?.line && !client.destroyed) client.write(resp.line);
    }

    function onConnection(client) {
      if (connections.size >= maxConnections) {
        log(`REJECTED connection: concurrent-connection cap (${maxConnections})`);
        client.destroy();
        return;
      }
      connections.add(client);
      client.on("close", () => connections.delete(client));
      client.on("error", () => {
      });
      let buf = "";
      let frames = 0;
      let authed = false;
      let refused = false;
      client.on("data", (chunk) => {
        if (refused) return;
        if (buf.length + chunk.length > maxBufferBytes) {
          refused = true;
          log(`REJECTED connection: inbound buffer cap (${maxBufferBytes} bytes) — closing`);
          audit({ actor: "unauthenticated", action_class: "frame:inbound_overflow", target: "connection", decision: "DENY", origin: "spawned-crew" });
          rejectAndClose(client, "cap", "inbound_overflow", `inbound buffer exceeds ${maxBufferBytes} bytes`);
          return;
        }
        buf += chunk.toString();
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (!line.trim()) continue;
          if (!authed) {
            if (!handleHello(line, client)) return;
            authed = true;
            continue;
          }
          frames += 1;
          if (frames > maxFramesPerConnection) {
            log(`REJECTED frame ${frames}: per-connection cap (${maxFramesPerConnection}) — closing`);
            audit({ actor: "firstmate", action_class: "frame:cap", target: "connection", decision: "DENY", origin: "spawned-crew" });
            rejectWith(client, "cap", "cap_exceeded");
            client.destroy();
            return;
          }
          void handleRequest(line, client, frames);
        }
      });
    }

    const server = net.createServer(onConnection);
    let resolved = false;
    server.on("listening", () => {
      const addr = server.address();
      const port = addr && typeof addr === "object" ? addr.port : 0;
      const boundHost = addr && typeof addr === "object" ? addr.address : String(addr ?? bindHost);
      log(`listening on ${boundHost}:${port} (upstream ${socketPath}, feed dir ${sessionsDir ?? "-"})`);
      try {
        audit({
          actor: "chief-proxy",
          action_class: "lifecycle.proxy-start",
          target: `${boundHost}:${port}`,
          decision: "ALLOW",
          origin: "self",
        });
      } catch (e) {
        log(`FAIL CLOSED: audit write failed (${e?.code || e?.message}) — proxy not started`);
        try {
          server.close();
        } catch {
        }
        if (!resolved) {
          resolved = true;
          resolve(undefined);
        }
        return;
      }
      if (!resolved) {
        resolved = true;
        resolve({
          port,
          addr: `${dialHost}:${port}`,
          token,
          stop,
          audit,
        });
      }
    });
    server.on("error", (e) => {
      try {
        audit({
          actor: "chief-proxy",
          action_class: "lifecycle.proxy-error",
          target: String(e?.code || e?.message || "error"),
          decision: "DENY",
          origin: "self",
        });
      } catch {
      }
      try {
        server.close();
      } catch {
      }
      if (!resolved) {
        log(`FAIL CLOSED: bind ${bindHost} failed: ${e.code || e.message} — proxy not started`);
        resolved = true;
        resolve(undefined);
      }
    });
    function stop() {
      try {
        clearInterval(tickTimer);
      } catch {
      }
      try {
        audit({ actor: "chief-proxy", action_class: "lifecycle.proxy-stop", target: "chief-proxy", decision: "ALLOW", origin: "self" });
      } catch {
      }
      try {
        server.close();
      } catch {
      }
      for (const client of connections) {
        try {
          client.destroy();
        } catch {
        }
      }
    }
    const tickTimer = setInterval(() => {
      broker.tick().catch(() => {});
    }, reconcileTickMs);
    tickTimer.unref?.();
    server.listen(0, bindHost);
  });
}

export function chiefProbe({ port, token, slaMs = 3000, host = "127.0.0.1" }) {
  const t0 = Date.now();
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok, error) => {
      if (done) return;
      done = true;
      clearTimeout(guard);
      try {
        client.destroy();
      } catch {
      }
      resolve({ ok, ms: Date.now() - t0, error });
    };
    const guard = setTimeout(() => finish(false, "sla_exceeded"), slaMs);
    const client = net.createConnection({ host, port }, () => {
      client.write(`${JSON.stringify({ id: "probe", method: HELLO_METHOD, params: { token } })}\n`);
    });
    let buf = "";
    client.on("data", (d) => {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          finish(false, "unparseable reply");
          return;
        }
        if (msg?.error) {
          finish(false, String(msg.error.code || msg.error.message || "error"));
          return;
        }
        if (msg?.result?.ok === true) {
          client.write(`${JSON.stringify({ id: "probe-feed", method: FEED_METHOD, params: {} })}\n`);
          continue;
        }
        if (msg?.result?.universe) {
          finish(Boolean(msg.result.universe?.census?.ok), msg.result.universe?.census?.ok ? "" : "census_not_ok");
          return;
        }
      }
    });
    client.on("error", (e) => finish(false, String(e?.code || e?.message || e)));
    client.on("close", () => finish(false, "closed"));
  });
}


function isMain() {
  try {
    if (!process.argv[1]) return false;
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

const CLI_ENV_SHA256HEX = /^[0-9a-f]{64}$/;

function envInt(value, fallback) {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

async function chiefProxyMain() {
  const env = process.env;
  const log = (m) => console.log(m);
  const auditPath = env.CHIEF_AUDIT_PATH || "";
  if (!auditPath || !CLI_ENV_SHA256HEX.test(env.CHIEF_TOKEN || "")) {
    console.log(`FAIL CLOSED: chief proxy needs CHIEF_AUDIT_PATH and a 256-bit CHIEF_TOKEN (${env.CHIEF_TOKEN ? "bad shape" : "missing"})`);
    process.exit(1);
  }
  const proxy = await startChiefProxy({
    socketPath: env.CHIEF_SOCKET_PATH || "",
    auditPath,
    token: env.CHIEF_TOKEN,
    driverToken: env.CHIEF_DRIVER_TOKEN || "",
    dialHost: env.CHIEF_DIAL_HOST || "192.168.5.2",
    bindHost: env.CHIEF_BIND_HOST || "127.0.0.1",
    source: env.CHIEF_SOURCE || CHIEF_SOURCE,
    sessionsDir: env.CHIEF_SESSIONS_DIR || "",
    mandateDir: env.CHIEF_MANDATE_DIR || "",
    ledgerPath: env.CHIEF_LEDGER_PATH || "",
    allowlistRoots: (env.CHIEF_ALLOWLIST_ROOTS || "").split(":").filter(Boolean),
    readbackWindowMs: envInt(env.CHIEF_READBACK_WINDOW_MS ?? "", READBACK_WINDOW_MS),
    stallTimeoutMs: envInt(env.CHIEF_STALL_TIMEOUT_MS ?? "", STALL_TIMEOUT_MS),
    reconcileTickMs: envInt(env.CHIEF_RECONCILE_TICK_MS ?? "", RECONCILE_TICK_MS),
    log,
  });
  if (!proxy) {
    console.log("FAIL CLOSED: chief proxy did not start (see the line above)");
    process.exit(1);
  }
  const stopAndExit = (sig) => {
    proxy.stop();
    process.exit(0);
  };
  process.on("SIGTERM", () => stopAndExit("SIGTERM"));
  process.on("SIGINT", () => stopAndExit("SIGINT"));
}

if (isMain()) await chiefProxyMain();
