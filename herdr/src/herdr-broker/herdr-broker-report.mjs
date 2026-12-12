import assert from "node:assert/strict";
import { ALLOWED_STATES, STRIPPED_KEYS } from "./herdr-broker-wire.mjs";

export function sanitizeReport(raw, { paneId, source, agent, nextSeq, requireState = false }) {
  assert(typeof nextSeq === "function", `sanitizeReport stamps seq from ${typeof nextSeq}, and every caller hands it the broker context's counter`);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, reason: "params must be an object" };
  }
  const params = { ...raw };
  for (const key of STRIPPED_KEYS) delete params[key];
  assert(STRIPPED_KEYS.every((key) => !(key in params)), `sanitizeReport kept ${JSON.stringify(STRIPPED_KEYS.filter((key) => key in params))} despite the strip loop, and the wire contract forbids those keys downstream`);
  params.pane_id = paneId;
  params.source = source;
  params.agent = agent;
  params.seq = nextSeq();
  if ("state" in params) {
    if (!ALLOWED_STATES.has(params.state)) {
      return { ok: false, reason: `bad state ${JSON.stringify(params.state)}` };
    }
  } else if (requireState) {
    return { ok: false, reason: "report frame requires state" };
  }
  return { ok: true, params };
}
