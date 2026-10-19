// herdr-ladder.mjs — the degraded-mode ladder of the secure two-way Herdr
// channel (spec docs/specs/secure-herdr-channel.md §5, build ticket #67).
// Host-side, imported by the generated tui.mts; owns the reporting-tier
// state machine:
//
//   broker tier   custom:pi-colima          — authoritative; the fork's
//                                             frames relayed by the narrow
//                                             broker; state AND the
//                                             session/resume metadata
//                                             (§4.3, sole broker ownership)
//   fallback tier custom:pi-colima-fallback — the Wiring 1 session-mtime
//                                             watcher, evolved: renamed
//                                             source (§5.1), state ONLY
//                                             (idle/working — never
//                                             blocked, never resume/session
//                                             metadata), its own per-source
//                                             timestamp-seq stream
//
// Engage signals (§5.2 — any one suffices, all land in engageFallback()):
//   1. upstream failure — a broker forward to herdr.sock errors; tui.mts
//      wires the broker's onUpstreamFailure hook to upstreamFailed().
//   2. container-side channel death — the fork writes the channel marker on
//      the shared bind mount (`dead <ts>` on the second consecutive failed
//      dial, `ok <ts>` on the first successful redial, exactly one write per
//      transition — the fork's behavior since #65); this poll reads it.
//      Only writes made during THIS run count: the marker file persists
//      across runs, so the content present at construction is snapshotted
//      and a line becomes a signal only when its bytes change (the ts makes
//      every rewrite distinct). A death that self-heals between polls is
//      never seen — the ladder reads the latest line, by design.
//   3. broker never started — discovery/bind failure (§3.2): the ladder is
//      constructed without a broker and the fallback runs from t0. Recovery
//      is impossible by construction in this state: the container env never
//      got the channel triple, so the fork is inert — there is nothing to
//      recover into.
//
// Quiescent handover, both directions (§5.3): the outgoing tier fully stops
// — terminate, not demote — before the incoming tier's first report.
//   engage:  broker.pause() (frames HELD, restore leg gated off)
//         → release custom:pi-colima (drops the row AND the resume command
//           — "quiesce including release", correct for degraded posture)
//         → the fallback's first report.
//   recover: broker healthy (listener rebound on the fork's baked addr:port
//            + herdr.sock probe passing) and the marker not freshly dead,
//            held for a full stabilization window
//         → release custom:pi-colima-fallback FIRST
//         → broker.resume() (the held frame forwards with a fresh seq; the
//           fork's reports reclaim the row; the restore leg re-gates on the
//           next accepted state report).
// Recovery is redial-driven (§5.4): the marker flips ok only when the fork
// actually redials (its next state change), so a silent pi keeps the
// fallback tier — truthful, if lesser — until the channel is exercised.
//
// Releases are per-source and rows are sticky (§5.5, per-pane agent slot):
// tier changes release the outgoing source explicitly; teardown releases
// BOTH sources (idempotent, best-effort — the shell-level release in
// bin/lib/herdrrelease.sh stays as the backup). The crash window (§5.6) is
// accepted and documented: a hard TUI crash kills the ladder with
// everything else — no watchdog — and herdr's idle safety net plus the next
// run's first accepted report clean the slot.
//
// Both tiers share the agent label ("pi") and the state vocabulary (§5.3);
// the fallback only ever reports what the session-mtime scrape can know.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";

export const BROKER_SOURCE = "custom:pi-colima";
export const FALLBACK_SOURCE = "custom:pi-colima-fallback";
export const DEFAULT_POLL_MS = 2000; // Wiring 1 scrape cadence, inherited
export const DEFAULT_STABILIZE_MS = 5000; // §5.3's "short stabilization window"
const PROBE_TIMEOUT_MS = 1500;

// Host-side marker path, cwd-independent (M12 lesson): the module ships as a
// .sandcastle/ sibling of tui.mts, and the bind mount makes this the same
// file the container writes at /home/agent/workspace/.sandcastle/channel-state.
export function defaultMarkerPath(fromUrl = import.meta.url) {
  return join(dirname(fileURLToPath(fromUrl)), "channel-state");
}

