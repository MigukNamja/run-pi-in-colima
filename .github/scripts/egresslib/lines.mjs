import { OPTOUT_ENV } from "./probe.mjs";

export function unavailableLine(plan) {
  const parts = [];
  if (plan.probe.unshare) parts.push(`unshare: ${plan.probe.unshare}`);
  if (plan.probe.docker) parts.push(`docker: ${plan.probe.docker}`);
  if (plan.probe.image) parts.push(`image: ${plan.probe.image}`);
  return `egress deny: UNAVAILABLE — ${parts.join("; ")} — the test phase runs with the in-process guard only (#568)`;
}

export function bannerLine(plan) {
  if (plan.mode === "unshare") return `egress deny: active (unshare) — the test phase's subprocesses cannot reach the network (#568)`;
  if (plan.mode === "docker") return `egress deny: active (docker --network none, image ${plan.image}) — the test phase's subprocesses cannot reach the network (#568)`;
  if (plan.mode === "marker") return `egress deny: an outer wrap is already active (mechanism: ${plan.mechanism}) — running unwrapped inside it`;
  if (plan.mode === "optout") return `egress deny: disarmed by ${OPTOUT_ENV}=1 — subprocess egress is allowed for marked suites`;
  return unavailableLine(plan);
}

export function rungLine(plan) {
  if (plan.mode === "docker") return `egress deny: docker rung — image ${plan.image} — rooted at ${plan.root}`;
  if (plan.mode === "unshare") return `egress deny: unshare rung — plan.root is unused in this mode (no tree is mounted)`;
  if (plan.mode === "marker") {
    return `egress deny: marker — outer wrap (mechanism: ${plan.mechanism}) already active — this run builds no rung — a green here exercises the outer wrap, not the docker rung`;
  }
  if (plan.mode === "optout") return `egress deny: optout — disarmed by ${OPTOUT_ENV}=1 — no rung is built`;
  return unavailableLine(plan);
}
