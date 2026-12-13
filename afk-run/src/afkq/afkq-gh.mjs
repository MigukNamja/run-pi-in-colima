import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { OUTBOX_FILE } from "./afkq-constants.mjs";

export const GH_TIMEOUT_MS = 30_000;

export function makeGh({ ghToken, repoRoot, ghBin = "gh", timeoutMs = GH_TIMEOUT_MS } = {}) {
  assert(Number.isFinite(timeoutMs) && timeoutMs > 0, `every gh call the queue makes is held to ${JSON.stringify(timeoutMs)}ms and killed past it, and a bound that is not a positive count of milliseconds would hang the pick on a tracker that never answers`);
  assert(Array.isArray(ghBin.split(" ")) && ghBin.length > 0, `the queue's tracker calls go through ${JSON.stringify(ghBin)}, and an empty binary would fail every pick with no command named in the error`);
  const env = { ...process.env };
  if (ghToken) env.GH_TOKEN = ghToken;
  return function gh(args) {
    assert(Array.isArray(args) && args.length > 0, `the queue runs gh with ${JSON.stringify(args)}, and a call with no arguments would ask the tracker what to do instead of asking for a ticket`);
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
  assert(typeof label === "string" && label.length > 0, `the queue picks from the tracker's ${JSON.stringify(label)} queue, and a label that is not one would pick whatever the tracker answers for no label at all`);
  const raw = await gh(["issue", "list", "--state", "open", "--label", label, "--limit", "100", "--json", "number,title,body,comments,labels"]);
  const parsed = JSON.parse(raw);
  assert(typeof parsed === "object" && parsed !== null || Array.isArray(parsed), `the queue reads the tracker's answer as a JSON body, and gh answered ${typeof parsed}, so the pick would be made from something that is not an answer at all`);
  if (!Array.isArray(parsed)) throw new Error(`gh issue list --label ${label} answered ${typeof parsed} where the queue reads a JSON array of issues — the tracker's --json answer changed shape; run that gh call by hand and read what it answers before the next pick`);
  return parsed;
}

export async function postAgentNote({ gh, outboxDir, number, errOut }) {
  assert(Number.isInteger(number) || typeof number === "string", `the agent's outbox note is posted to #${JSON.stringify(number)} and cleared from the outbox under that number, and one that is neither a number nor text would post the note to no ticket`);
  assert(typeof outboxDir === "string", `the note is read out of the outbox directory the session wrote it to (${JSON.stringify(outboxDir)}), and one that is not a path would have the queue look for the agent's note in the launcher's own tree`);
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
  assert(Number.isInteger(number) || typeof number === "string", `the queue asks the tracker how many issues #${JSON.stringify(number)} is blocked by before it picks it, and a number that is neither one nor text would ask about no issue`);
  const raw = await gh(["api", `repos/{owner}/{repo}/issues/${number}`]);
  const parsed = JSON.parse(raw);
  const deps = parsed?.issue_dependencies_summary;
  assert(deps === undefined || deps === null || typeof deps === "object", `the dependency summary the queue reads is an object on the issue, and gh answered ${typeof deps}, so the pick would be judged on no dependency count at all`);
  if (deps == null) throw new Error(`issue_dependencies_summary missing for #${number} — gh API shape drifted`);
  assert(Number.isFinite(Number(deps.blocked_by ?? 0)) && Number(deps.blocked_by ?? 0) >= 0, `the tracker says #${number} is held by ${JSON.stringify(deps.blocked_by)} issue(s), and a count that is not one would park a ticket the tracker does not hold`);
  return Number(deps.blocked_by ?? 0);
}

export async function ghIssueState(gh, number) {
  assert(Number.isInteger(number) || typeof number === "string", `the queue re-reads the state of #${JSON.stringify(number)} before it acts on it, and a number that is neither one nor text would read the state of no issue`);
  try {
    const raw = await gh(["issue", "view", String(number), "--json", "state"]);
    const parsed = JSON.parse(raw);
    assert(parsed === null || parsed === undefined || typeof parsed === "object", `the tracker's answer to a state read is a JSON object, and gh answered ${typeof parsed}, so the queue would act on a state it could not read`);
    return parsed?.state ?? null;
  } catch {
    return null;
  }
}