export function startHerdrLadder(options) {
  const {
    broker, // the started broker ({ pause, resume, isListening, rebind, ... }) or undefined (signal 3)
    paneId,
    socketPath, // upstream herdr.sock — the recovery health probe lives here
    markerPath = defaultMarkerPath(),
    working, // () => boolean — session-mtime freshness (Wiring 1, herdr-working.mjs)
    run, // (args: string[]) => string — the herdr CLI runner (spawnSync wrapper)
    log = () => {},
    agent = "pi",
    pollMs = DEFAULT_POLL_MS,
    stabilizeMs = DEFAULT_STABILIZE_MS,
  } = options || {};

  if (!paneId || typeof run !== "function" || typeof working !== "function") {
    throw new Error("startHerdrLadder: paneId, run and working are required");
  }

  let tier = broker ? "broker" : "fallback"; // signal 3 decides t0 (§5.2/§3.2)
  let stopped = false;
  let ticking = false;

  // Per-source seq streams (§5.1: independent — a boundary violation cannot
  // cross-contaminate counters; both timestamp-based, the safe scale).
  const seqs = { [BROKER_SOURCE]: 0, [FALLBACK_SOURCE]: 0 };
  const nextSeq = (src) => (seqs[src] = Math.max(seqs[src] + 1, Date.now()));

  // Marker freshness: the file persists across runs, so the content present
  // at construction is a snapshot, not a signal.
  let lastMarker = readMarker();
  let markerDead = false; // the latest FRESH write this run flagged the channel dead

  let reported = ""; // the fallback tier's last reported state (change-driven)
  let healthySince = 0; // recovery accumulator; 0 = candidacy closed

  function readMarker() {
    try {
      const line = readFileSync(markerPath, "utf8").split("\n")[0].trim();
      return line || null;
    } catch {
      return null; // no marker yet — the fork writes only on transitions
    }
  }

  const reportArgs = (src, state) => [
    "pane", "report-agent", paneId, "--source", src, "--agent", agent, "--state", state, "--seq", String(nextSeq(src)),
  ];
  const releaseArgs = (src) => [
    "pane", "release-agent", paneId, "--source", src, "--agent", agent, "--seq", String(nextSeq(src)),
  ];
  const cliReport = (src, state) => {
    try {
      run(reportArgs(src, state));
    } catch {
      /* best-effort — the ladder must never break the TUI */
    }
  };
  const cliRelease = (src) => {
    try {
      run(releaseArgs(src));
      log(`release sent for ${src}`);
    } catch {
      log(`release FAILED (best-effort) for ${src}`);
    }
  };

  // Engage (§5.2/§5.3): quiesce-with-release, THEN the incoming tier's first
  // report — the ordering IS the correctness mechanism (the per-pane slot
  // replaces wholesale; while any source reports, screen detection is
  // suppressed for the whole pane, so a laggy zombie writer would flap).
  function engageFallback(signal) {
    if (tier !== "broker" || !broker) return;
    tier = "fallback"; // first: every failed forward re-fires signal 1 — re-entry must be a no-op
    log(`TIER CHANGE broker->fallback (signal: ${signal}) — quiescent handover begins (spec §5.2/§5.3)`);
    broker.pause(); // the broker holds the fork's latest frame instead of forwarding
    cliRelease(BROKER_SOURCE); // drops the row AND the resume command (§5.2)
    reported = working() ? "working" : "idle";
    cliReport(FALLBACK_SOURCE, reported); // the fallback's first report — only now
    log(`fallback tier reporting (${FALLBACK_SOURCE}, state ${reported}) — state only, never resume/session (§5.1)`);
    healthySince = 0;
  }

  // Engage signal #1 (§5.2): the broker's forward to herdr.sock errored.
  // Idempotent — each failed forward re-fires; only the first transitions.
  function upstreamFailed() {
    if (tier !== "broker") return;
    engageFallback("upstream-failure");
  }

  // Recovery (§5.3/§5.4): stop the FALLBACK first — release its source, the
  // row drops and the fallback writer is done — THEN resume the broker (the
  // held frame forwards with a fresh seq and the fork reclaims the row).
  function recover() {
    if (tier !== "fallback" || !broker) return;
    log(`TIER CHANGE fallback->broker (recovery: broker healthy + marker ok + ${stabilizeMs}ms stabilization, spec §5.3/§5.4)`);
    cliRelease(FALLBACK_SOURCE);
    broker.resume();
    tier = "broker";
    healthySince = 0;
  }

  function probeUpstream() {
    if (!socketPath) return Promise.resolve(false);
    return new Promise((res) => {
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(guard);
        try {
          s.destroy();
        } catch {
          /* already gone */
        }
        res(ok);
      };
      const guard = setTimeout(() => finish(false), PROBE_TIMEOUT_MS);
      guard.unref?.();
      const s = net.createConnection(socketPath);
      s.on("connect", () => finish(true));
      s.on("error", () => finish(false));
    });
  }

  async function tick() {
    if (stopped || ticking) return;
    ticking = true;
    try {
      // Signal #2: a FRESH marker write (bytes changed since the last poll).
      const m = readMarker();
      if (m !== null && m !== lastMarker) {
        lastMarker = m;
        const state = m.split(/\s+/)[0];
        if (state === "dead") {
          markerDead = true;
          log("channel marker dead observed (fresh write this run) — the fork's second consecutive failed dial (§5.2 signal 2)");
          engageFallback("channel-marker");
        } else if (state === "ok") {
          markerDead = false;
          log("channel marker ok observed (fresh write this run) — the fork's first successful redial (§5.4)");
        }
      }
      // Recovery rebind (§5.4), every poll: while healthy a no-op; while
      // degraded it is what lets the fork's next redial succeed (flipping
      // the marker ok) on the fork's baked addr:port.
      let listenerUp = false;
      if (broker) {
        listenerUp = broker.isListening() ? true : await broker.rebind();
      }
      if (tier === "broker") {
        return; // the fork is the single writer (§5.3); signals arrive via the marker and the hook
      }
      // Fallback tier: change-driven state reports (Wiring 1, evolved).
      const state = working() ? "working" : "idle";
      if (state !== reported) {
        reported = state;
        cliReport(FALLBACK_SOURCE, state);
      }
      // Recovery gate (§5.3): broker healthy AND the marker not freshly
      // dead, continuously for the stabilization window. Only a broker that
      // STARTED can be recovered into (signal 3 — see the header).
      if (!broker) return;
      const healthy = listenerUp && !markerDead && (await probeUpstream());
      const now = Date.now();
      if (healthy) {
        if (!healthySince) {
          healthySince = now;
          log(`recovery candidacy opened (broker healthy + marker ok) — stabilization window ${stabilizeMs}ms (§5.3)`);
        } else if (now - healthySince >= stabilizeMs) {
          recover();
        }
      } else if (healthySince) {
        healthySince = 0;
        log("recovery candidacy reset (unhealthy probe or fresh marker dead)");
      }
    } catch {
      /* the ladder must never break the TUI */
    } finally {
      ticking = false;
    }
  }

  // Teardown (§5.5): releases are per-source and rows are sticky — teardown
  // releases BOTH sources. Idempotent; kept on the same exit paths as the
  // old bridge (the TUI's ctrl+c teardown skips JS exit handlers, so the
  // signals are armed too; the shell-level release stays as the backup).
  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    cliRelease(BROKER_SOURCE);
    cliRelease(FALLBACK_SOURCE);
    log("ladder stopped — both sources released (spec §5.5)");
  }
  process.on("exit", stop);
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  const timer = setInterval(() => {
    void tick();
  }, pollMs);
  timer.unref?.(); // the ladder must never keep the TUI process alive on its own

  if (tier === "fallback") {
    // Signal 3 (§5.2/§3.2): the broker never started — fallback from t0,
    // first report forced, exactly the shipped scrape tier's opening beat
    // (renamed source, §5.1).
    reported = working() ? "working" : "idle";
    cliReport(FALLBACK_SOURCE, reported);
    log(`broker never started (discovery/bind failure, §3.2) — fallback tier from t0 (${FALLBACK_SOURCE}); recovery impossible by construction (no channel env baked → the fork is inert)`);
  } else {
    log(`broker tier active (${BROKER_SOURCE}) — the fork reports through the broker; the ladder polls the channel marker (§5.2)`);
  }

  return { tier: () => tier, upstreamFailed, stop };
}
