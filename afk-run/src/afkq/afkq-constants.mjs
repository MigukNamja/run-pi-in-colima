export const MS_PER_MINUTE = 60_000;

export const STOP_FILE = ".sandcastle/afk.stop";

export const OUTBOX_FILE = (number) => `${number}.md`;

export const BASELINE_TARGET_SECS = 300;

export const BASELINE_RECORD = "host-baseline.json";

export const PROBE_RECORD = "container-probe.json";

export const PROBE_ARTIFACT = "probe.md";

export const PROBE_BOUND_FALLBACK_SECS = 1800;

export const CANDIDATE_RECORD = "landing-candidate.json";

export const CANDIDATE_ARTIFACT = "candidate.md";

export const DECLARED_RED_FILE = "known-container-red.json";
