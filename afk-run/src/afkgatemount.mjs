import { spawnSync } from "node:child_process";

const TREE_REV = "HEAD^{tree}";

function treeOf(cwd, argv, execPath) {
  const [cmd, ...args] = argv;
  const r = spawnSync(cmd ?? execPath, args, { cwd, encoding: "utf8", timeout: 120000 });
  return { tree: r.status === 0 ? String(r.stdout ?? "").trim() : null, err: r.error ? String(r.error.message ?? r.error) : String(r.stderr ?? "").trim() };
}

function mountRefusal(detail, mergeErr) {
  return {
    kind: "plumbing",
    repair:
      `the whole-tree gate's docker egress wrap does not mount the gate worktree: ${detail} — the suite and the V8 capture would judge a different tree than the one being landed, so nothing was tested and nothing lands (fail closed). ` +
      `This is the gate's own mount plan, not a ticket's change.`,
    mergeErr,
    detail,
  };
}

export function mountedTreeRefusal({ wt, deny }) {
  if (deny?.plan?.mode !== "docker") return null;
  const execPath = deny.execPath ?? process.execPath;
  const want = treeOf(wt, ["git", "rev-parse", TREE_REV], execPath);
  if (!want.tree) return null;
  const wrapped = [execPath, ".github/scripts/egress-deny.mjs", "exec", "--plan", JSON.stringify(deny.plan), "--", "git", "rev-parse", TREE_REV];
  const got = treeOf(wt, wrapped, execPath);
  if (got.tree === want.tree) return null;
  if (got.tree) return mountRefusal(`the worktree's tree is ${want.tree} but the container's /home/agent/workspace is ${got.tree} (plan root ${deny.plan.root}, worktree ${wt})`, null);
  return mountRefusal(`git could not read the tree inside the container (plan root ${deny.plan.root}, worktree ${wt})`, got.err);
}
