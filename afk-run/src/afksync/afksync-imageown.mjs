import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { runGateCommand } from "./afksync-bounded.mjs";
import { land } from "./afksync-landing.mjs";
import { shapeBaseOf } from "./afksync-shape.mjs";

export function humanOnlyGateScriptOf() {
  let dir = import.meta.dirname;
  for (let i = 0; i < 5; i++) {
    const candidate = join(dir, ".github", "scripts", "humanonlygate.mjs");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export function defaultImageOwnershipGate() {
  const n = Number.parseInt(process.env?.AFK_IMAGEOWNERSHIP_TIMEOUT_SECS ?? "", 10);
  const script = humanOnlyGateScriptOf();
  return {
    argv: script ? ["node", script, "check"] : null,
    timeoutSecs: Number.isFinite(n) && n > 0 ? n : 30,
  };
}

export function imageOwnershipScriptRefusal(why) {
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
