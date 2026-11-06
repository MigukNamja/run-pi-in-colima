import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  DEFAULT_SKEW_WINDOW_MS,
  LEDGER_GENESIS,
  MANDATE_SCOPE,
  PHASE_LEGS,
  appendLedgerEntry,
  argvLegMatches,
  commandCheck,
  canonicalizeSessionPath,
  flipStatus,
  ledgerEntryHash,
  ledgerState,
  livenessAnchorMatches,
  looksLikePiHarness,
  newMandate,
  nonceOk,
  prefixCheck,
  prefixDigest,
  readLedgerTail,
  readMandateStore,
  reconcileMandates,
  sampleProcessStart,
  sha256Hex,
  skewOk,
  validateMandate,
  verifyLedger,
  verifyLedgerText,
  writeMandateRecord,
} from "../bin/lib/chief-mandate.mjs";

function tmpRoot() {
  return realpathSync(mkdtempSync(join(tmpdir(), "chief-mandate-")));
}

const PI_ARGV = ["/usr/local/bin/pi", "--session", "/s/a.jsonl"];
const ANCHOR = { pid: 4242, kind: "proc", boot: "boot-1", start: "1337", argv: PI_ARGV };
const SEED = "0123456789";

function mandate(over = {}) {
  return newMandate(
    {
      mandate_id: "mandate-abcdef01",
      workspace: "ws-main",
      tab: "tab-1",
      pane: "pane-1",
      agent_session_path: "/sessions/a.jsonl",
      liveness_anchor: ANCHOR,
      transcript_offset: 10,
      prefix_digest: sha256Hex(Buffer.from(SEED)),
      crew_name: "foreign-agent",
      scope: ["prompt", "read"],
      grant: { at: "2026-11-02T18:00:00.000Z", client: "chief", dialog_id: "dlg-1", audit_seq: 7 },
      ...over,
    },
    Date.parse("2026-11-02T18:00:00.000Z"),
  );
}

