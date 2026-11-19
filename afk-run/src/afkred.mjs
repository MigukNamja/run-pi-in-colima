export const RED_KINDS = new Set(["suite", "shape", "coverage", "freeids", "deep", "capability", "untraceable"]);

const isRedKind = (r) => RED_KINDS.has(r?.kind);
const isPinned = (r) => typeof r?.pinnedMain === "string" && r.pinnedMain.length > 0;
const isEnvironmental = (r) => !r.ok && !isRedKind(r);
const unpinnedAgainst = (r, pin) => !isPinned(r) || r.pinnedMain !== pin;

function tipVerdict(tip) {
  if (!tip) return "environmental";
  if (tip.ok) return "green";
  if (!isRedKind(tip)) return "environmental";
  return isPinned(tip) ? null : "unpinned";
}

function rerunVerdict(tip, rerun) {
  if (!rerun) return "needs-rerun";
  if (isEnvironmental(rerun)) return "environmental";
  if (unpinnedAgainst(rerun, tip.pinnedMain)) return "unpinned";
  return rerun.ok ? "flaky" : null;
}

function baseVerdict(tip, base) {
  if (!base) return "needs-base";
  if (isEnvironmental(base)) return "environmental";
  if (unpinnedAgainst(base, tip.pinnedMain)) return "unpinned";
  return base.ok ? "red" : "inherited";
}

export function classifyRed({ tip = null, rerun = null, base = null } = {}) {
  return tipVerdict(tip) ?? rerunVerdict(tip, rerun) ?? baseVerdict(tip, base);
}
