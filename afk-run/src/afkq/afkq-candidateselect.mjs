import assert from "node:assert/strict";

import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { gitOut } from "../afkgit.mjs";
import { fitBlock, indented } from "./afkq-consoleline.mjs";
import { failingOutcome } from "./afkq-probeverdict.mjs";
import { stagingTip } from "./afkq-sweep.mjs";

export function candidateTips(root) {
  assert(typeof root === "string" && root.length > 0, `candidateTips resolved the tips of afk/staging and main with git rev-parse at root, and an empty root would resolve them in the launcher's working directory — a different tree's tips would freeze a candidate that is not this run's`);
  const staging = gitOut(["rev-parse", "--verify", "--quiet", "refs/heads/afk/staging"], root) ?? "";
  if (!staging) return { why: "afk/staging does not exist" };
  const main = gitOut(["rev-parse", "main"], root) ?? "";
  if (!main) return { why: "main does not exist" };
  const stagingTree = gitOut(["rev-parse", "afk/staging^{tree}"], root) ?? "";
  const mainTree = gitOut(["rev-parse", "main^{tree}"], root) ?? "";
  if (!stagingTree || !mainTree) return { why: "the tips of afk/staging and main could not be read" };
  assert([staging, main, stagingTree, mainTree].every((sha) => /^[0-9a-f]{40}$/.test(sha)), `candidateTips read ${JSON.stringify({ staging, main, stagingTree, mainTree })} as the two tips and their trees, and the freeze checks the candidate out at that sha while the merge-blocked marker parses a tip of exactly this form`);
  return { staging, main, stagingTree, mainTree };
}

export function rebasedCandidate({ root, staging, main, mergeBase }) {
  assert(mergeBase !== main, `rebasedCandidate replays ${mergeBase} onto main's tip in a frozen worktree, and its caller hands the staging tip over verbatim when the merge base already is main's tip — reaching this rebase with the two equal would report a candidate that was never rebased`);
  assert(typeof mergeBase === "string" && mergeBase.length > 0, `the rebase starts from ${JSON.stringify(mergeBase)}, which git rebase --onto replays from, and the caller skips the phase when the merge base could not be read`);
  mkdirSync(join(root, "tmp"), { recursive: true });
  const wt = join(root, "tmp", `afk-candidate-freeze-${process.pid}-${Date.now().toString(36)}`);
  let wtActive = false;
  try {
    gitOut(["worktree", "add", "--lock", "--detach", wt, staging], root);
    wtActive = existsSync(wt);
    if (!wtActive) return { why: "the candidate freeze worktree could not be created under tmp/" };
    const rebased = gitOut(["rebase", "--onto", main, mergeBase], wt);
    if (rebased === null) return { why: "the candidate rebase onto main's tip conflicts or fails — the phase skips rather than fight a merge" };
    const sha = gitOut(["rev-parse", "HEAD"], wt) ?? "";
    const tree = gitOut(["rev-parse", "HEAD^{tree}"], wt) ?? "";
    if (!sha || !tree) return { why: "the candidate rebase onto main's tip could not be read back" };
    return { candidate: { sha, tree, stagingTip: staging, mainTip: main, mergeBase, rebased: true } };
  } finally {
    const cleanup = () => {
      assert(wt.startsWith(join(root, "tmp")), `cleanup deletes ${wt} recursively once git has unregistered the worktree, and the freeze built it under ${join(root, "tmp")} — a path outside that is a directory this phase did not create`);
      assert(typeof root === "string" && root.length > 0, `cleanup unregisters the frozen worktree with git worktree remove at root, and a root of ${JSON.stringify(root)} would unregister it in a repository that does not hold it, leaving the checkout behind`);
      if (wtActive) {
        gitOut(["rebase", "--abort"], wt);
        gitOut(["worktree", "remove", "--force", "--force", wt], root);
        rmSync(wt, { recursive: true, force: true });
        wtActive = false;
      }
    };
    cleanup();
  }
}

