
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

  let tier = broker ? "broker" : "fallback";
  let stopped = false;
  let ticking = false;

  const seqs = { [BROKER_SOURCE]: 0, [FALLBACK_SOURCE]: 0 };
  const nextSeq = (src) => (seqs[src] = Math.max(seqs[src] + 1, Date.now()));

  let lastMarker = readMarker();
  let markerDead = false;

  let reported = "";
  let healthySince = 0;

  function readMarker() {
    try {
      const line = readFileSync(markerPath, "utf8").split("\n")[0].trim();
      return line || null;
    } catch {
      return null;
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

  function engageFallback(signal) {
    if (tier !== "broker" || !broker) return;
    tier = "fallback";
    log(`TIER CHANGE broker->fallback (signal: ${signal}) — quiescent handover begins (spec §5.2/§5.3)`);
    broker.pause();
    cliRelease(BROKER_SOURCE);
    reported = working() ? "working" : "idle";
    cliReport(FALLBACK_SOURCE, reported);
    log(`fallback tier reporting (${FALLBACK_SOURCE}, state ${reported}) — state only, never resume/session (§5.1)`);
    healthySince = 0;
  }

  function upstreamFailed() {
    if (tier !== "broker") return;
    engageFallback("upstream-failure");
  }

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
      let listenerUp = false;
      if (broker) {
        listenerUp = broker.isListening() ? true : await broker.rebind();
      }
      if (tier === "broker") {
        return;
      }
      const state = working() ? "working" : "idle";
      if (state !== reported) {
        reported = state;
        cliReport(FALLBACK_SOURCE, state);
      }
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
    } finally {
      ticking = false;
    }
  }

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
  timer.unref?.();

  if (tier === "fallback") {
    reported = working() ? "working" : "idle";
    cliReport(FALLBACK_SOURCE, reported);
    log(`broker never started (discovery/bind failure, §3.2) — fallback tier from t0 (${FALLBACK_SOURCE}); recovery impossible by construction (no channel env baked → the fork is inert)`);
  } else {
    log(`broker tier active (${BROKER_SOURCE}) — the fork reports through the broker; the ladder polls the channel marker (§5.2)`);
  }

  return { tier: () => tier, upstreamFailed, stop };
}
