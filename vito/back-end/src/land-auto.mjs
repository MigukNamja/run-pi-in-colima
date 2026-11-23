import { appendItem } from "./promptbox-store.mjs";
import { readRunRecordOr } from "./runs.mjs";
import { LANDABLE, landRun } from "./land-run.mjs";
import { readSettings } from "./project-settings.mjs";
import { tryGit } from "./land-git.mjs";

function card(ctx, id, body) {
  appendItem(ctx.config.runsDir, id, { kind: "action", body });
}

export async function autoLandRun(ctx, id) {
  if (!readSettings(ctx.config.runsDir).autoLand) return { skipped: "project has not opted in" };
  const record = readRunRecordOr(ctx.config.runsDir, id);
  if (record === null || !LANDABLE.includes(record.status) || !record.branch) return { skipped: "run is not a landable finished run" };
  const sha = tryGit(ctx.config.repoRoot, ["rev-parse", "--verify", `refs/heads/${record.branch}^{commit}`]);
  if (sha === null) return { skipped: "run has no branch" };
  try {
    const landed = await landRun(ctx, record, sha, { auto: true });
    card(ctx, id, { kind: "landed-unattended", ...landed, undo: { action: "undo-land", taskId: id } });
    return { landed };
  } catch (e) {
    const reason = e?.message ?? String(e);
    card(ctx, id, { kind: "needs-you", reason, status: e?.status ?? 500 });
    return { needsYou: reason };
  }
}
