import { execFile } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { OUTBOX_FILE } from "./afkq-constants.mjs";

export const GH_TIMEOUT_MS = 30_000;

export function makeGh({ ghToken, repoRoot, ghBin = "gh", timeoutMs = GH_TIMEOUT_MS } = {}) {
  const env = { ...process.env };
  if (ghToken) env.GH_TOKEN = ghToken;
  return function gh(args) {
    return new Promise((res, rej) => {
      execFile(ghBin, args, { cwd: repoRoot, env, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) {
          err.message = `gh ${args.join(" ")} failed: ${err.message}${stderr ? ` — ${String(stderr).trim()}` : ""}`;
          rej(err);
        } else res(String(stdout));
      });
    });
  };
}

export async function ghIssueList(gh, label = "ready-for-agent") {
  const raw = await gh(["issue", "list", "--state", "open", "--label", label, "--limit", "100", "--json", "number,title,body,comments,labels"]);
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error(`gh issue list --label ${label} answered ${typeof parsed} where the queue reads a JSON array of issues — the tracker's --json answer changed shape; run that gh call by hand and read what it answers before the next pick`);
  return parsed;
}

export async function postAgentNote({ gh, outboxDir, number, errOut }) {
  const path = join(outboxDir, OUTBOX_FILE(number));
  let note;
  try {
    note = readFileSync(path, "utf8").trim();
  } catch {
    return false;
  }
  const posted = Boolean(note);
  if (posted) {
    try {
      await gh(["issue", "comment", String(number), "--body", note]);
    } catch (e) {
      errOut.write(`AFK queue: posting the agent's note for #${number} failed — ${e?.message ?? e}; the note never reached the tracker and stays at ${path} — the next pick of #${number} clears it, so post it to the ticket by hand if the evidence matters.\n`);
      return false;
    }
  }
  try {
    rmSync(path, { force: true });
  } catch (e) {
    errOut.write(`AFK queue: the agent's note for #${number}${posted ? " posted but" : ""} could not be removed from ${path} (${e?.message ?? e}) — remove it by hand${posted ? "; a later guard in this same run posts whatever the outbox still holds, so the ticket can carry the note twice" : ""}.\n`);
  }
  return posted;
}

export async function ghBlockedBy(gh, number) {
  const raw = await gh(["api", `repos/{owner}/{repo}/issues/${number}`]);
  const parsed = JSON.parse(raw);
  const deps = parsed?.issue_dependencies_summary;
  if (deps == null) throw new Error(`issue_dependencies_summary missing for #${number} — gh API shape drifted`);
  return Number(deps.blocked_by ?? 0);
}

export async function ghIssueState(gh, number) {
  try {
    const raw = await gh(["issue", "view", String(number), "--json", "state"]);
    return JSON.parse(raw)?.state ?? null;
  } catch {
    return null;
  }
}
