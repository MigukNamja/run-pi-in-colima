
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";

export const BROKER_SOURCE = "custom:pi-colima";
export const FALLBACK_SOURCE = "custom:pi-colima-fallback";
export const DEFAULT_POLL_MS = 2000;
export const DEFAULT_STABILIZE_MS = 5000;
const PROBE_TIMEOUT_MS = 1500;

export function defaultMarkerPath(fromUrl = import.meta.url) {
  return join(dirname(fileURLToPath(fromUrl)), "channel-state");
}

function ladderReadMarker(markerPath) {
  try {
    const line = readFileSync(markerPath, "utf8").split("\n")[0].trim();
    return line || null;
  } catch {
    return null;
  }
}

function ladderNextSeq(seqs, src) {
  return (seqs[src] = Math.max(seqs[src] + 1, Date.now()));
}

function ladderReportArgs(S, src, state) {
  return [
    "pane", "report-agent", S.paneId, "--source", src, "--agent", S.agent, "--state", state, "--seq", String(ladderNextSeq(S.seqs, src)),
  ];
}

function ladderReleaseArgs(S, src) {
  return [
    "pane", "release-agent", S.paneId, "--source", src, "--agent", S.agent, "--seq", String(ladderNextSeq(S.seqs, src)),
  ];
}

function ladderCliReport(S, src, state) {
  try {
    S.run(ladderReportArgs(S, src, state));
  } catch {
  }
}

function ladderCliRelease(S, src) {
  try {
    S.run(ladderReleaseArgs(S, src));
    S.log(`release sent for ${src}`);
  } catch {
    S.log(`release FAILED (best-effort) for ${src}`);
  }
}

function ladderEngageFallback(S, signal = "upstream-failure") {
  if (S.tier !== "broker" || !S.broker) return;
  S.tier = "fallback";
  S.log(`TIER CHANGE broker->fallback (signal: ${signal}) — quiescent handover begins (spec §5.2/§5.3)`);
  S.broker.pause();
  ladderCliRelease(S, BROKER_SOURCE);
  S.reported = S.working() ? "working" : "idle";
  ladderCliReport(S, FALLBACK_SOURCE, S.reported);
  S.log(`fallback tier reporting (${FALLBACK_SOURCE}, state ${S.reported}) — state only, never resume/session (§5.1)`);
  S.healthySince = 0;
}

function ladderRecover(S) {
  if (S.tier !== "fallback" || !S.broker) return;
  S.log(`TIER CHANGE fallback->broker (recovery: broker healthy + marker ok + ${S.stabilizeMs}ms stabilization, spec §5.3/§5.4)`);
  ladderCliRelease(S, FALLBACK_SOURCE);
  S.broker.resume();
  S.tier = "broker";
  S.healthySince = 0;
}

function ladderProbeUpstream(socketPath) {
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

function ladderApplyMarker(S) {
  const m = ladderReadMarker(S.markerPath);
  if (m === null || m === S.lastMarker) return;
  S.lastMarker = m;
  const state = m.split(/\s+/)[0];
  if (state === "dead") {
    S.markerDead = true;
    S.log("channel marker dead observed (fresh write this run) — the fork's second consecutive failed dial (§5.2 signal 2)");
    ladderEngageFallback(S, "channel-marker");
  } else if (state === "ok") {
    S.markerDead = false;
    S.log("channel marker ok observed (fresh write this run) — the fork's first successful redial (§5.4)");
  }
}

const RECOVERY_RUNGS = [
  (_S, listenerUp) => listenerUp,
  (S) => !S.markerDead,
  (S) => ladderProbeUpstream(S.socketPath),
];

async function brokerHealthy(S, listenerUp) {
  for (const rung of RECOVERY_RUNGS) {
    if (!(await rung(S, listenerUp))) return false;
  }
  return true;
}

function reportFallbackState(S) {
  const state = S.working() ? "working" : "idle";
  if (state !== S.reported) {
    S.reported = state;
    ladderCliReport(S, FALLBACK_SOURCE, state);
  }
}

function advanceRecoveryCandidacy(S, now) {
  if (!S.healthySince) {
    S.healthySince = now;
    S.log(`recovery candidacy opened (broker healthy + marker ok) — stabilization window ${S.stabilizeMs}ms (§5.3)`);
    return;
  }
  if (now - S.healthySince >= S.stabilizeMs) ladderRecover(S);
}

function resetRecoveryCandidacy(S) {
  if (!S.healthySince) return;
  S.healthySince = 0;
  S.log("recovery candidacy reset (unhealthy probe or fresh marker dead)");
}

async function ladderAdvanceRecovery(S, listenerUp) {
  reportFallbackState(S);
  if (!S.broker) return;
  const healthy = await brokerHealthy(S, listenerUp);
  const now = Date.now();
  if (healthy) advanceRecoveryCandidacy(S, now);
  else resetRecoveryCandidacy(S);
}

async function ladderTick(S) {
  if (S.stopped || S.ticking) return;
  S.ticking = true;
  try {
    ladderApplyMarker(S);
    let listenerUp = false;
    if (S.broker) {
      listenerUp = S.broker.isListening() ? true : await S.broker.rebind();
    }
    if (S.tier === "broker") {
      return;
    }
    await ladderAdvanceRecovery(S, listenerUp);
  } catch {
  } finally {
    S.ticking = false;
  }
}

function ladderStop(S) {
  if (S.stopped) return;
  S.stopped = true;
  clearInterval(S.timer);
  ladderCliRelease(S, BROKER_SOURCE);
  ladderCliRelease(S, FALLBACK_SOURCE);
  S.log("ladder stopped — both sources released (spec §5.5)");
}

export function startHerdrLadder(options) {
  const {
    broker,
    paneId,
    socketPath,
    markerPath = defaultMarkerPath(),
    working,
    run,
    log = () => {},
    agent = "pi",
    pollMs = DEFAULT_POLL_MS,
    stabilizeMs = DEFAULT_STABILIZE_MS,
  } = options || {};

  if (!paneId || typeof run !== "function" || typeof working !== "function") {
    throw new Error("startHerdrLadder: paneId, run and working are required");
  }

  const S = {
    broker,
    paneId,
    socketPath,
    markerPath,
    working,
    run,
    log,
    agent,
    pollMs,
    stabilizeMs,
    tier: broker ? "broker" : "fallback",
    stopped: false,
    ticking: false,
    seqs: { [BROKER_SOURCE]: 0, [FALLBACK_SOURCE]: 0 },
    lastMarker: ladderReadMarker(markerPath),
    markerDead: false,
    reported: "",
    healthySince: 0,
    timer: null,
  };

  const stop = () => ladderStop(S);
  process.on("exit", stop);
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  const timer = setInterval(() => {
    void ladderTick(S);
  }, pollMs);
  timer.unref?.();
  S.timer = timer;

  if (S.tier === "fallback") {
    S.reported = S.working() ? "working" : "idle";
    ladderCliReport(S, FALLBACK_SOURCE, S.reported);
    S.log(`broker never started (discovery/bind failure, §3.2) — fallback tier from t0 (${FALLBACK_SOURCE}); recovery impossible by construction (no channel env baked → the fork is inert)`);
  } else {
    S.log(`broker tier active (${BROKER_SOURCE}) — the fork reports through the broker; the ladder polls the channel marker (§5.2)`);
  }

  return { tier: () => S.tier, engageFallback: () => ladderEngageFallback(S), stop };
}
