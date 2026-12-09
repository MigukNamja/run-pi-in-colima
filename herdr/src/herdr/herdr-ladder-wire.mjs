import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const BROKER_SOURCE = "custom:pi-colima";
export const FALLBACK_SOURCE = "custom:pi-colima-fallback";
export const DEFAULT_POLL_MS = 2000;
export const DEFAULT_STABILIZE_MS = 5000;
export const PROBE_TIMEOUT_MS = 1500;

export function defaultMarkerPath(fromUrl = import.meta.url) {
  return join(dirname(fileURLToPath(fromUrl)), "..", "channel-state");
}

export function ladderReadMarker(markerPath) {
  try {
    const line = readFileSync(markerPath, "utf8").split("\n")[0].trim();
    return line || null;
  } catch {
    return null;
  }
}

export function ladderNextSeq(seqs, src) {
  return (seqs[src] = Math.max(seqs[src] + 1, Date.now()));
}

export function ladderReportArgs(S, src, state) {
  return [
    "pane", "report-agent", S.paneId, "--source", src, "--agent", S.agent, "--state", state, "--seq", String(ladderNextSeq(S.seqs, src)),
  ];
}

export function ladderReleaseArgs(S, src) {
  return [
    "pane", "release-agent", S.paneId, "--source", src, "--agent", S.agent, "--seq", String(ladderNextSeq(S.seqs, src)),
  ];
}

export function ladderCliReport(S, src, state) {
  try {
    S.run(ladderReportArgs(S, src, state));
  } catch {
  }
}

export function ladderCliRelease(S, src) {
  try {
    S.run(ladderReleaseArgs(S, src));
    S.log(`release sent for ${src}`);
  } catch {
    S.log(`release FAILED (best-effort) for ${src}`);
  }
}

export function ladderState(options) {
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
  return {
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
}
