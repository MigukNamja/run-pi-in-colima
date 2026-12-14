import assert from "node:assert/strict";

export async function containerVeto({ declaredRed, root, commit, out }) {
  assert(typeof root === "string" && root.length > 0, `containerVeto hands root to the declared-red container check, which re-probes the tree at that root, and a root of ${JSON.stringify(root)} would judge a container that is not this run's`);
  assert(typeof out?.write === "function", `containerVeto reports the verdict by writing to out, and out arrived as ${typeof out}, so the refusal the boundary prints would be lost instead of reaching the log`);
  if (declaredRed == null) return null;
  if (typeof declaredRed.check !== "function") {
    out.write("AFK sync: REFUSED — this launch declared its container red but the container check is missing from the boundary call (fail closed).\n");
    return {
      kind: "container",
      repair:
        "the launch declared its container red (a probe-red repair that did not go green), so this landing must be compared against that declaration — but the boundary was given no check to run. Fail closed: nothing publishes. This is a launcher wiring defect, not a tree problem; the refusal names it so the next run does not land unchecked.",
      mergeErr: null,
      detail: "the declared-red container check was not callable",
    };
  }
  let res = null;
  try {
    res = await declaredRed.check({ root, commit });
  } catch (e) {
    res = { grown: [`the container check crashed (${e?.message ?? e})`] };
  }
  const grown = Array.isArray(res?.grown) ? res.grown : ["the container check gave no verdict (fail closed)"];
  if (grown.length === 0) {
    out.write(`AFK sync: the declared-red container check passed — ${String(commit).slice(0, 12)} adds no failure the launch did not already have.\n`);
    return null;
  }
  const grownText = grown.join("; ");
  out.write(`AFK sync: REFUSED — the container got worse than the launch's declared red: ${grownText}.\n`);
  return {
    kind: "container",
    repair:
      "the launch's container probe was red and a repair did not turn it green, so this night continues on the recorded failures and refuses any landing that adds a new one. This candidate adds " +
      `${grownText}. Fix the new failure (or land a fix that keeps the set no larger than the launch's) and let the boundary judge again — main never moves for a tree the container reads worse than its launch.`,
    mergeErr: null,
    detail: `the container got worse: ${grownText}`,
  };
}