test("sha256Hex matches the known vector", () => {
  assert.equal(sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("canonicalizeSessionPath: inside a real root passes, escapes and root-equality fail, symlinked homes keep working", () => {
  const dir = tmpRoot();
  try {
    const root = join(dir, "sessions");
    mkdirSync(join(root, "proj"), { recursive: true });
    const file = join(root, "proj", "a.jsonl");
    writeFileSync(file, "x");
    const ok = canonicalizeSessionPath(file, [root]);
    assert.ok(ok.ok);
    assert.equal(ok.path, file);
    assert.deepEqual(canonicalizeSessionPath(join(dir, "elsewhere.jsonl"), [root]), { ok: false, reason: "outside-allowlist" });
    assert.deepEqual(canonicalizeSessionPath(root, [root]), { ok: false, reason: "outside-allowlist" }, "the root itself is not a session path");
    const link = join(dir, "pi-link");
    symlinkSync(root, link);
    const viaLink = canonicalizeSessionPath(join(link, "proj", "a.jsonl"), [root]);
    assert.ok(viaLink.ok, "an existing file through a symlinked root resolves into the real root");
    assert.equal(viaLink.path, file);
    const future = canonicalizeSessionPath(join(link, "proj", "not-yet.jsonl"), [link]);
    assert.ok(future.ok, "a not-yet-existing file under a symlinked root maps into the real root");
    assert.ok(future.path.startsWith(root));
    const futureRealRoot = canonicalizeSessionPath(join(link, "proj", "not-yet.jsonl"), [root]);
    assert.equal(futureRealRoot.ok, false, "a not-yet-existing file via an alias that is not itself a root fails closed");
    const escapeLink = join(root, "esc");
    symlinkSync(dir, escapeLink);
    assert.deepEqual(canonicalizeSessionPath(join(escapeLink, "secret.jsonl"), [root]), { ok: false, reason: "outside-allowlist" }, "a symlink escaping the root is an escape");
    assert.equal(canonicalizeSessionPath("relative.jsonl", [root]).ok, false);
    assert.equal(canonicalizeSessionPath(file, []).reason, "path-and-roots-required");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("prefix digest semantics: prefix-at-offset matches, advancement is legitimate, shrink and divergence are not", () => {
  const bytes = Buffer.from("0123456789APPENDED");
  const d = prefixDigest(bytes, 10);
  assert.ok(d.ok);
  assert.equal(d.digest, sha256Hex(Buffer.from(SEED)));
  const anchor = { offset: 10, digest: d.digest };
  assert.deepEqual(prefixCheck(Buffer.from(SEED), anchor), { ok: true, advanced: false, newOffset: 10 }, "exact length still matches — no flapping");
  const advanced = prefixCheck(bytes, anchor);
  assert.ok(advanced.ok && advanced.advanced && advanced.newOffset === 18);
  assert.equal(prefixCheck(Buffer.from("0123"), anchor).reason, "shrunk");
  assert.equal(prefixCheck(Buffer.from("X23456789APPENDED"), anchor).reason, "diverged");
});

test("process-start discriminator: /proc self-sample binds pid+boot+start; the macOS path is exercised through injected readers", async () => {
  const self = await sampleProcessStart(process.pid);
  assert.ok(self.ok, `the live process samples itself: ${JSON.stringify(self)}`);
  if (existsSync("/proc/self/stat")) {
    assert.equal(self.kind, "proc");
    assert.match(self.boot, /^[0-9a-f-]{36}$/);
    assert.match(self.start, /^\d+$/);
  } else {
    assert.equal(self.kind, "ps", "without /proc the ps sampler is the default (the macOS path)");
  }
  const again = await sampleProcessStart(process.pid);
  assert.equal(again.start, self.start, "the same live process samples identically");
  const mac = await sampleProcessStart(999, {
    platform: "darwin",
    runMac: async (cmd) => (cmd === "ps" ? "Mon Nov  2 18:07:33 2026\n" : "{ sec = 1730000000, usec = 0 } Mon Jan  1 00:00:00 2026\n"),
  });
  assert.ok(mac.ok && mac.kind === "ps");
  assert.equal(mac.start, "Mon Nov  2 18:07:33 2026");
  assert.ok(mac.boot.includes("1730000000"));
  const macFailure = await sampleProcessStart(999, { platform: "darwin", runMac: async () => { throw new Error("no such process"); } });
  assert.equal(macFailure.ok, false, "an unsampleable process fails closed");
  assert.equal(macFailure.reason, "sample-failed");
  assert.equal((await sampleProcessStart(0)).ok, false);
});

test("liveness anchor matching: same kind+pid+boot+start binds; argv is a secondary leg that shrinks, not closes", () => {
  assert.ok(livenessAnchorMatches(ANCHOR, { ok: true, pid: 4242, kind: "proc", boot: "boot-1", start: "1337" }));
  assert.equal(livenessAnchorMatches(ANCHOR, { ok: true, pid: 4242, kind: "proc", boot: "boot-2", start: "1337" }), false, "boot mismatch is a different machine era");
  assert.equal(livenessAnchorMatches(ANCHOR, { ok: true, pid: 4242, kind: "proc", boot: "boot-1", start: "9999" }), false, "start mismatch is pid reuse");
  assert.equal(livenessAnchorMatches(ANCHOR, { ok: false, reason: "sample-failed" }), false);
  assert.equal(livenessAnchorMatches(ANCHOR, { ok: true, pid: 5, kind: "ps", boot: "boot-1", start: "1337" }), false, "kind mismatch refuses");
  assert.ok(argvLegMatches(PI_ARGV, PI_ARGV));
  assert.ok(argvLegMatches(PI_ARGV, undefined), "an absent current argv does not fail the secondary leg");
  assert.equal(argvLegMatches(PI_ARGV, ["bash"]), false, "a different argv under the same pid fails the leg");
  assert.ok(looksLikePiHarness(["/usr/local/bin/pi", "--session", "x"]));
  assert.ok(looksLikePiHarness(["pi"]));
  assert.equal(looksLikePiHarness(["bash"]), false);
  assert.equal(looksLikePiHarness([]), false);
});

test("mandate records: shape validation, status flips append history and never delete, the store round-trips", () => {
  const m = mandate();
  assert.ok(validateMandate(m).ok);
  assert.ok(MANDATE_SCOPE.has("prompt"));
  assert.equal(validateMandate({ ...m, mandate_id: "bad id!" }).reason, "bad-mandate-id");
  assert.equal(validateMandate({ ...m, scope: ["interrupt"] }).reason, "bad-scope", "lifecycle verbs are not in v2 scope");
  assert.equal(validateMandate({ ...m, prefix_digest: "deadbeef" }).reason, "bad-prefix-digest");
  assert.equal(validateMandate({ ...m, status: "expired" }).reason, "bad-status");
  const flipped = flipStatus(m, "stale", { reason: "transcript-advanced", now: Date.parse("2026-11-02T19:00:00.000Z") });
  assert.equal(flipped.status, "stale");
  assert.equal(m.status, "active", "the original record is untouched — flips produce new records");
  assert.equal(flipped.history.length, 1);
  assert.equal(flipped.history[0].from, "active");
  assert.equal(flipped.history[0].reason, "transcript-advanced");
  assert.deepEqual(flipStatus(flipped, "stale"), flipped, "a no-op flip is the identity");
  assert.throws(() => flipStatus(m, "vanished"));
  const dir = join(tmpRoot(), "store");
  const file = writeMandateRecord(dir, flipped);
  assert.ok(existsSync(file));
  const store = readMandateStore(dir);
  assert.equal(store.records.length, 1);
  assert.deepEqual(store.records[0], flipped);
  assert.equal(store.errors.length, 0);
  writeFileSync(join(dir, "broken.json"), "{not json");
  const broken = readMandateStore(dir);
  assert.equal(broken.records.length, 1);
  assert.deepEqual(broken.errors, [{ file: "broken.json", reason: "unparseable-record" }]);
});

const SEED_SAMPLE = () => new Map([[4242, { ok: true, pid: 4242, kind: "proc", boot: "boot-1", start: "1337" }]]);

function withScene(fn) {
  const dir = tmpRoot();
  try {
    const root = join(dir, "sessions");
    mkdirSync(root, { recursive: true });
    const sessionPath = join(root, "a.jsonl");
    writeFileSync(sessionPath, SEED);
    const scene = {
      mandates: [mandate({ agent_session_path: sessionPath })],
      panes: [scenePane(sessionPath)],
      transcripts: new Map([[sessionPath, { bytes: Buffer.from(SEED) }]]),
      samples: SEED_SAMPLE(),
      allowlistRoots: [root],
      sessionPath,
      root,
    };
    return fn(scene);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function scenePane(sessionPath, over = {}) {
  return { pane_id: "pane-1", workspace: "ws-main", tab: "tab-1", agent_session_path: sessionPath, process_info: { pid: 4242, argv: PI_ARGV }, ...over };
}

function setTranscript(scene, text) {
  writeFileSync(scene.sessionPath, text);
  scene.transcripts = new Map([[scene.sessionPath, { bytes: Buffer.from(text) }]]);
}

test("reconcile matrix: all checks hold → resume; every single-leg failure lands on its own stale reason", () => {
  withScene((scene) => {
    const resumed = reconcileMandates(scene).verdicts[0];
    assert.equal(resumed.verdict, "resume");
    assert.equal(resumed.reason, "identity-verified");
    assert.equal(resumed.anchorRebind, null);
    assert.equal(resumed.advanced, false);

    const noPane = reconcileMandates({ ...scene, panes: [] }).verdicts[0];
    assert.equal(noPane.verdict, "stale");
    assert.equal(noPane.reason, "pane-gone");
    assert.equal(noPane.offer, false);

    const otherPath = join(scene.root, "other.jsonl");
    writeFileSync(otherPath, "x");
    const changedSession = reconcileMandates({ ...scene, panes: [scenePane(scene.sessionPath, { agent_session_path: otherPath })] }).verdicts[0];
    assert.equal(changedSession.verdict, "stale");
    assert.equal(changedSession.reason, "session-changed");
    assert.equal(changedSession.offer, true, "session identity changed → class-b offer for the new occupant");

    setTranscript(scene, `${SEED}AGENT-WORK`);
    const advanced = reconcileMandates(scene).verdicts[0];
    assert.equal(advanced.reason, "transcript-advanced");
    assert.equal(advanced.offer, true, "advancement during downtime demotes to class-b — the deliberate false negative");

    setTranscript(scene, "X123456789");
    const diverged = reconcileMandates(scene).verdicts[0];
    assert.equal(diverged.reason, "transcript-diverged");
    assert.equal(diverged.offer, true);

    setTranscript(scene, "0123");
    const shrunk = reconcileMandates(scene).verdicts[0];
    assert.equal(shrunk.reason, "transcript-shrunk");

    setTranscript(scene, SEED);
    const unreadable = reconcileMandates({ ...scene, transcripts: new Map() }).verdicts[0];
    assert.equal(unreadable.reason, "transcript-unknown", "no digest evidence → no class-a");

    const deadProcess = reconcileMandates({ ...scene, panes: [scenePane(scene.sessionPath, { process_info: undefined })] }).verdicts[0];
    assert.equal(deadProcess.reason, "process-unknown", "a husk pane (registration, no process) is not class-a");

    const unsampleable = reconcileMandates({ ...scene, samples: new Map([[4242, { ok: false, reason: "sample-failed" }]]) }).verdicts[0];
    assert.equal(unsampleable.reason, "process-unknown");

    const aliased = reconcileMandates({ ...scene, samples: new Map([[4242, { ok: true, pid: 4242, kind: "proc", boot: "boot-1", start: "8888" }]]) }).verdicts[0];
    assert.equal(aliased.reason, "process-changed", "pid unchanged but start discriminator differs → pid reuse refused");
    assert.equal(aliased.offer, true);
  });
});

test("the two mandated cases: human resume in a NEW pane never auto-adopts; herdr restart restore with no human re-adopts without a dialog", () => {
  withScene((scene) => {
    const humanNewPane = reconcileMandates({ ...scene, panes: [{ pane_id: "pane-NEW", workspace: "ws-main", agent_session_path: scene.sessionPath, process_info: { pid: 4242, argv: PI_ARGV } }] }).verdicts[0];
    assert.equal(humanNewPane.verdict, "stale");
    assert.equal(humanNewPane.reason, "pane-gone", "the mandate anchors pane-1; a new pane never matches it");

    const restored = reconcileMandates({
      ...scene,
      panes: [scenePane(scene.sessionPath, { process_info: { pid: 5000, argv: PI_ARGV } })],
      samples: new Map([[5000, { ok: true, pid: 5000, kind: "proc", boot: "boot-1", start: "7000" }]]),
    }).verdicts[0];
    assert.equal(restored.verdict, "resume", "same deep identity + live pi harness + unchanged digest → re-adopt without a dialog");
    assert.equal(restored.reason, "identity-verified-rebound");
    assert.deepEqual(restored.anchorRebind, { pid: 5000, kind: "proc", boot: "boot-1", start: "7000", argv: PI_ARGV }, "the resume re-binds the liveness anchor, audited");

    const restoredImpostor = reconcileMandates({
      ...scene,
      panes: [scenePane(scene.sessionPath, { process_info: { pid: 5000, argv: ["bash", "--login"] } })],
      samples: new Map([[5000, { ok: true, pid: 5000, kind: "proc", boot: "boot-1", start: "7000" }]]),
    }).verdicts[0];
    assert.equal(restoredImpostor.verdict, "stale", "a non-pi foreground process under a stale registration is not the adopted agent");

    const argvDrift = reconcileMandates({
      ...scene,
      mandates: [mandate({ agent_session_path: scene.sessionPath, liveness_anchor: { ...ANCHOR, argv: ["/usr/local/bin/pi", "--old"] } })],
      samples: SEED_SAMPLE(),
    }).verdicts[0];
    assert.equal(argvDrift.reason, "process-changed", "same pid+start but drifted argv fails the secondary leg");

    const inactiveMandate = mandate({ agent_session_path: scene.sessionPath });
    inactiveMandate.status = "revoked";
    const inactive = reconcileMandates({ ...scene, mandates: [inactiveMandate] }).verdicts[0];
    assert.equal(inactive.verdict, "skipped");
  });
});

function writeLedger(path, entries) {
  writeFileSync(path, entries.map((e) => `${JSON.stringify(e)}\n`).join(""));
}

function seededLedger(path) {
  const e1 = { seq: 1, ts: "2026-11-02T18:00:00.000Z", type: "grant", mandate_id: "m1", prev: LEDGER_GENESIS };
  e1.hash = ledgerEntryHash(e1);
  const e2 = { seq: 2, ts: "2026-11-02T18:01:00.000Z", type: "attest", mandate_id: "m1", offset: 20, prev: e1.hash };
  e2.hash = ledgerEntryHash(e2);
  writeLedger(path, [e1, e2]);
  return [e1, e2];
}

test("ledger: append-only chain verifies; a truncated tail, tampered line, sequence gap, or chain break each fail closed", () => {
  const dir = tmpRoot();
  try {
    const path = join(dir, "ledger.jsonl");
    assert.deepEqual(verifyLedger(path), { ok: true, entries: [], lastHash: LEDGER_GENESIS, lastSeq: 0 }, "an absent ledger verifies empty");
    const r1 = appendLedgerEntry(path, { type: "grant", mandate_id: "m1" }, { now: Date.parse("2026-11-02T18:00:00.000Z") });
    assert.ok(r1.ok);
    assert.equal(r1.entry.seq, 1);
    assert.equal(r1.entry.prev, LEDGER_GENESIS);
    const r2 = appendLedgerEntry(path, { type: "attest", mandate_id: "m1", offset: 20 }, { now: Date.parse("2026-11-02T18:01:00.000Z") });
    assert.equal(r2.entry.prev, r1.entry.hash);
    const verified = verifyLedger(path);
    assert.ok(verified.ok);
    assert.equal(verified.entries.length, 2);
    assert.equal(verified.lastSeq, 2);
    const tail = readLedgerTail(path);
    assert.ok(tail.ok && tail.lastHash === verified.lastHash);

    const truncated = join(dir, "truncated.jsonl");
    const raw = readFileSync(path, "utf8");
    writeFileSync(truncated, raw.slice(0, raw.length - 20));
    const vt = verifyLedger(truncated);
    assert.equal(vt.ok, false);
    assert.equal(vt.reason, "truncated-tail", "a torn tail is never repaired into validity");

    const midCut = join(dir, "midcut.jsonl");
    writeFileSync(midCut, raw.slice(0, Math.floor(raw.length / 2)));
    assert.equal(verifyLedger(midCut).ok, false);

    const tampered = join(dir, "tampered.jsonl");
    const entries = seededLedger(tampered);
    entries[0].mandate_id = "m2";
    writeLedger(tampered, entries);
    assert.equal(verifyLedger(tampered).reason, "hash-mismatch", "payload tampering breaks the chain");

    const gap = join(dir, "gap.jsonl");
    const g = seededLedger(gap);
    writeLedger(gap, [g[0], g[1], { ...g[1], seq: 4, prev: g[1].hash, hash: ledgerEntryHash({ ...g[1], seq: 4, prev: g[1].hash }) }]);
    assert.equal(verifyLedger(gap).reason, "seq-discontinuity", "a sequence gap is a discontinuity");

    const reordered = join(dir, "reordered.jsonl");
    const ro = seededLedger(reordered);
    writeLedger(reordered, [ro[1], ro[0]]);
    assert.equal(verifyLedger(reordered).reason, "seq-discontinuity", "reordered entries are a sequence discontinuity");

    const broken = join(dir, "broken.jsonl");
    const b = seededLedger(broken);
    const wrongPrev = { seq: 3, ts: "2026-11-02T18:02:00.000Z", type: "attest", mandate_id: "m1", offset: 30, prev: b[0].hash };
    wrongPrev.hash = ledgerEntryHash(wrongPrev);
    writeLedger(broken, [b[0], b[1], wrongPrev]);
    assert.equal(verifyLedger(broken).reason, "chain-break", "a valid hash over a wrong prev breaks the chain");

    const badHash = join(dir, "badhash.jsonl");
    const h = seededLedger(badHash);
    h[1].hash = "f".repeat(64);
    writeLedger(badHash, h);
    assert.equal(verifyLedger(badHash).reason, "hash-mismatch");

    assert.equal(verifyLedgerText("{oops\n").ok, false);
    const state = ledgerState(verified.entries);
    assert.equal(state.active.size, 1);
    appendLedgerEntry(path, { type: "revoke", mandate_id: "m1" }, { now: Date.parse("2026-11-02T18:02:00.000Z") });
    assert.equal(ledgerState(verifyLedger(path).entries).active.size, 0, "revocation is dead immediately at the ledger state level");
    const blocked = appendLedgerEntry(truncated, { type: "grant", mandate_id: "m9" });
    assert.equal(blocked.ok, false, "appending onto a fail-closed ledger is refused");
    assert.match(blocked.reason, /^ledger-fail-closed:/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("nonce monotonicity is per-mandate strict; clock skew beyond the window refuses", () => {
  assert.deepEqual(nonceOk(undefined, 0), { ok: true });
  assert.deepEqual(nonceOk(5, 6), { ok: true });
  assert.equal(nonceOk(5, 5).reason, "nonce-replay");
  assert.equal(nonceOk(5, 4).reason, "nonce-replay");
  assert.equal(nonceOk(5, -1).reason, "bad-nonce");
  assert.equal(nonceOk(5, 1.5).reason, "bad-nonce");
  const now = Date.parse("2026-11-02T18:00:00.000Z");
  assert.deepEqual(skewOk("2026-11-02T17:59:30.000Z", now), { ok: true });
  assert.equal(skewOk("2026-11-02T17:50:00.000Z", now).reason, "clock-skew");
  assert.equal(skewOk("not-a-time", now).reason, "bad-timestamp");
  assert.ok(skewOk("2026-11-02T17:50:00.000Z", now, DEFAULT_SKEW_WINDOW_MS * 100).ok, "the window is a parameter");
});

test("phase matrix: command legs run pane+path+process only — an advanced transcript never blocks a command; every command-leg failure refuses", () => {
  assert.deepEqual([...PHASE_LEGS.command], ["pane", "path", "process"]);
  assert.ok(PHASE_LEGS.adopt.includes("transcript") && PHASE_LEGS.reconcile.includes("transcript"));

  const withScene = (fn) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "chiefmand-cmd-")));
    try {
      const root = join(dir, "sessions");
      mkdirSync(root, { recursive: true });
      const sessionPath = join(root, "a.jsonl");
      writeFileSync(sessionPath, SEED);
      const scene = {
        panes: [{ pane_id: "pane-1", workspace: "ws-main", tab: "tab-1", agent_session_path: sessionPath, process_info: { pid: 4242, argv: PI_ARGV } }],
        samples: new Map([[4242, { ok: true, pid: 4242, kind: "proc", boot: "boot-1", start: "1337" }]]),
        allowlistRoots: [root],
        transcripts: new Map([[sessionPath, { bytes: Buffer.from(SEED) }]]),
      };
      return fn(scene, mandate({ agent_session_path: sessionPath }));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  withScene((scene, m) => {
    const ok = commandCheck(m, scene);
    assert.ok(ok.ok, "all command legs hold");
    assert.equal(ok.samePid, true);
    const advanced = { ...scene, transcripts: new Map([[m.agent_session_path, { bytes: Buffer.from(SEED + "MORE") }]]) };
    assert.ok(commandCheck(m, advanced).ok, "transcript advancement does not gate a command — digest is adopt/reconcile/re-attest only");
  });

  withScene((scene, m) => {
    assert.equal(commandCheck(m, { ...scene, panes: [] }).reason, "pane-gone");
    const moved = { ...scene, panes: [{ ...scene.panes[0], agent_session_path: "/elsewhere/b.jsonl" }] };
    assert.equal(commandCheck(m, moved).reason, "session-changed");
    assert.equal(commandCheck(m, { ...scene, panes: [{ ...scene.panes[0], process_info: { pid: 9999, argv: PI_ARGV } }], samples: new Map() }).reason, "process-unknown");
    const impostor = { ...scene, panes: [{ ...scene.panes[0], process_info: { pid: 4242, argv: PI_ARGV } }], samples: new Map([[4242, { ok: true, pid: 4242, kind: "proc", boot: "boot-1", start: "8888" }]]) };
    assert.equal(commandCheck(m, impostor).reason, "process-changed");
  });
});
