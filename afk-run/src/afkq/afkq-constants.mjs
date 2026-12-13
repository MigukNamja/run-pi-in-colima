import assert from "node:assert/strict";

export const MS_PER_MINUTE = 60_000;

export const STOP_FILE = ".sandcastle/afk.stop";

export const OUTBOX_FILE = (number) => {
  assert(Number.isInteger(number), `OUTBOX_FILE names the outbox note for ticket ${JSON.stringify(number)}, which is not an integer, so the run would read or delete a path no ticket owns`);
  assert(number > 0, `OUTBOX_FILE built the outbox note for ticket ${number}, and a ticket number that is not positive is no GitHub issue the outbox holds`);
  return `${number}.md`;
};

export const BASELINE_TARGET_SECS = 300;

export const BASELINE_RECORD = "host-baseline.json";

export const PROBE_RECORD = "container-probe.json";

export const PROBE_ARTIFACT = "probe.md";

export const PROBE_BOUND_FALLBACK_SECS = 1800;

export const CANDIDATE_RECORD = "landing-candidate.json";

export const CANDIDATE_ARTIFACT = "candidate.md";

export const DECLARED_RED_FILE = "known-container-red.json";