export function selectLandingCandidate(root) {
  assert(typeof root === "string" && root.length > 0, `selectLandingCandidate read the tips of afk/staging and main and their merge base with git at root, and an empty root would judge the launcher's working directory instead of the tree the night lands into`);
  const tips = candidateTips(root);
  if (tips.why) return { candidate: null, why: tips.why };
  const { staging, main, stagingTree, mainTree } = tips;
  if (stagingTree === mainTree) return { candidate: null, why: "afk/staging and main hold the same tree — nothing to pre-verify" };
  const mergeBase = gitOut(["merge-base", "main", "afk/staging"], root) ?? "";
  if (!mergeBase) return { candidate: null, why: "afk/staging and main share no merge base" };
  if (mergeBase === main) return { candidate: { sha: staging, tree: stagingTree, stagingTip: staging, mainTip: main, mergeBase, rebased: false }, why: null };
  const frozen = rebasedCandidate({ root, staging, main, mergeBase });
  assert(frozen.candidate ? typeof frozen.candidate.tree === "string" : typeof frozen.why === "string", `the freeze of ${mergeBase} onto main's tip came back as ${JSON.stringify(frozen)}, and the launch reads exactly one of the two — a candidate with no tree cannot be checked out, and a skip with no reason leaves the night with nothing to print`);
  return frozen.candidate ? { candidate: frozen.candidate, why: null } : { candidate: null, why: frozen.why };
}

export function candidateBucket({ container, host }) {
  assert(typeof container === "string" && typeof host === "string", `candidateBucket compared the container's ${JSON.stringify(container)} against the host's ${JSON.stringify(host)} for one step, and a side that is not a string is compared against "not-run" as if it had not run`);
  assert(["pass", "fail", "skip", "capability", "not-run"].includes(container) && ["pass", "fail", "skip", "capability", "not-run"].includes(host), `candidateBucket bucketed a step whose two sides are ${JSON.stringify({ container, host })}, which is the outcome vocabulary the two censuses record — a side outside it is a verdict rather than a step outcome, and the bucket would call it evidence the run never collected`);
  const cf = failingOutcome(container);
  const hf = failingOutcome(host);
  if (hf && cf) return "both";
  if (cf) return "container-only";
  if (hf) return "host-only";
  if (host === "not-run") return container === "not-run" ? "neither" : "host-not-run";
  if (container === "not-run") return "container-not-run";
  return "pass-both";
}

export function candidateDifferential(containerCensus, hostCensus) {
  assert(typeof containerCensus === "object" && typeof hostCensus === "object", `candidateDifferential walked the container census of type ${typeof containerCensus} against the host census of type ${typeof hostCensus} over one shared step list, and a census the host never produced is null rather than a set of steps`);
  const steps = [...new Set([...Object.keys(containerCensus ?? {}), ...Object.keys(hostCensus ?? {})])].sort();
  const rows = steps.map((step) => {
    const container = containerCensus?.[step]?.outcome ?? "not-run";
    const host = hostCensus?.[step]?.outcome ?? "not-run";
    return { step, container, host, bucket: candidateBucket({ container, host }) };
  });
  assert(rows.every((row) => typeof row.step === "string" && row.step.length > 0), `candidateDifferential named ${rows.length} step${rows.length === 1 ? "" : "s"} the candidate ran, and the failure split matches each row's step against the steps that already failed at launch — a blank step name matches none of them and a pre-existing failure reads as new`);
  return rows;
}

export function candidateLine(fields) {
  assert(typeof fields.sha === "string", `candidateLine headed the candidate's console line with ${JSON.stringify(fields.sha)}, the sha the launch froze, and the line is the only place the human reads which tree the verdict is about`);
  assert(Array.isArray(fields.failed), `candidateLine listed the candidate's failed steps as ${JSON.stringify(fields.failed)}, and it maps them into the line's tail — a list that is not a list would print as the failure's own text`);
  return fitBlock(candidateText(fields));
}

function candidateText({ sha, container, host, containerSecs, hostSecs, failed, unverified, reused }) {
  assert(typeof container === "string" && typeof host === "string", `candidateText headed the line with the container's ${JSON.stringify(container)} and the host's ${JSON.stringify(host)}, the two verdicts the launch ran — a side that is not a string prints as the verdict's own shape rather than as a verdict`);
  assert(Number.isInteger(containerSecs) && Number.isInteger(hostSecs), `candidateText timed the line at ${containerSecs}s+${hostSecs}s, and the whole-tree measurements the boundary floor reads come from these two — a duration that is not a whole number of seconds is not a measurement`);
  const head = `==> AFK candidate: ${String(sha).slice(0, 7)} · container ${container} · host ${host} · ${containerSecs}s+${hostSecs}s · diagnostic`;
  const tail = [];
  if (reused) tail.push("host pass reused");
  if (failed.length > 0) tail.push(`failed: ${failed.map((f) => `${f.step} (${f.bucket})`).join(", ")}`);
  if (unverified) tail.push("container unverified");
  return tail.length > 0 ? `${head}\n${indented(tail.join(" · "))}` : head;
}
