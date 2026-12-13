import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { runGateCommand } from "./afksync-bounded.mjs";
import { land } from "./afksync-landing.mjs";
import { shapeBaseOf } from "./afksync-shape.mjs";

export function humanOnlyGateScriptOf() {
  const here = import.meta.dirname;
  assert(typeof here === "string" && here.length > 0, `humanOnlyGateScriptOf walks up from ${JSON.stringify(here)}, the folder this module ships in, looking for the gate; a module with no folder of its own has no first step for that walk`);
  let dir = here;
  for (let i = 0; i < 5; i++) {
    assert(dir.length > 0, `humanOnlyGateScriptOf looks for the gate in ${JSON.stringify(dir)}, a folder on the way up from the module, and a blank one would look for the gate beside wherever the run was launched rather than in this tree`);
    const candidate = join(dir, ".github", "scripts", "humanonlygate.mjs");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export function defaultImageOwnershipGate() {
  const secs = process.env?.AFK_IMAGEOWNERSHIP_TIMEOUT_SECS;
  assert(secs === undefined || typeof secs === "string", `the image-ownership bound is read from the environment's timeout variable, which arrived as ${typeof secs}; a shell hands it over as text or not at all, and anything else is not a number of seconds the runner can bound the gate by`);
  const n = Number.parseInt(secs ?? "", 10);
  const script = humanOnlyGateScriptOf();
  assert(script === null || (typeof script === "string" && script.length > 0), `the gate's command is the interpreter plus ${JSON.stringify(script)} whenever the walk found the gate, and a blank script path would start the interpreter with nothing to judge, so a tree nobody checked would be reported as checked`);
  return {
    argv: script ? ["node", script, "check"] : null,
    timeoutSecs: Number.isFinite(n) && n > 0 ? n : 30,
  };
}

export function imageOwnershipScriptRefusal(why) {
  assert(typeof why === "string", `imageOwnershipScriptRefusal prints why the gate could not decide as ${JSON.stringify(why)}, which is the only diagnosis the human gets when the gate never ran, and a reason that is not text cannot be printed as one`);
  assert(why.trim().length > 0, `imageOwnershipScriptRefusal was handed a blank reason for a gate that did not decide, and the refusal it builds would tell the human to fix the gate's inputs without saying what is wrong with them`);
  return {
    kind: "capability",
    repair:
      `the image-ownership gate could not decide (${why}) — a did-not-run outcome is a failure at a gate, never a skip, so nothing lands. ` +
      `Fix the gate's inputs (.github/scripts/humanonlygate.mjs beside the runner, with .github/scripts/human-only-paths.json beside it) and re-run bin/afk.sh; the commits stay on the staging branch.`,
    mergeErr: null,
    detail: `image-ownership gate undecided: ${why}`,
  };
}

export function imageOwnershipVerdict({ r, tail, gate, branch }) {
  assert(typeof tail === "string", `imageOwnershipVerdict reads the gate's captured output with .includes() and .trim(), and the capture arrived as ${typeof tail}, so a verdict built on it would throw inside the code that exists to report the gate`);
  assert(Number.isFinite(gate.timeoutSecs) && gate.timeoutSecs > 0, `imageOwnershipVerdict names the bound the gate ran under (${JSON.stringify(gate.timeoutSecs)}s) in the refusal it writes when the gate is killed, and a non-positive bound is no span the runner enforced`);
  if (r.status !== 0) {
    const why = r.timedOut
      ? `the gate exceeded the hard ${gate.timeoutSecs}s bound and was killed`
      : r.status === -1
        ? `the gate could not run (${r.error})`
        : `the gate refused`;
    return {
      kind: "capability",
      repair:
        `the image-ownership gate refused: ${why} — the landing candidate's diff touches the human-only image path set, ` +
        `or the gate could not decide. A session's commits cannot land an edit to the image definition, its build machinery, its smoke batteries, or their pins: the build is docker build on the host (root, build-time egress), and the refusal routes capability → ready-for-human (#570) — ` +
        `the repair is the human's edit to the paths named in the captured output below, never a session's, because the session is the party the ruling refuses. ` +
        `Widening the set is a deliberate edit to .github/scripts/human-only-paths.json (the human-only list), never a bypass. Nothing landed; the commits stay on ${branch}.`,
      mergeErr: tail,
      detail: tail.trim() || `the image-ownership gate exited ${r.status}`,
    };
  }
  if (!tail.includes("humanonly-gate: checked")) {
    return {
      kind: "capability",
      repair:
        `the image-ownership gate exited 0 but its log carries no checked verdict — a did-not-run outcome is a failure at a gate, never a pass: the gate must actually judge the diff against the declared set, so nothing lands.`,
      mergeErr: tail,
      detail: "image-ownership gate produced no verdict",
    };
  }
  return null;
}

export async function runImageOwnershipGate({ root, branch, gate, baseRef = "HEAD" }) {
  assert(typeof root === "string" && root.length > 0, `runImageOwnershipGate runs the gate in ${JSON.stringify(root)} and writes its capture under that root, and a blank one would judge a tree that is not this run's checkout`);
  assert(typeof branch === "string" && branch.length > 0, `runImageOwnershipGate hands ${JSON.stringify(branch)} to the gate as the head of the diff it judges, and a blank branch would leave the gate comparing nothing against nothing and answering that nothing touches the image paths`);
  if (!Array.isArray(gate.argv) || gate.argv.length < 1) {
    return imageOwnershipScriptRefusal("the gate config carries no command — the runner's module tree does not resolve .github/scripts/humanonlygate.mjs");
  }
  if (gate.argv.length >= 2 && gate.argv[0] === "node" && !existsSync(gate.argv[1])) {
    return imageOwnershipScriptRefusal(`${gate.argv[1]} does not exist beside the runner`);
  }
  const base = shapeBaseOf({ root, branch, baseRef });
  if (!base) return imageOwnershipScriptRefusal(`the merge base of ${baseRef} and ${branch} does not resolve`);
  mkdirSync(join(root, "tmp"), { recursive: true });
  const stamp = `afk-imageownership-${process.pid}-${Date.now().toString(36)}`;
  const logPath = join(root, "tmp", `${stamp}.log`);
  try {
    const step = await runGateCommand({ cwd: root, argv: [...gate.argv, "--base", base, "--head", branch], timeoutSecs: gate.timeoutSecs, logPath });
    return imageOwnershipVerdict({ ...step, gate, branch });
  } finally {
    rmSync(logPath, { force: true });
  }
}
