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

export const QUEUE_GATES = ["suiteGate", "shapeGate", "deepGate", "deepDefaults", "baselineGate", "probeGate", "probeSandbox", "gateStaging"];

export function rejectLegacyGateParams(options) {
  assert(options && typeof options === "object", `rejectLegacyGateParams read the launcher's options off ${JSON.stringify(options)}, where a record of named keys is what runQueue destructures — anything else would be read as no gate at all rather than as a refusal`);
  const legacy = QUEUE_GATES.filter((key) => options[key] !== undefined);
  assert(legacy.length === 0, `runQueue was handed ${JSON.stringify(legacy)} beside its options, and those gates now travel inside the one "gates" record — a per-gate key here reaches nothing, so the night would run with a gate dropped in silence`);
}

export function queueGates({ gates = null, deepDefaults = null, gateStaging = null } = {}) {
  assert(gates === null || (typeof gates === "object" && !Array.isArray(gates)), `runQueue's gates arrived as ${JSON.stringify(gates)}; the night's gate set is one record keyed ${QUEUE_GATES.join(", ")}, and anything else reads every gate as absent`);
  const given = gates ?? {};
  const unknown = Object.keys(given).filter((key) => !QUEUE_GATES.includes(key));
  assert(unknown.length === 0, `runQueue's gates record carries ${JSON.stringify(unknown)}, which the vocabulary does not declare (${QUEUE_GATES.join(", ")}); an undeclared key names a gate no phase reads, so the night would run without it and say nothing`);
  const record = {};
  for (const key of QUEUE_GATES) record[key] = given[key] ?? null;
  record.deepDefaults ??= deepDefaults;
  record.gateStaging ??= gateStaging;
  return record;
}
