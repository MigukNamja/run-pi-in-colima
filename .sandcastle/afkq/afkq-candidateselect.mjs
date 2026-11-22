import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { gitOut } from "../afkgit.mjs";
import { fitBlock, indented } from "./afkq-consoleline.mjs";
import { failingOutcome } from "./afkq-probeverdict.mjs";
import { stagingTip } from "./afkq-sweep.mjs";

export function candidateTips(root) {
  const staging = gitOut(["rev-parse", "--verify", "--quiet", "refs/heads/afk/staging"], root) ?? "";
  if (!staging) return { why: "afk/staging does not exist" };
  const main = gitOut(["rev-parse", "main"], root) ?? "";
  if (!main) return { why: "main does not exist" };
  const stagingTree = gitOut(["rev-parse", "afk/staging^{tree}"], root) ?? "";
  const mainTree = gitOut(["rev-parse", "main^{tree}"], root) ?? "";
  if (!stagingTree || !mainTree) return { why: "the tips of afk/staging and main could not be read" };
  return { staging, main, stagingTree, mainTree };
}

export function rebasedCandidate({ root, staging, main, mergeBase }) {
  mkdirSync(join(root, "tmp"), { recursive: true });
  const wt = join(root, "tmp", `afk-candidate-freeze-${process.pid}-${Date.now().toString(36)}`);
  let wtActive = false;
  const cleanup = () => {
    if (!wtActive) return;
    gitOut(["rebase", "--abort"], wt);
    gitOut(["worktree", "remove", "--force", "--force", wt], root);
    rmSync(wt, { recursive: true, force: true });
    wtActive = false;
  };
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
    cleanup();
  }
}

export function selectLandingCandidate(root) {
  const tips = candidateTips(root);
  if (tips.why) return { candidate: null, why: tips.why };
  const { staging, main, stagingTree, mainTree } = tips;
  if (stagingTree === mainTree) return { candidate: null, why: "afk/staging and main hold the same tree — nothing to pre-verify" };
  const mergeBase = gitOut(["merge-base", "main", "afk/staging"], root) ?? "";
  if (!mergeBase) return { candidate: null, why: "afk/staging and main share no merge base" };
  if (mergeBase === main) return { candidate: { sha: staging, tree: stagingTree, stagingTip: staging, mainTip: main, mergeBase, rebased: false }, why: null };
  const frozen = rebasedCandidate({ root, staging, main, mergeBase });
  return frozen.candidate ? { candidate: frozen.candidate, why: null } : { candidate: null, why: frozen.why };
}

export function candidateBucket({ container, host }) {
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
  const steps = [...new Set([...Object.keys(containerCensus ?? {}), ...Object.keys(hostCensus ?? {})])].sort();
  return steps.map((step) => {
    const container = containerCensus?.[step]?.outcome ?? "not-run";
    const host = hostCensus?.[step]?.outcome ?? "not-run";
    return { step, container, host, bucket: candidateBucket({ container, host }) };
  });
}

export function candidateLine(fields) {
  return fitBlock(candidateText(fields));
}

function candidateText({ sha, container, host, containerSecs, hostSecs, failed, unverified, reused }) {
  const head = `==> AFK candidate: ${String(sha).slice(0, 7)} · container ${container} · host ${host} · ${containerSecs}s+${hostSecs}s · diagnostic`;
  const tail = [];
  if (reused) tail.push("host pass reused");
  if (failed.length > 0) tail.push(`failed: ${failed.map((f) => `${f.step} (${f.bucket})`).join(", ")}`);
  if (unverified) tail.push("container unverified");
  return tail.length > 0 ? `${head}\n${indented(tail.join(" · "))}` : head;
}
