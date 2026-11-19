import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { STAGING_BRANCH } from "../afksync.mjs";
import { gitOut, gitStatus, revListWithSubjects } from "../afkgit.mjs";

export const SUBJECT_SCAN_LIMIT = 500;

export const SETUP_STATUS_FILE = "setup-status.txt";

export const SETUP_TIMEOUT_MS = 300_000;

export function clearSetupStatus(outboxDir) {
  rmSync(join(outboxDir, SETUP_STATUS_FILE), { force: true });
}

export function setupStatusLine(outboxDir) {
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
  const subjects = gitOut(["log", "--format=%s", `-n${limit}`, "HEAD"], root);
  if (!subjects) return new Set();
  const out = new Set();
  for (const m of subjects.matchAll(/^#(\d+):/gm)) out.add(Number(m[1]));
  return out;
}

export function strandedCommitsSinceLastBoundary(root) {
  return revListWithSubjects(root, "HEAD", STAGING_BRANCH).slice(-5);
}

export function stagingStranded(root) {
  const have = gitOut(["rev-parse", "--verify", "--quiet", STAGING_BRANCH], root);
  if (!have) return { stranded: false, stale: false, cleaned: false };
  if (gitStatus(["merge-base", "--is-ancestor", STAGING_BRANCH, "HEAD"], root) === 0) {
    const cleaned = gitOut(["branch", "-d", STAGING_BRANCH], root) !== null;
    return { stranded: false, stale: true, cleaned };
  }
  return { stranded: true, stale: false, cleaned: false };
}
