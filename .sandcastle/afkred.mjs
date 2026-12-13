import assert from "node:assert/strict";

export const RED_KINDS = new Set(["suite", "shape", "coverage", "freeids", "deep", "capability", "untraceable"]);

const isRedKind = (r) => {
  assert(r === null || r === undefined || typeof r === "object", `isRedKind classifies ${typeof r} as a gate result, and the queue hands it the captured tip, rerun and base records whose kind is what decides red`);
  assert(r?.kind === undefined || typeof r.kind === "string", `isRedKind reads kind ${JSON.stringify(r?.kind)}, and Set.has answers false for a non-string, so a mistyped kind would read environmental instead of red`);
  return RED_KINDS.has(r?.kind);
};
const isPinned = (r) => {
  assert(r === null || r === undefined || typeof r === "object", `isPinned is asked whether ${typeof r} names a main, and a gate result carries the pin of the tree it was judged against`);
  assert(r?.pinnedMain === undefined || typeof r.pinnedMain === "string", `isPinned reads pinnedMain ${JSON.stringify(r?.pinnedMain)}, and a non-string sha never equals the tip's pin, so a pinned result would be called unpinned`);
  return typeof r?.pinnedMain === "string" && r.pinnedMain.length > 0;
};
const isEnvironmental = (r) => {
  assert(typeof r?.ok === "boolean", `isEnvironmental reads ok ${JSON.stringify(r?.ok)} of type ${typeof r?.ok}, and a falsy non-boolean would read every result as a failed run`);
  assert(r === undefined || typeof r === "object", `isEnvironmental dereferences ${typeof r} for ok, and its three callers only ask it about a result they already hold`);
  return !r.ok && !isRedKind(r);
};
const unpinnedAgainst = (r, pin) => {
  assert(r === null || r === undefined || typeof r === "object", `unpinnedAgainst compares ${typeof r} against the tip's pin, and the rerun and base results are the two it judges`);
  assert(pin === null || pin === undefined || typeof pin === "string", `unpinnedAgainst takes pin ${JSON.stringify(pin)}, and a non-string pin would make every result look unpinned and hide the red verdict`);
  return !isPinned(r) || r.pinnedMain !== pin;
};

function tipVerdict(tip) {
  assert(tip === null || tip === undefined || typeof tip.ok === "boolean", `tipVerdict reads ok ${JSON.stringify(tip?.ok)} on a ${typeof tip} tip result, and a non-boolean ok would send a green run down the red-kind path`);
  assert(tip === null || tip === undefined || typeof tip.pinnedMain === "string" || tip.pinnedMain === undefined, `tipVerdict reads pinnedMain ${JSON.stringify(tip?.pinnedMain)}, and a null verdict means the tip answered red only because it names the main it was judged against`);
  if (!tip) return "environmental";
  if (tip.ok) return "green";
  if (!isRedKind(tip)) return "environmental";
  return isPinned(tip) ? null : "unpinned";
}

function rerunVerdict(tip, rerun) {
  assert(rerun === null || rerun === undefined || typeof rerun.ok === "boolean", `rerunVerdict reads ok ${JSON.stringify(rerun?.ok)} on a ${typeof rerun} rerun result, which is the one that separates a flake from a red`);
  assert(tip === null || tip === undefined || typeof tip.pinnedMain === "string" || tip.pinnedMain === undefined, `rerunVerdict pins the rerun against ${JSON.stringify(tip?.pinnedMain)}, and a non-string there would read the rerun as unpinned`);
  if (!rerun) return "needs-rerun";
  if (isEnvironmental(rerun)) return "environmental";
  if (unpinnedAgainst(rerun, tip.pinnedMain)) return "unpinned";
  return rerun.ok ? "flaky" : null;
}

function baseVerdict(tip, base) {
  assert(base === null || base === undefined || typeof base.ok === "boolean", `baseVerdict reads ok ${JSON.stringify(base?.ok)} on a ${typeof base} base result, which is the one that separates a red from an inherited failure`);
  assert(tip === null || tip === undefined || typeof tip.pinnedMain === "string" || tip.pinnedMain === undefined, `baseVerdict pins the base against ${JSON.stringify(tip?.pinnedMain)}, and a non-string there would read the base as unpinned`);
  if (!base) return "needs-base";
  if (isEnvironmental(base)) return "environmental";
  if (unpinnedAgainst(base, tip.pinnedMain)) return "unpinned";
  return base.ok ? "red" : "inherited";
}

export function classifyRed({ tip = null, rerun = null, base = null } = {}) {
  assert(tip === null || tip === undefined || typeof tip.ok === "boolean", `classifyRed reads ok ${JSON.stringify(tip?.ok)} on a ${typeof tip} tip result, and the whole verdict turns on it`);
  assert([rerun, base].every((r) => r === null || r === undefined || typeof r.ok === "boolean"), `classifyRed reads ok ${JSON.stringify(rerun?.ok)} and ${JSON.stringify(base?.ok)} for the rerun and base, and each is dereferenced once the tip does not answer`);
  return tipVerdict(tip) ?? rerunVerdict(tip, rerun) ?? baseVerdict(tip, base);
}
