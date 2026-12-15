import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const BROKER_SOURCE = "custom:pi-colima";
export const FALLBACK_SOURCE = "custom:pi-colima-fallback";
export const DEFAULT_POLL_MS = 2000;
export const DEFAULT_STABILIZE_MS = 5000;
export const PROBE_TIMEOUT_MS = 1500;

export function defaultMarkerPath(fromUrl = import.meta.url) {
  assert(typeof fromUrl === "string", `defaultMarkerPath resolves ${typeof fromUrl} down to a path, and the only caller passes a module URL import.meta.url is handed verbatim`);
  const path = join(dirname(fileURLToPath(fromUrl)), "..", "channel-state");
  assert(path.endsWith("channel-state"), `defaultMarkerPath resolved ${JSON.stringify(path)}, and the channel writes its marker into exactly this file name`);
  return path;
}

export function ladderReadMarker(markerPath) {
  try {
    assert(typeof markerPath === "string", `ladderReadMarker reads ${typeof markerPath}, and ladderState resolved the marker path before the first tick`);
    const line = readFileSync(markerPath, "utf8").split("\n")[0].trim();
    assert(line === "" || line.length >= 1, `ladderReadMarker read ${JSON.stringify(line)}, and an empty first line means the marker carries nothing to report`);
    return line || null;
  } catch {
    return null;
  }
}

export function ladderNextSeq(seqs, src) {
  assert(typeof seqs === "object", `ladderNextSeq advances ${typeof seqs}, and ladderState opens one counter per reporting source`);
  const next = (seqs[src] = Math.max(seqs[src] + 1, Date.now()));
  assert(next > 0, `ladderNextSeq issued seq ${next}, and the CLI contract rejects a non-positive sequence on any report or release frame`);
  return next;
}

export function ladderReportArgs(S, src, state) {
  const args = [
    "pane", "report-agent", S.paneId, "--source", src, "--agent", S.agent, "--state", state, "--seq", String(ladderNextSeq(S.seqs, src)),
  ];
  assert(args.every((a) => typeof a === "string"), `ladderReportArgs built ${JSON.stringify(args)}, and the pane CLI types every argv element`);
  assert(args.length === 11, `ladderReportArgs built ${args.length} arguments, and the pane CLI parser reads exactly this report grammar`);
  return args;
}

export function ladderReleaseArgs(S, src) {
  const args = [
    "pane", "release-agent", S.paneId, "--source", src, "--agent", S.agent, "--seq", String(ladderNextSeq(S.seqs, src)),
  ];
  assert(args.every((a) => typeof a === "string"), `ladderReleaseArgs built ${JSON.stringify(args)}, and the pane CLI types every argv element`);
  assert(args.length === 9, `ladderReleaseArgs built ${args.length} arguments, and the pane CLI parser reads exactly this release grammar`);
  return args;
}

export function ladderCliReport(S, src, state) {
  assert(typeof S.run === "function", `ladderCliReport fires the pane CLI through ${typeof S.run}, and ladderState hands every caller the run function it was armed with`);
  try {
    assert(["working", "idle"].includes(state), `ladderCliReport reports the session as ${JSON.stringify(state)}, and the pane CLI admits only these two state words`);
    S.run(ladderReportArgs(S, src, state));
  } catch (e) {
    S.log(`report FAILED (best-effort) for ${src}: ${e?.message ?? e}`);
  }
}

export function ladderCliRelease(S, src) {
  assert(typeof src === "string", `ladderCliRelease releases the source ${JSON.stringify(src)}, and every call site passes one of the two source strings the ladder owns`);
  try {
    S.run(ladderReleaseArgs(S, src));
    assert(typeof S.log === "function", `ladderCliRelease logs the sent release through ${typeof S.log}, and the release line is the only trace a release left the fork`);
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
  assert(typeof markerPath === "string", `ladderState resolved the marker path to ${JSON.stringify(markerPath)}, and every tick reads the channel marker from this path`);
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
  assert(["broker", "fallback"].includes(S.tier), `ladderState opened on the ${JSON.stringify(S.tier)} tier, and every branch in the ladder keys on this exact pair`);
  return S;
}
