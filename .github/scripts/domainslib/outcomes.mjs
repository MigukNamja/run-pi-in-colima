import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { requiresState } from "../deps-satisfied.mjs";
import { timeoutDiagnosis } from "./hostprint.mjs";
import { verdictOf } from "./runone.mjs";

export function publishLog(root, logPath) {
  assert(root?.length > 0, `the log is copied to ${JSON.stringify(root)}/.sandcastle/logs so the operator can open it after the run, and an empty root copies it beside the runner instead of beside the run`);
  assert(typeof logPath === "string", `the published copy is named after ${JSON.stringify(logPath)}, the file the child wrote its TAP to, and a path that is not text is copied from nowhere and reported as the log`);
  try {
    const dest = join(root, ".sandcastle", "logs", basename(logPath));
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(logPath, dest);
    return dest;
  } catch {
    return logPath;
  }
}

function requiresOutcome(root, requires) {
  assert(root?.length > 0, `each requirement is resolved under ${JSON.stringify(root)}, the tree the run was planned in, and another root answers for a tree that was never provisioned here`);
  assert(requires === undefined || Array.isArray(requires), `the manifest row carries ${JSON.stringify(requires)} as the baked tree this domain needs, and anything that is not a list is walked one character at a time, each reading as a requirement that is missing`);
  const absent = [];
  const stale = [];
  for (const need of requires || []) {
    const st = requiresState(root, need);
    if (st.state === "absent") absent.push(need);
    else if (st.state === "stale") stale.push({ need, served: st.served, current: st.current });
  }
  return { absent, stale };
}

function staleRequiresWhy(stale) {
  assert(Array.isArray(stale), `the FAIL line is written from ${typeof stale} stale requirements, and anything that is not a list prints an empty cause for a domain that was refused`);
  assert(stale.every(({ need }) => typeof need.path === "string" && need.path.length > 0), `the line names the requirement and the tree that serves it, and one without a path tells the operator that undefined is stale`);
  return stale
    .map(
      (s) =>
        `${s.need.path} is served by ${s.need.servedBy} but the baked tree is stale — baked lockfile ${s.served}, current ${s.current} — the served tree is rebuilt by the image, never provisioned into the shared tree; relaunch the launcher (bin/afk.sh) to rebuild the image once`,
    )
    .join("; ");
}

export function runRequiresGate(at, name, requires, notRun) {
  const { root, opts } = at;
  assert(Array.isArray(notRun), `a domain the gate will not run is named in ${typeof notRun} so the run can report how many could not run, and pushing into anything else throws after the decision was taken`);
  assert(name?.length > 0, `the gate's line names ${JSON.stringify(name)}, and a domain with no name prints a refusal the operator cannot tie to a domain in the manifest`);
  const { absent, stale } = requiresOutcome(root, requires);
  if (stale.length > 0) {
    process.stdout.write(`   FAIL ${name} — ${staleRequiresWhy(stale)}\n`);
    return "fail";
  }
  if (absent.length > 0) {
    const why = absent.map((need) => `${need.path} is missing (${need.hint})`).join("; ");
    notRun.push(name);
    process.stdout.write(`   ${opts.strict ? "FAIL" : "SKIP"} ${name} — ${why}\n`);
    return "skip";
  }
  return null;
}

export function runVerdictOutcome(root, name, entry, ran) {
  assert(typeof entry?.command === "string" && entry.command.length > 0, `every verdict line names ${JSON.stringify(entry?.command)}, and a manifest row without one passes or fails a suite the log cannot identify`);
  assert(typeof ran?.logPath === "string", `the verdict is computed from ${JSON.stringify(ran?.logPath)}, the file the child wrote its TAP to, and a path that is not text reads as an empty log with no cause to report`);
  process.stdout.write(`   duration ${name} — ${ran.elapsedSecs}s\n`);
  if (ran.exceeded) {
    process.stdout.write(`   FAIL ${name} — exceeded ${ran.exceeded.timeoutSecs}s — ${entry.command}\n`);
    process.stdout.write(`   log  ${publishLog(root, ran.logPath)}\n`);
    return "fail";
  }
  const verdict = verdictOf(root, ran.logPath, entry);
  if (ran.status === 0 && (verdict === null || verdict === 0)) {
    process.stdout.write(`   PASS ${name} — ${entry.command}\n`);
    return "pass";
  }
  process.stdout.write(`   FAIL ${name} — ${entry.command} exited ${ran.status}${verdict === null ? "" : ` (verdict ${verdict})`}\n`);
  let logText = "";
  try {
    logText = readFileSync(ran.logPath, "utf8");
  } catch {
    logText = "";
  }
  const why = timeoutDiagnosis(logText);
  if (why) process.stdout.write(`   cause ${name} — ${why}\n`);
  process.stdout.write(`   log  ${publishLog(root, ran.logPath)}\n`);
  return "fail";
}

export function executionExitCode(opts, tally, contractOk, notRun) {
  assert([tally?.failed, tally?.passed].every((list) => Array.isArray(list)), `the run's exit code is decided by the lengths of ${JSON.stringify(Object.keys(tally ?? {}))}, and a tally without both lists reads as a run that passed`);
  assert(Array.isArray(notRun), `under --strict every domain the gate skipped turns the run to 1, and a notRun that is not a list has no length to compare`);
  if (tally.failed.length > 0 || contractOk !== "pass") return 1;
  if (opts.strict && notRun.length > 0) return 1;
  if (tally.passed.length === 0 && contractOk !== "pass") return 3;
  return 0;
}
