import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { STAGING_BRANCH } from "../afksync.mjs";
import { gitOut, gitStatus, revListWithSubjects } from "../afkgit.mjs";

export const SUBJECT_SCAN_LIMIT = 500;

export const SETUP_STATUS_FILE = "setup-status.txt";

export const SETUP_TIMEOUT_MS = 300_000;

export function clearSetupStatus(outboxDir) {
  assert(typeof outboxDir === "string", `clearSetupStatus removes the install-outcome file the sandbox wrote into ${JSON.stringify(outboxDir)}, and a directory that is not a string joins into a path no directory owns`);
  assert(outboxDir.length > 0, `clearSetupStatus removes the install-outcome file from a non-blank outbox directory, and a blank one joins to a path relative to wherever the run was launched, clearing a file the sandbox never wrote and leaving this one behind`);
  rmSync(join(outboxDir, SETUP_STATUS_FILE), { force: true });
}

export function setupStatusLine(outboxDir) {
  assert(typeof outboxDir === "string", `setupStatusLine reads the install outcome the sandbox recorded in ${JSON.stringify(outboxDir)}, and a directory that is not a string joins into a path no directory owns`);
  assert(outboxDir.length > 0, `setupStatusLine reads the install outcome from a non-blank outbox directory, and a blank one reads a status file beside wherever the run was launched and prints that directory's outcome as this sandbox's`);
  let raw = null;
  try {
    raw = readFileSync(join(outboxDir, SETUP_STATUS_FILE), "utf8");
  } catch {
    raw = null;
  }
  if (raw !== null) rmSync(join(outboxDir, SETUP_STATUS_FILE), { force: true });
  const line = raw === null ? "" : String(raw).split("\n", 1)[0].replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200);
  return line ? `AFK setup: ${line}` : "AFK setup: status unavailable — the sandbox recorded no install outcome";
}

export function landedIssueNumbers(root, limit = SUBJECT_SCAN_LIMIT) {
  assert(typeof root === "string" && root.length > 0, `landedIssueNumbers reads the landed ticket numbers out of the history of ${JSON.stringify(root)}, and a blank repo path would log wherever the run was launched and mark as landed tickets this repository never landed`);
  assert(Number.isSafeInteger(limit) && limit > 0, `landedIssueNumbers scans the last ${JSON.stringify(limit)} commit subjects of HEAD for ticket numbers, and a limit that is not a positive whole number is no count of subjects the scan accepts, so tickets already landed would be picked again`);
  const subjects = gitOut(["log", "--format=%s", `-n${limit}`, "HEAD"], root);
  if (!subjects) return new Set();
  const out = new Set();
  for (const m of subjects.matchAll(/^#(\d+):/gm)) out.add(Number(m[1]));
  return out;
}

export function strandedCommitsSinceLastBoundary(root) {
  assert(typeof root === "string", `strandedCommitsSinceLastBoundary logs the commits the staging branch carries beyond the host branch in the repository at ${JSON.stringify(root)}, which is the directory the repair prompt describes the strand to the human in`);
  assert(root.length > 0, `strandedCommitsSinceLastBoundary was handed a blank repository directory, and a blank path logs in wherever the run happened to launch, so another checkout's commits would be shown as this strand's work`);
  return revListWithSubjects(root, "HEAD", STAGING_BRANCH).slice(-5);
}

export function stagingStranded(root) {
  assert(typeof root === "string", `stagingStranded resolves the staging branch in the repository at ${JSON.stringify(root)}, the checkout the startup reads the stranded-work state out of`);
  assert(root.length > 0, `stagingStranded was handed a blank repository directory, and a blank path resolves the staging branch in whatever repository the run launched from, so an unrelated branch there would strand a night that has nothing to land`);
  const have = gitOut(["rev-parse", "--verify", "--quiet", STAGING_BRANCH], root);
  if (!have) return { stranded: false, stale: false, cleaned: false };
  if (gitStatus(["merge-base", "--is-ancestor", STAGING_BRANCH, "HEAD"], root) === 0) {
    const cleaned = gitOut(["branch", "-d", STAGING_BRANCH], root) !== null;
    return { stranded: false, stale: true, cleaned };
  }
  return { stranded: true, stale: false, cleaned: false };
}
