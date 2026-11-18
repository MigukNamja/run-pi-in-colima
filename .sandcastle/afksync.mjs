
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { mountedTreeRefusal } from "./afkgatemount.mjs";

export const STAGING_BRANCH = "afk/staging";
export const RECONCILE_MIN_GIT = "2.38";
export const SUITE_MIN_BASH = "4.2";
const BASH_INSTALL_HINT =
  "install bash 4.2+: brew install bash (macOS ships 3.2 at /bin/bash; the tracer needs BASH_XTRACEFD)";

const HOST_TOOL_LINE = /^[ \t]*FAIL[ \t]+\S+[ \t]+—[ \t]+the step cannot run here:[ \t]*(install [^\n]*)$/m;

function readGateLog(logPath) {
  try {
    return readFileSync(logPath, "utf8");
  } catch {
    return "";
  }
}

export function hostToolGap(output) {
  const m = String(output ?? "").match(HOST_TOOL_LINE);
  return m ? m[1].trim() : null;
}

function hostToolGapRefusal({ gap, logPath }) {
  return {
    kind: "capability",
    repair:
      `the whole-tree gate cannot run on this host — ${gap}. ` +
      `That is the host's toolchain, not the tree: installing it and re-running IS the repair (no session, no repair commit), and nothing lands until the host can test the tree.`,
    mergeErr: tailOf(logPath),
    detail: `host toolchain gap for the whole-tree gate: ${gap}`,
  };
}

function git(args, cwd) {
  try {
    const r = execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { status: 0, stdout: r, stderr: "" };
  } catch (e) {
    return { status: e.status ?? 1, stdout: e.stdout ?? "", stderr: e.stderr ?? String(e?.message ?? e) };
  }
}

function revOf(root, ref) {
  return (git(["rev-parse", ref], root).stdout || "").trim();
}

function preflight(syncPath, root) {
  try {
    execFileSync("bash", [syncPath, "--preflight"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { ok: true, stderr: "" };
  } catch (e) {
    return { ok: false, stderr: (e?.stderr ?? "").trim() || String(e?.message ?? e) };
  }
}

export function classifyMergeFailure(mergeStderr) {
  return /not possible to fast-forward|not a fast-forward/i.test(mergeStderr ?? "") ? "non-ff" : "unknown";
}

export function mergeBlockedLabel(kind) {
  switch (kind) {
    case "non-ff":
    case "suite":
    case "deep":
    case "shape":
    case "hook":
    case "container":
    case "coverage":
      return "ready-for-agent";
    case "untraceable":
      return "ready-for-human";
    default:
      return "ready-for-human";
  }
}

export function parseGitVersion(v) {
  const m = String(v ?? "").match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

export function versionAtLeast(v, min = RECONCILE_MIN_GIT) {
  const a = parseGitVersion(v);
  const b = parseGitVersion(min);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

function bashVersionOf(candidate) {
  try {
    return execFileSync(candidate, ["-c", 'printf %s "${BASH_VERSINFO[0]}.${BASH_VERSINFO[1]}"'], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

export function findBash42(env = process.env) {
  const candidates = [env?.BASHCOV_BASH, "/opt/homebrew/bin/bash", "/usr/local/bin/bash", "bash"].filter(Boolean);
  let firstVersion = "";
  for (const candidate of candidates) {
    if (candidate.includes("/") && !existsSync(candidate)) continue;
    const version = bashVersionOf(candidate);
    if (!firstVersion && version) firstVersion = version;
    if (version && versionAtLeast(version, SUITE_MIN_BASH)) return { path: candidate, version };
  }
  return { path: null, version: firstVersion };
}

function suiteBashRefusal(gate, env = process.env) {
  const override = gate?.bashVersion;
  const found = override ? { path: "suiteGate.bashVersion", version: String(override) } : findBash42(env);
  if (found.path && versionAtLeast(found.version, SUITE_MIN_BASH)) return null;
  const seen = found.version ? ` (the first candidate reports ${found.version})` : "";
  return {
    kind: "capability",
    repair: `the whole-tree gate's suite needs bash ${SUITE_MIN_BASH}+ (BASH_XTRACEFD); no qualifying bash was found${seen}. ${BASH_INSTALL_HINT}. The suite cannot run, so no unverified tree lands.`,
    mergeErr: null,
    detail: `bash too old for the suite gate: ${found.version || "none found"}`,
  };
}

export function defaultSuiteGate(env = process.env) {
  const n = Number.parseInt(env?.AFK_TEST_TIMEOUT_SECS ?? "", 10);
  return {
    gitVersion: null,
    bashVersion: null,
    installArgv: ["bash", [resolve(import.meta.dirname, "..", "bin", "lib", "safeinstall.sh"), resolve(import.meta.dirname, "..", "..", "bin", "lib", "safeinstall.sh")].find(existsSync) ?? "bin/lib/safeinstall.sh", "host", "ci", "--no-audit", "--no-fund", "--loglevel=error"],
    testArgv: ["npm", "run", "verify", "--", "--all", "--strict"],
    captureArgv: ["node", ".github/scripts/suite-guard.mjs", ...COVERAGE_CAPTURE_GLOBS],
    convertArgv: ["node", "test/lib/v8tolcov.mjs", "--v8", "coverage/v8", "--out", "coverage", "--min-files", "40", "--strict"],
    timeoutSecs: Number.isFinite(n) && n > 0 ? n : 600,
  };
}

/**
 * The suite globs whose node --test execution produces the boundary's only V8
 * capture (#654): the same nine node-globs the coverage script in
 * package.json runs, mirrored here so a glob change that loses one side fails
 * afk-run/test/diffcov.test.mjs's drift pin instead of silently unmeasuring a
 * domain.
 */
export const COVERAGE_CAPTURE_GLOBS = [
  "test/*.test.mjs",
  "credential-proxy/test/*.test.mjs",
  "afk-run/test/*.test.mjs",
  "herdr/test/*.test.mjs",
  "tui-run/test/*.test.mjs",
  "vmguard/test/*.test.mjs",
  "comment-gate/test/*.test.mjs",
  "vito/orchestrator/test/*.test.mjs",
  "vito/back-end/test/*.test.mjs",
];

export function suitePassPath(root) {
  return join(root, ".sandcastle", "last-suite-pass.json");
}

function readSuitePass(root) {
  try {
    const rec = JSON.parse(readFileSync(suitePassPath(root), "utf8"));
    return rec && typeof rec === "object" ? rec : null;
  } catch {
    return null;
  }
}

function writeSuitePass(root, rec) {
  mkdirSync(join(root, ".sandcastle"), { recursive: true });
  const tmp = `${suitePassPath(root)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(rec, null, 2)}\n`);
  renameSync(tmp, suitePassPath(root));
}

export function defaultDeepGate(env = process.env) {
  const min = Number.parseInt(env?.AFK_DEEP_MIN_TICKETS ?? "", 10);
  const secs = Number.parseInt(env?.AFK_DEEP_TIMEOUT_SECS ?? "", 10);
  return {
    argv: ["bash", "test/e2e/smoke.sh"],
    minTickets: Number.isFinite(min) && min > 0 ? min : 5,
    timeoutSecs: Number.isFinite(secs) && secs > 0 ? secs : 1800,
  };
}

export function deepRequiredPath(root) {
  return join(root, ".sandcastle", "deepRequired");
}

export function deepPassPath(root) {
  return join(root, ".sandcastle", "last-deep-pass.json");
}

function readDeepRequired(root) {
  try {
    const rec = JSON.parse(readFileSync(deepRequiredPath(root), "utf8"));
    return rec && typeof rec === "object" ? rec : null;
  } catch {
    return null;
  }
}

export function writeDeepRequired(root, rec) {
  mkdirSync(join(root, ".sandcastle"), { recursive: true });
  const tmp = `${deepRequiredPath(root)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(rec, null, 2)}\n`);
  renameSync(tmp, deepRequiredPath(root));
}

export function deepGateRequired({ root, branch, gate, landedTickets = null, extraTickets = 0 }) {
  const landed = landedTickets instanceof Set ? new Set(landedTickets) : landedTicketNumbers(root);
  for (const n of pendingTicketNumbers(root, branch)) landed.add(n);
  return landed.size + extraTickets >= gate.minTickets || existsSync(deepRequiredPath(root));
}

function clearDeepRequired(root) {
  try {
    rmSync(deepRequiredPath(root), { force: true });
  } catch {}
}

function readDeepPass(root) {
  try {
    const rec = JSON.parse(readFileSync(deepPassPath(root), "utf8"));
    return rec && typeof rec === "object" ? rec : null;
  } catch {
    return null;
  }
}

function writeDeepPass(root, rec) {
  mkdirSync(join(root, ".sandcastle"), { recursive: true });
  const tmp = `${deepPassPath(root)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(rec, null, 2)}\n`);
  renameSync(tmp, deepPassPath(root));
}

const TICKET_SUBJECT_LIMIT = 500;

function ticketNumbersIn(root, gitArgs) {
  const log = git(["log", "--format=%s", ...gitArgs], root);
  const out = new Set();
  if (log.status !== 0) return out;
  for (const m of (log.stdout || "").matchAll(/^#(\d+):/gm)) out.add(Number(m[1]));
  return out;
}

function landedTicketNumbers(root) {
  return ticketNumbersIn(root, [`-n${TICKET_SUBJECT_LIMIT}`, "HEAD"]);
}

function pendingTicketNumbers(root, branch) {
  return ticketNumbersIn(root, [`HEAD..${branch}`]);
}

function appendFdOf(logPath) {
  try {
    return { fd: openSync(logPath, "a"), error: null };
  } catch (e) {
    return { fd: null, error: `cannot write ${logPath}: ${e?.message ?? e}` };
  }
}

function killBounded(child) {
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {}
  }
}

function awaitBoundedExit(child, timeoutSecs) {
  return new Promise((res) => {
    let settled = false;
    let timedOut = false;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      res(r);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killBounded(child);
    }, timeoutSecs * 1000);
    child.on("error", (e) => finish({ status: -1, timedOut, error: String(e?.message ?? e) }));
    child.on("exit", (code, signal) => finish({ status: signal ? -1 : (code ?? -1), timedOut, error: null }));
  });
}

export async function runBounded(cwd, argv, timeoutSecs, logPath, env = undefined) {
  const { fd, error } = appendFdOf(logPath);
  if (error) return { status: -1, timedOut: false, error };
  try {
    const child = spawn(argv[0], argv.slice(1), { cwd, stdio: ["ignore", fd, fd], detached: true, ...(env ? { env } : {}) });
    return await awaitBoundedExit(child, timeoutSecs);
  } finally {
    try {
      closeSync(fd);
    } catch {}
  }
}

function tailOf(logPath, maxLines = 40) {
  try {
    return readFileSync(logPath, "utf8").trimEnd().split("\n").slice(-maxLines).join("\n");
  } catch {
    return "(no captured output)";
  }
}

async function runGateCommand({ cwd, argv, timeoutSecs, logPath, env = undefined }) {
  const r = await runBounded(cwd, argv, timeoutSecs, logPath, env);
  return { r, tail: tailOf(logPath), full: readGateLog(logPath) };
}

function skipLineOf(text, matches) {
  return text.split("\n").find(matches) ?? null;
}

const DOMAIN_RUN_LINE = /^\s*RUN\s+(.+?)\s+—/;
const DOMAIN_OUTCOME_LINE = /^\s*(PASS|FAIL|SKIP)\s+(.+?)\s+—/;
const DOMAIN_SUMMARY_LINE = /^\s*contract group:\s*(PASS|FAIL)\s+—/;
const DOMAIN_PROGRESS_LINE = /^domains:\s*(.+?)\s+(?:progressing|still running)\s+—\s+(\d+)s elapsed/;
const DOMAIN_OUTCOMES = { PASS: "pass", FAIL: "fail", SKIP: "skipped" };
const DOMAIN_STATES = { pass: "finished — PASS", fail: "finished — FAIL", skipped: "did not run (skipped)" };

function domainAnnounced(stream) {
  const announced = [];
  const seen = new Set();
  for (const line of String(stream ?? "").split("\n")) {
    const m = DOMAIN_RUN_LINE.exec(line);
    if (m && !seen.has(m[1])) {
      seen.add(m[1]);
      announced.push(m[1]);
    }
  }
  return { announced, seen };
}

function domainOutcomes(stream, canon) {
  const outcomes = new Map();
  for (const line of String(stream ?? "").split("\n")) {
    const m = DOMAIN_OUTCOME_LINE.exec(line);
    if (m) {
      outcomes.set(canon(m[2]), DOMAIN_OUTCOMES[m[1]]);
      continue;
    }
    const s = DOMAIN_SUMMARY_LINE.exec(line);
    if (s) outcomes.set(canon("contract group"), s[1] === "PASS" ? "pass" : "fail");
  }
  return outcomes;
}

function domainProgressMarks(stream, canon) {
  const marks = new Map();
  for (const line of String(stream ?? "").split("\n")) {
    const m = DOMAIN_PROGRESS_LINE.exec(line);
    if (m) marks.set(canon(m[1]), Number(m[2]));
  }
  return marks;
}

export function domainStatusRows(stream) {
  const { announced, seen } = domainAnnounced(stream);
  const canon = (name) => {
    if (seen.has(name)) return name;
    const prefixed = announced.filter((a) => a.startsWith(`${name} `));
    return prefixed.length === 1 ? prefixed[0] : name;
  };
  const outcomes = domainOutcomes(stream, canon);
  const marks = domainProgressMarks(stream, canon);
  return announced.map((name) => {
    const outcome = outcomes.get(name);
    const mark = marks.get(name);
    const state = DOMAIN_STATES[outcome] ?? "still running at the kill";
    const markSuffix = Number.isFinite(mark) ? ` — last progress mark ${mark}s elapsed` : outcome ? "" : " — no progress mark yet";
    return { name, cell: `${state}${markSuffix}` };
  });
}

export function domainStatusTable(stream) {
  const header = "Where each domain stood when the verify run was killed:";
  const rows = domainStatusRows(stream);
  if (rows.length === 0) {
    return `${header}\n    (the captured output carries no domains-runner lines — the kill landed before the domains runner announced any domain)`;
  }
  const width = Math.max(...rows.map((r) => r.name.length));
  return `${header}\n${rows.map((r) => `    ${r.name.padEnd(width)}  ${r.cell}`).join("\n")}`;
}

export function defaultShapeGate() {
  return {
    argv: ["bash", ".github/scripts/verify-local.sh", "--only", "health", "--strict"],
    timeoutSecs: 120,
  };
}

function shapeRepair({ hostBranch, branch, timedOut, timeoutSecs, error }) {
  const why = timedOut
    ? `the shape gate exceeded the hard ${timeoutSecs}s bound and was killed — no unratified tree lands; raise the bound only if repowise is legitimately slow, never to wave the gate.`
    : error
      ? `the shape gate could not run (${error}) — the landing is refused until the gate can run (fail closed).`
      : `the shape gate refused — either this branch introduces or worsens a code-shape finding at high severity or above (repowise's finding lines, file:line included, are the output below), or the step could not run here: the gate runs the mirror --strict, so a missing tool FAILS with its install hint in the output below, never skips.`;
  return (
    `${why}\n` +
    `Re-run it by hand, exactly the command the boundary ran:\n` +
    `    VERIFY_BASE=$(git merge-base ${hostBranch} ${branch}) VERIFY_HEAD=${branch} bash .github/scripts/verify-local.sh --only health --strict\n` +
    `Fix the finding in the change and commit to ${branch} — the next boundary re-runs the gate and lands; nothing reached ${hostBranch}.`
  );
}

function shapeMisconfigRefusal() {
  return {
    repair: "the shape gate is misconfigured (no command) — the tree cannot be shape-checked, so nothing lands (fail closed: an unchecked tree never lands).",
    mergeErr: null,
    detail: "shape gate misconfigured",
  };
}

function shapeBaseOf({ root, branch, baseRef = "HEAD" }) {
  const mb = git(["merge-base", baseRef, branch], root);
  if (mb.status !== 0) return null;
  return (mb.stdout || "").trim() || null;
}

function shapeSkipLine(text) {
  return skipLineOf(text, (l) => l.trimStart().startsWith("SKIP "));
}

function shapeSkipRefusal({ skipLine, captured }) {
  return {
    repair: `the shape gate exited 0 but its log carries a skip — a did-not-run outcome is a failure at a gate, never a pass (#543): the step must run --strict, where a missing tool refuses instead of skipping. The skip line:\n    ${skipLine.trim()}`,
    mergeErr: captured,
    detail: `shape gate skipped: ${skipLine.trim()}`,
  };
}

function shapeFailRefusal({ r, gate, hostBranch, branch, captured }) {
  return {
    repair: shapeRepair({ hostBranch, branch, timedOut: r.timedOut, timeoutSecs: gate.timeoutSecs, error: r.status === -1 ? r.error : null }),
    mergeErr: captured,
    detail: captured.trim() || `the shape gate exited ${r.status}`,
  };
}

function shapeGateVerdict({ r, tail, gate, hostBranch, branch }) {
  if (r.status !== 0) return shapeFailRefusal({ r, gate, hostBranch, branch, captured: tail });
  const skipLine = shapeSkipLine(tail);
  if (!skipLine) return null;
  return shapeSkipRefusal({ skipLine, captured: tail });
}

async function runShapeGate({ root, branch, hostBranch, gate, baseRef = "HEAD" }) {
  if (!Array.isArray(gate.argv) || gate.argv.length === 0) return shapeMisconfigRefusal();
  const base = shapeBaseOf({ root, branch, baseRef });
  if (!base) return null;
  mkdirSync(join(root, "tmp"), { recursive: true });
  const stamp = `afk-shape-${process.pid}-${Date.now().toString(36)}`;
  const logPath = join(root, "tmp", `${stamp}.log`);
  try {
    const step = await runGateCommand({ cwd: root, argv: gate.argv, timeoutSecs: gate.timeoutSecs, logPath, env: { ...process.env, VERIFY_BASE: base, VERIFY_HEAD: branch } });
    return shapeGateVerdict({ ...step, gate, hostBranch, branch });
  } finally {
    rmSync(logPath, { force: true });
  }
}

function humanOnlyGateScriptOf() {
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

function imageOwnershipScriptRefusal(why) {
  return {
    kind: "capability",
    repair:
      `the image-ownership gate could not decide (${why}) — a did-not-run outcome is a failure at a gate, never a skip, so nothing lands. ` +
      `Fix the gate's inputs (.github/scripts/humanonlygate.mjs beside the runner, with .github/scripts/human-only-paths.json beside it) and re-run bin/afk.sh; the commits stay on the staging branch.`,
    mergeErr: null,
    detail: `image-ownership gate undecided: ${why}`,
  };
}

function imageOwnershipVerdict({ r, tail, gate, branch }) {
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

async function runImageOwnershipGate({ root, branch, gate, baseRef = "HEAD" }) {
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

function ticketRefsFromLog(log) {
  const seen = new Set();
  const refs = [];
  for (const line of (log.stdout || "").split("\n")) {
    const m = line.match(/^#(\d+): ?(.*)$/);
    if (!m || seen.has(m[1])) continue;
    seen.add(m[1]);
    refs.push(m[2].trim() ? `#${m[1]} ${m[2].trim()}` : `#${m[1]}`);
  }
  return refs;
}

function boundedSubjectList(refs) {
  let s = "";
  let dropped = false;
  for (const r of refs) {
    const next = s ? `${s}, ${r}` : r;
    if (next.length > 240) {
      dropped = true;
      break;
    }
    s = next;
  }
  return { s, dropped };
}

export function reconcileSubject(root, branch, hostBranch, commitCount) {
  const head = `Reconcile ${branch} into ${hostBranch}`;
  const log = git(["log", "--reverse", "--format=%s", `${hostBranch}..${branch}`], root);
  const refs = ticketRefsFromLog(log);
  if (refs.length === 0) return `${head} (${commitCount} commit${commitCount === 1 ? "" : "s"})`;
  const { s, dropped } = boundedSubjectList(refs);
  return `${head}: ${s}${dropped ? " …" : ""}`;
}

export const MAX_REDS_SHOWN = 3;

export function failingTestsFrom(text) {
  const names = [];
  const seen = new Set();
  for (const line of String(text ?? "").split("\n")) {
    const m = /^not ok \d+ - (.*)$/.exec(line.trimEnd());
    if (!m) continue;
    const name = m[1].replace(/\\#/g, "#").trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

function redsLine(reds) {
  const shown = reds.slice(0, MAX_REDS_SHOWN);
  const more = reds.length - shown.length;
  const named = shown.map((n) => `"${n}"`).join(" · ");
  return `==> The AFK run's sync refused on ${reds.length} red${reds.length === 1 ? "" : "s"}: ${named}${more > 0 ? ` · +${more} more` : ""}`;
}

export function printRefusal({ branch, hostBranch, repair, mergeErr, reds = null, out = process.stderr }) {
  const lines = [
    `==> The AFK run's end-of-run sync refused — this run's commits are safe on the staging branch (${branch}).`,
  ];
  if (reds && reds.length > 0) lines.push(redsLine(reds));
  lines.push("", ...repair.split("\n").map((l) => `    ${l}`));
  if (mergeErr && mergeErr.trim()) {
    lines.push("", "    git's real output (captured, not swallowed):", ...mergeErr.trimEnd().split("\n").map((l) => `    ${l}`));
  }
  lines.push(
    "",
    "    The runner never stashes, resets, or aborts on its own — the repair is yours.",
    "    To land this run's work once the tree is repaired:",
    `        git merge --ff-only ${branch}`,
    `    Then remove the staging branch — only after the merge has landed:`,
    `        git branch -d ${branch}`,
    `    The run-end report attributes only what reached ${hostBranch}; the rest stays on ${branch}.`,
    "",
  );
  out.write(lines.join("\n"));
}

export function nonFfRepair(hostBranch, branch = STAGING_BRANCH) {
  return (
    `main moved during the run — the merge is not a fast-forward. The boundary's own gated rebase could not take the divergence either, ` +
    `so compare the two sides (\`git log --oneline ${hostBranch}..${branch}\` vs \`git log --oneline ${branch}..${hostBranch}\`), ` +
    `then merge by hand; the runner never force-merges and never rewrites ${hostBranch}'s history.`
  );
}

function checkCapability({ root, gate }) {
  const version = (gate.gitVersion ?? git(["--version"], root).stdout ?? "").trim();
  if (versionAtLeast(version)) return null;
  return {
    kind: "capability",
    repair:
      `the gated reconcile merge needs git ${RECONCILE_MIN_GIT}+ (merge-tree --write-tree); this host runs ${version || "an unparseable git"} — ` +
      `the runner will not attempt a merge it cannot pre-check. Upgrade git, or merge by hand.`,
    mergeErr: null,
    detail: `git too old for the reconcile fallback: ${version || "unknown"}`,
  };
}

function probeMergedTree({ root, branch, hostBranch }) {
  const mt = git(["merge-tree", "--write-tree", "HEAD", branch], root);
  if (mt.status === 1) {
    return {
      tree: null,
      refusal: {
        kind: "non-ff",
        repair: nonFfRepair(hostBranch, branch),
        mergeErr: mt.stderr.trim() || "merge-tree reported a conflict between the two sides.",
        detail: mt.stderr.trim() || "merge-tree conflict",
      },
    };
  }
  if (mt.status !== 0) {
    return {
      tree: null,
      refusal: {
        kind: "plumbing",
        repair:
          "the read-only merge pre-check (git merge-tree) failed — git's real output below is the diagnosis; " +
          "the runner will not attempt a real merge without a clean pre-check (fail closed).",
        mergeErr: mt.stderr,
        detail: mt.stderr.trim(),
      },
    };
  }
  return { tree: (mt.stdout || "").split("\n")[0].trim(), refusal: null };
}

function keepGateLog({ root, wt, logPath, refusal, verifyLog = null }) {
  if (!refusal) return refusal;
  let kept = null;
  let text = "";
  try {
    const dir = join(root, ".sandcastle", "logs");
    const path = join(dir, `gate-${logPath.split("/").pop()}`);
    mkdirSync(dir, { recursive: true });
    text = readFileSync(logPath, "utf8");
    writeFileSync(path, text);
    kept = path.split("/").pop();
  } catch {
    return refusal;
  }
  refusal.repair = `${refusal.repair}\nThe whole captured gate output is kept at .sandcastle/logs/${kept} — the throwaway worktree that produced it is already removed.`;
  const reds = failingTestsFrom(text);
  if (reds.length > 0) refusal.reds = reds;
  const durable = verifyLog ? existsSync(verifyLog) : false;
  if (durable) {
    refusal.repair =
      `${refusal.repair}\nEvery domain's own TAP log — passing domains included — is kept under .sandcastle/logs/${basename(dirname(verifyLog))}/ ` +
      `(${basename(verifyLog)} there is the domains runner's merged TAP stream).`;
  }
  const domains = durable ? null : keepDomainLogs({ root, wt, stamp: logPath.split("/").pop().replace(/\.log$/, "") });
  if (domains) {
    refusal.repair = `${refusal.repair}\nEvery domain suite's own TAP log is kept under .sandcastle/logs/${domains}/ — the failing domain's per-test assertion text (the per-test assertion, the error, the timing) lives there, not in the captured tail above.`;
  }
  return refusal;
}

function keepDomainLogs({ root, wt, stamp }) {
  const from = join(wt, ".sandcastle", "logs");
  let names = [];
  try {
    names = readdirSync(from).filter((n) => n.endsWith(".log"));
  } catch {
    return null;
  }
  if (names.length === 0) return null;
  const dir = join(root, ".sandcastle", "logs", `gate-${stamp}.domains`);
  try {
    mkdirSync(dir, { recursive: true });
    for (const n of names) copyFileSync(join(from, n), join(dir, n));
  } catch {
    return null;
  }
  return `gate-${stamp}.domains`;
}

function gateStepRefusal({ repair, logPath, detail }) {
  return { kind: "suite", repair, mergeErr: tailOf(logPath), detail };
}

function depsStepRefusal({ r, gate, logPath, full }) {
  const gap = hostToolGap(full);
  if (gap) return hostToolGapRefusal({ gap, logPath });
  return gateStepRefusal({
    repair:
      `provisioning the tree's declared dependencies for the whole-tree gate failed (the mirror's deps step, verify-local.sh --only deps --strict)${r.timedOut ? ` — killed at the hard ${gate.timeoutSecs}s bound` : ""} — the suite step cannot run without them, so the tree cannot be tested and nothing lands (fail closed). Captured output below.`,
    logPath,
    detail: `whole-tree gate dependency install failed: ${r.error ?? ""}`.trim(),
  });
}

async function installMergedDeps({ wt, gate, logPath }) {
  if (!Array.isArray(gate.installArgv) || gate.installArgv.length === 0) return null;
  const inst = await runGateCommand({ cwd: wt, argv: gate.installArgv, timeoutSecs: gate.timeoutSecs, logPath });
  if (inst.r.status !== 0) {
    return gateStepRefusal({
      repair:
        `dependency install for the whole-tree gate failed${inst.r.timedOut ? ` (killed at the hard ${gate.timeoutSecs}s bound)` : ""} — the verify run cannot go host-side, so the tree cannot be tested and nothing lands (fail closed). Captured output below.`,
      logPath,
      detail: `whole-tree gate install failed: ${inst.r.error ?? ""}`.trim(),
    });
  }
  const deps = await runGateCommand({ cwd: wt, argv: ["bash", ".github/scripts/verify-local.sh", "--only", "deps", "--strict"], timeoutSecs: gate.timeoutSecs, logPath });
  if (deps.r.status === 0) return null;
  return depsStepRefusal({ r: deps.r, gate, logPath, full: deps.full });
}

function egressDenyRefusal(plan) {
  const probe = plan.probe ?? {};
  const parts = [probe.unshare ? `unshare: ${probe.unshare}` : null, probe.docker ? `docker: ${probe.docker}` : null, probe.image ? `image: ${probe.image}` : null].filter(Boolean);
  return {
    kind: "capability",
    repair:
      `the whole-tree gate cannot run under the subprocess egress deny (#568) — no deny mechanism is available here (${parts.join("; ")}). The landing refuses to test the tree with the internet open, so nothing lands: install a mechanism — unshare (util-linux + iproute2 on Linux) or a working docker with the repo's images built (bin/afk.sh builds sandcastle:run-pi-in-colima-afk) — and re-run. That is the host's capability, not the tree: no session, no repair commit.`,
    mergeErr: null,
    detail: `egress deny unavailable for the suite gate: ${parts.join("; ")}`,
  };
}

function probeSpawnFacts({ wt, execPath }) {
  let real = null;
  try {
    real = realpathSync(execPath);
  } catch {
    real = null;
  }
  const interpreter = real && real !== execPath ? `${execPath} → ${real}` : execPath;
  return `cwd ${wt}: ${existsSync(wt) ? "present" : "gone"}; interpreter ${interpreter}: ${existsSync(execPath) ? "present" : "missing"}; node ${process.version}`;
}

export function readEgressDenyPlan(wt, execPath = process.execPath) {
  const facts = probeSpawnFacts({ wt, execPath });
  if (!existsSync(wt)) return { error: "the throwaway worktree was gone before the probe ran", spawn: true, facts };
  if (!existsSync(join(wt, ".github", "scripts", "egress-deny.mjs"))) return { absent: true };
  const r = spawnSync(execPath, [".github/scripts/egress-deny.mjs", "plan", "--json"], { cwd: wt, encoding: "utf8", timeout: 30000, env: { ...process.env, PWD: wt } });
  if (r.error) return { error: `${r.error.code ?? String(r.error)} — the probe's spawn never ran a process`, spawn: true, facts };
  const line = String(r.stdout ?? "").split("\n").find((l) => l.trim().startsWith("{"));
  try {
    const plan = JSON.parse(line ?? "");
    if (plan && typeof plan.mode === "string") return { plan, execPath };
    return { error: `unparseable plan output` };
  } catch {
    return { error: `unparseable plan output` };
  }
}

function egressWrappedArgv(deny, argv) {
  if (deny.plan.mode === "unshare" || deny.plan.mode === "docker") {
    return [deny.execPath ?? process.execPath, ".github/scripts/egress-deny.mjs", "exec", "--plan", JSON.stringify(deny.plan), "--", ...argv];
  }
  return argv;
}

function egressPlanArgv({ deny, gate }) {
  return egressWrappedArgv(deny, gate.testArgv);
}

function egressProbeRepair(deny) {
  if (deny.spawn) {
    return (
      `the whole-tree gate's egress deny plan probe never ran a process (${deny.error}) — the landing refuses to test the tree with the deny's real state unknown, so nothing lands (fail closed). ` +
      `The facts at the failure point: ${deny.facts}. This is the boundary's own environment, not the deny's mechanism — do not install or reconfigure unshare/docker for it — and no session can repair it from inside the tree: re-run the sync once the host's interpreter and workspace are stable.`
    );
  }
  return `the subprocess egress deny could not be established for the whole-tree gate (#568) — the plan probe itself failed (${deny.error}) — the landing refuses to test the tree with unknown network state, so nothing lands (fail closed). Fix the deny (unshare on Linux, docker with the repo's images on macOS) and re-run.`;
}

function egressProbeRefusal({ deny, logPath, wt }) {
  if (deny.error) {
    return gateStepRefusal({
      repair: egressProbeRepair(deny),
      logPath,
      detail: `egress deny plan probe failed: ${deny.error}${deny.facts ? ` — ${deny.facts}` : ""}`,
    });
  }
  if (deny.plan.mode === "none") return egressDenyRefusal(deny.plan);
  return mountedTreeRefusal({ wt, deny });
}

function suiteEnv({ verifyLog }) {
  const env = { ...process.env, CI: "true" };
  if (verifyLog) env.VERIFY_LOG = verifyLog;
  return env;
}

function coverageCaptureDir(root) {
  return join(root, ".sandcastle", "logs", "coverage-capture");
}

/**
 * The capture the whole-tree gate produces for one tree, keyed by the judged
 * tree oid so the coverage gate can never score a diff against a capture of a
 * different tree: <tree>.info is the lcov, <tree>.json the record naming the
 * run that produced it.
 */
export function coverageCapturePaths(root, tree) {
  return {
    dir: coverageCaptureDir(root),
    lcov: join(coverageCaptureDir(root), `${tree}.info`),
    record: join(coverageCaptureDir(root), `${tree}.json`),
  };
}

function coverageCaptureFailRefusal({ gate, phase, tail, why = null, kind = "suite" }) {
  return {
    kind,
    repair:
      `the whole-tree gate's coverage capture (${phase}) did not produce a usable basis for the #654 changed-line gate — ` +
      (kind === "capture" ? `the converter refused the record itself (exit 4): the capture is defective rather than merely failed, because a module that ran cannot be uncovered. ` : "") +
      `a did-not-run outcome is a failure at a gate, never a skip: no capture, no landing, so the whole-tree pass is not recorded and the next boundary re-runs both. ` +
      `The captured output is below. Raise AFK_TEST_TIMEOUT_SECS only if the run is legitimately slow, never to wave the gate.`,
    mergeErr: tail,
    detail: `${why ?? "coverage capture failed"}${gate ? ` (bound ${gate.timeoutSecs}s per step)` : ""}`.trim(),
  };
}

const COVERAGE_CAPTURE_KEEP = 4;

export function pruneCoverageCapturesBestEffort(dir, keepTree) {
  try {
    const infos = readdirSync(dir).filter((f) => f.endsWith(".info"));
    if (infos.length <= COVERAGE_CAPTURE_KEEP + 1) return;
    const keep = new Set([`${keepTree}.info`]);
    for (const { f } of infos
      .map((f) => ({ f, m: statSync(join(dir, f)).mtimeMs }))
      .sort((a, b) => b.m - a.m)
      .slice(0, COVERAGE_CAPTURE_KEEP)) {
      keep.add(f);
    }
    for (const f of infos) {
      if (keep.has(f)) continue;
      rmSync(join(dir, f), { force: true });
      rmSync(join(dir, `${f.slice(0, -".info".length)}.json`), { force: true });
    }
  } catch {
    return;
  }
}

/**
 * The capture half of the whole-tree gate (#654): re-runs the suite in the
 * same throwaway worktree under a workdir-relative NODE_V8_COVERAGE (the
 * value crosses the egress rung's env allowlist unchanged) — via suite-guard,
 * which drives the nine suite globs' node --test children — then converts the V8
 * dumps to lcov with test/lib/v8tolcov.mjs (whose twin remap already
 * attributes .sandcastle/ twins to their source twins), and records both
 * keyed by the judged tree for the coverage gate to score against. Runs only
 * after the suite itself has passed; any capture failure refuses (kind
 * "suite") without recording the pass, so a repair attempt cannot strand the
 * landing on a tree whose capture never comes.
 */
async function runCaptureStep({ cwd, argv, gate, logPath, env = undefined }) {
  return runGateCommand({ cwd, argv, timeoutSecs: gate.timeoutSecs, logPath, env });
}

async function recordCapture({ root, keys, produced, wt }) {
  const { dir, lcov, record } = coverageCapturePaths(root, keys.tree);
  mkdirSync(dir, { recursive: true });
  copyFileSync(produced, lcov);
  writeFileSync(
    record,
    JSON.stringify(
      {
        tree: keys.tree,
        tip: keys.tip,
        head: keys.head,
        testedAt: new Date().toISOString(),
        producedBy: "the whole-tree gate's V8 capture: node .github/scripts/suite-guard.mjs over the nine suite globs under NODE_V8_COVERAGE, converted by node test/lib/v8tolcov.mjs",
        capturedIn: wt,
      },
      null,
      2,
    ) + "\n",
  );
  pruneCoverageCapturesBestEffort(dir, keys.tree);
}

function captureStepRefusal({ gate, cap }) {
  const timedOut = cap.r.timedOut;
  const phase = `the suite run under NODE_V8_COVERAGE (${timedOut ? `timed out at ${gate.timeoutSecs}s` : "failed"})`;
  return coverageCaptureFailRefusal({ gate, phase, tail: cap.tail, why: `the V8-captured suite run ${timedOut ? "timed out" : "failed"}` });
}

async function runConvertStep({ wt, gate, logPath }) {
  const conv = await runCaptureStep({ cwd: wt, argv: gate.convertArgv, gate, logPath });
  if (conv.r.status === 0) return null;
  const refused = conv.r.status === 4;
  const why = `the lcov conversion ${refused ? "refused the record as defective" : "failed"}`;
  return coverageCaptureFailRefusal({ gate, phase: "the lcov conversion (node test/lib/v8tolcov.mjs)", tail: conv.tail, why, kind: refused ? "capture" : "suite" });
}

async function runCapturePhases({ wt, gate, logPath, deny, env }) {
  const argv = deny.absent ? gate.captureArgv : egressWrappedArgv(deny, gate.captureArgv);
  const cap = await runCaptureStep({ cwd: wt, argv, gate, logPath, env });
  if (cap.r.status !== 0) return { refusal: captureStepRefusal({ gate, cap }), cap };
  return { refusal: hasArgv(gate.convertArgv) ? await runConvertStep({ wt, gate, logPath }) : null, cap };
}

async function runCoverageCapture({ root, wt, gate, logPath, keys, deny }) {
  const suiteEnvCapture = suiteEnv({ verifyLog: null });
  suiteEnvCapture.NODE_V8_COVERAGE = "coverage/v8";
  const { refusal, cap } = await runCapturePhases({ wt, gate, logPath, deny, env: suiteEnvCapture });
  if (refusal) return refusal;
  const produced = join(wt, "coverage", "js-lcov.info");
  if (!existsSync(produced)) {
    return coverageCaptureFailRefusal({ gate, phase: "the lcov conversion (node test/lib/v8tolcov.mjs)", tail: cap.tail, why: "the capture step exited 0 but wrote no coverage/js-lcov.info" });
  }
  try {
    await recordCapture({ root, keys, produced, wt });
  } catch (e) {
    return coverageCaptureFailRefusal({ gate, phase: "recording the capture", tail: cap.tail, why: e?.message ?? String(e) });
  }
  return null;
}

export function defaultCoverageGate(env = process.env) {
  const n = Number.parseInt(env?.AFK_COVERAGE_TIMEOUT_SECS ?? "", 10);
  return { timeoutSecs: Number.isFinite(n) && n > 0 ? n : 30 };
}

function coverageMisconfigRefusal(gate) {
  if (Number.isFinite(gate?.timeoutSecs) && gate.timeoutSecs > 0) return null;
  return {
    kind: "coverage",
    repair: "the coverage gate is misconfigured (no time bound) — the scoring pass cannot be bounded, so nothing lands (fail closed).",
    mergeErr: null,
    detail: "coverage gate misconfigured",
  };
}

function coverageBasisRefusal({ why, tree, lcovPath }) {
  return {
    kind: "coverage",
    repair:
      `${why} — the changed-line gate is measured-only: with no basis for the judged tree it refuses, never passes. ` +
      `The reuse path produces the judged tree's capture itself (the #663 decoupling), so reaching this refusal means the gate declares no capture step or the produced basis was removed after the fact; re-run the landing and read the capture steps' output. ` +
      `Judged tree ${tree}; capture ${lcovPath}.`,
    mergeErr: null,
    detail: "coverage gate unmeasured",
  };
}

export function coverageVerdictRefusal({ verdict, tail }) {
  const count =
    verdict.kind === "coverage"
      ? verdict.lines?.length ?? 0
      : (verdict.unmeasuredFiles?.length ?? 0) + (verdict.shellFiles?.length ?? 0) + (verdict.foreignPaths?.length ?? 0) + (verdict.foreignContent?.length ?? 0);
  const kind = verdict.kind === "untraceable" ? "untraceable" : "coverage";
  return {
    kind,
    repair: verdict.repair,
    mergeErr: tail,
    detail: `diffcov verdict: refuse (${verdict.kind}) — ${verdict.detail} (${count} named location${count === 1 ? "" : "s"})`,
  };
}

function coverageRunnerRefusal({ step, gate }) {
  return {
    kind: "coverage",
    repair: `the coverage scoring pass did not produce a usable verdict (exit ${step.r.status}${step.r.timedOut ? `, killed at the ${gate.timeoutSecs}s bound` : ""}) — a did-not-run outcome is a failure at a gate, never a skip: nothing lands. The captured output is below; fix the boundary's inputs and re-run.`,
    mergeErr: step.tail,
    detail: "the diffcov scorer produced no verdict",
  };
}

export function tryReadJsonFile(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function coverageCliPath() {
  return join(import.meta.dirname, "diffcov.mjs");
}

/**
 * The changed-line coverage gate (#654): scores the landing's own
 * diff — every added candidate line must carry a DA count >= 1 in the capture
 * the whole-tree gate produced for exactly this tree — via afk-run/src/
 * diffcov.mjs, measured-only (a missing or stale capture refuses, never
 * passes) and fail-closed (a scorer that cannot run refuses too).
 */
/**
 * The judged tree's capture-record state (#663): fresh only when the record
 * names exactly this tree and its lcov sits beside it — the same test the
 * coverage gate applies before scoring, so the reuse path can check the basis
 * with one predicate and never hand the gate a capture it would refuse.
 */
function captureRecordState({ root, tree }) {
  const { lcov, record } = coverageCapturePaths(root, tree);
  const rec = tryReadJsonFile(record);
  if (!rec || rec.tree !== tree) {
    return { fresh: false, why: existsSync(record) ? "the capture record names a different tree (a stale capture)" : "no capture record exists for the judged tree" };
  }
  if (!existsSync(lcov)) return { fresh: false, why: "the capture record exists but its lcov is missing" };
  return { fresh: true, why: null };
}

function coverageBasisRefusalFor({ root, tree, gateKeys }) {
  const base = (gateKeys?.head || revOf(root, "HEAD") || "").trim();
  if (!base) {
    return coverageBasisRefusal({ why: "the base to diff the landing against does not resolve", tree, lcovPath: "n/a" });
  }
  const { lcov } = coverageCapturePaths(root, tree);
  const state = captureRecordState({ root, tree });
  if (!state.fresh) {
    return coverageBasisRefusal({ why: state.why, tree, lcovPath: lcov });
  }
  return { base, lcov };
}

export async function runCoverageGate({ root, tree, gateKeys = null, gate, out }) {
  const misconfig = coverageMisconfigRefusal(gate);
  if (misconfig) return misconfig;
  const basis = coverageBasisRefusalFor({ root, tree, gateKeys });
  if (basis.kind) return basis;
  const { base, lcov } = basis;
  mkdirSync(join(root, "tmp"), { recursive: true });
  const stamp = `afk-coverage-${process.pid}-${Date.now().toString(36)}`;
  const logPath = join(root, "tmp", `${stamp}.log`);
  const verdictPath = join(root, "tmp", `${stamp}.json`);
  try {
    const step = await runGateCommand({
      cwd: root,
      argv: ["node", coverageCliPath(), "--root", root, "--base", base, "--head", tree, "--lcov", lcov, "--json", verdictPath],
      timeoutSecs: gate.timeoutSecs,
      logPath,
    });
    const verdict = existsSync(verdictPath) ? tryReadJsonFile(verdictPath) : null;
    if (verdict?.verdict === "refuse") return coverageVerdictRefusal({ verdict, tail: step.tail });
    if (step.r.status === 0 && verdict?.verdict === "pass") {
      out.write(`==> The AFK run's sync judged the landing's changed-line coverage — ${verdict.detail}\n`);
      return null;
    }
    return coverageRunnerRefusal({ step, gate });
  } finally {
    rmSync(logPath, { force: true });
    rmSync(verdictPath, { force: true });
  }
}

function suiteFailRefusal({ r, gate, logPath, full, tail }) {
  const gap = r.timedOut ? null : hostToolGap(full);
  if (gap) return hostToolGapRefusal({ gap, logPath });
  const table = r.timedOut ? `\n${domainStatusTable(full)}` : "";
  return {
    kind: "suite",
    repair:
      r.timedOut
        ? `the whole-tree gate's verify run (CI=true npm run verify -- --all --strict) exceeded the hard ${gate.timeoutSecs}s bound (AFK_TEST_TIMEOUT_SECS) and was killed — no unverified tree ever lands; the captured partial output is below. Raise AFK_TEST_TIMEOUT_SECS only if the whole-tree run is legitimately slow, never to wave the gate.${table}`
        : "the whole-tree gate's verify run (CI=true npm run verify -- --all --strict) failed in the throwaway worktree — no unverified tree ever lands; the captured output is below. Residual: a repair session (merge main INTO the staging branch, or rebase the staging branch onto main — the gate green either way).",
    mergeErr: tail,
    detail: `whole-tree gate ${r.timedOut ? "timed out" : "failed"}: ${r.error ?? ""}`.trim(),
  };
}

async function runMergedSuite({ wt, gate, logPath, verifyLog = null, deny }) {
  const argv = deny.absent ? gate.testArgv : egressPlanArgv({ deny, gate });
  const step = await runGateCommand({ cwd: wt, argv, timeoutSecs: gate.timeoutSecs, logPath, env: suiteEnv({ verifyLog }) });
  if (step.r.status === 0) return null;
  return suiteFailRefusal({ r: step.r, gate, logPath, full: step.full, tail: step.tail });
}

function gateProgressLine({ branch, hostBranch, gate, ff, rebase = false }) {
  const judge = rebase
    ? `${branch} rebases onto ${hostBranch}'s tip (one gated attempt; a conflict falls back to the gated reconcile merge) — the publishable tree is the rebased tree`
    : ff
      ? `${branch} fast-forwards ${hostBranch} — the publishable tree is the staging tip's tree`
      : `${branch} is ahead of ${hostBranch} and the merge is not a fast-forward — the publishable tree is the merged tree`;
  return (
    `==> The AFK run's sync is ${rebase ? "testing the rebased tree before landing" : ff ? "testing the whole tree before landing" : "testing the merged tree before landing"} — ${judge}; ` +
    `dependency install + the whole-tree gate (CI=true npm run verify -- --all --strict) run in a throwaway worktree, up to ${gate.timeoutSecs}s each, output captured (silence here is expected).\n`
  );
}

function suiteReuseLine({ branch, pass, treeKeyed = false }) {
  return treeKeyed
    ? `==> The AFK run's sync reuses the recorded whole-tree pass for ${branch} (${(pass.tip || "").slice(0, 12)}, recorded ${pass.testedAt}) — the record keys on the tree oid: the rebased tree and the base it was tested against are unchanged, so the gate stands; ` +
      `a different tree or a base movement moves a key and forces a rerun.\n`
    : `==> The AFK run's sync reuses the recorded whole-tree pass for ${branch} (${(pass.tip || "").slice(0, 12)}, recorded ${pass.testedAt}) — the tested tree of the publishable head and both tips are unchanged, so the gate stands; ` +
      `a repair commit, a reconciliation, or base movement moves a key and forces a rerun.\n`;
}

function deepGateMisconfigRefusal(gate) {
  if (Array.isArray(gate.argv) && gate.argv.length > 0) return null;
  return {
    kind: "deep",
    repair: "the deep gate is misconfigured (no command) — the host full system test cannot run, so the crossing is refused (fail closed: an untested threshold crossing never publishes).",
    mergeErr: null,
    detail: "deep gate misconfigured",
  };
}

function deepProgressLine({ gate, tickets }) {
  return (
    `==> The AFK run's sync is running the host full system test before landing — the publish takes the run's distinct landed tickets to ${tickets}, at or past the ${gate.minTickets}-ticket threshold (AFK_DEEP_MIN_TICKETS) — ` +
    `RPI_E2E=1 bash test/e2e/smoke.sh runs in a throwaway worktree, up to ${gate.timeoutSecs}s, output captured (silence here is expected; a docker-less host fails the gate with its named did-not-run refusal).\n`
  );
}

function deepMarkerLine({ gate, tickets }) {
  return (
    `==> The AFK run's sync requires the host full system test before landing — the deepRequired marker stands (written when the run's distinct landed tickets reached ${tickets}; the threshold is ${gate.minTickets}) — ` +
    `only a pass against the publishable head clears it; a crash, a timeout, a failed repair, or a process restart leaves it set.\n`
  );
}

function deepReuseLine({ branch, pass, treeKeyed = false }) {
  return treeKeyed
    ? `==> The AFK run's sync reuses the recorded deep-gate pass for ${branch} (${(pass.tip || "").slice(0, 12)}, recorded ${pass.testedAt}) — the record keys on the tree oid: the rebased tree and the base it was tested against are unchanged, so the deep requirement stands satisfied; ` +
      `a different tree or a base movement moves a key and forces a rerun.\n`
    : `==> The AFK run's sync reuses the recorded deep-gate pass for ${branch} (${(pass.tip || "").slice(0, 12)}, recorded ${pass.testedAt}) — the tested tree of the publishable head and both tips are unchanged, so the deep requirement stands satisfied; ` +
      `a repair commit, a reconciliation, or base movement moves a key and forces a rerun.\n`;
}

function ensureDeepRequiredBestEffort({ root, gate, tickets, pending, branch, out }) {
  try {
    writeDeepRequired(root, {
      requiredAt: new Date().toISOString(),
      landed: tickets,
      minTickets: gate.minTickets,
      pending: [...pending].sort((a, b) => a - b),
      tip: (git(["rev-parse", branch], root).stdout || "").trim() || null,
    });
  } catch (e) {
    out.write(`WARNING: the deep gate could not persist the deepRequired marker (${e?.message ?? e}) — the threshold check re-derives the requirement at the next boundary, but a crash mid-test would not re-run the deep test.\n`);
  }
}

function deepSkipReasonOf(full) {
  const line = skipLineOf(full, (l) => l.startsWith("skip:"));
  return line ? line.trim() : null;
}

function deepSkipRefusal({ skipReason, tail }) {
  return {
    refusal: {
      kind: "deep",
      repair: `the deep gate exited 0 but its log carries a named skip (${skipReason}) — a did-not-run outcome is a failure when the gate requires it, never a skip (#543): the deepRequired marker stands, the crossing is refused with no publish and no success summary. The gate's command must be the smoke itself (RPI_E2E=1 bash test/e2e/smoke.sh), which refuses docker absence with its own named failure instead of skipping.`,
      mergeErr: tail,
      detail: `deep gate skipped: ${skipReason}`,
    },
  };
}

function deepFailRepair({ dockerless, r, gate }) {
  if (dockerless) {
    return "the deep gate did not run: docker is unavailable (CLI or daemon) on this host — the host full system test is never vacuous at a gate (a did-not-run outcome is a failure, #543). The repair is host-side, not a code fix: bring docker up (colima; test/e2e/host-wizard.sh walks the steps), then re-run bin/afk.sh. The deepRequired marker stands, nothing published.";
  }
  if (r.timedOut) {
    return `the deep gate (RPI_E2E=1 bash test/e2e/smoke.sh) exceeded the hard ${gate.timeoutSecs}s bound (AFK_DEEP_TIMEOUT_SECS) and was killed — the deepRequired marker stands, the crossing is refused with no publish and no success summary. Raise AFK_DEEP_TIMEOUT_SECS only if real provisioning is legitimately slower, never to wave the gate. Residual: a repair session (merge main INTO the staging branch) that fixes the bug or the test; the gate runs again over the repaired tree.`;
  }
  return "the deep gate (RPI_E2E=1 bash test/e2e/smoke.sh) failed in the throwaway worktree — the deepRequired marker stands, the crossing is refused with no publish and no success summary. Residual: a repair session (merge main INTO the staging branch) that fixes the bug or the test; the gate runs again over the repaired tree.";
}

function deepFailRefusal({ r, gate, tail }) {
  const dockerless = /docker unavailable \(CLI or daemon\)/.test(tail);
  return {
    refusal: {
      kind: "deep",
      repair: deepFailRepair({ dockerless, r, gate }),
      mergeErr: tail,
      detail: `deep gate ${r.timedOut ? "timed out" : dockerless ? "did not run (docker unavailable)" : "failed"}: ${r.error ?? ""}`.trim(),
    },
  };
}

async function runDeepSmoke({ wt, gate, logPath }) {
  const step = await runGateCommand({ cwd: wt, argv: gate.argv, timeoutSecs: gate.timeoutSecs, logPath, env: { ...process.env, CI: "true", RPI_E2E: "1" } });
  if (step.r.status === 0) {
    const skipReason = deepSkipReasonOf(step.full);
    if (!skipReason) return { refusal: null };
    return deepSkipRefusal({ skipReason, tail: step.tail });
  }
  const network = step.r.timedOut ? null : networkSignatureOf(step.full);
  return { ...deepFailRefusal({ r: step.r, gate, tail: step.tail }), network };
}

const NETWORK_SIGNATURES = ["URLError", "Read timed out", "Connection reset by peer", "Temporary failure in name resolution", "Max retries exceeded"];

export function networkSignatureOf(full) {
  const text = String(full ?? "");
  if (/docker unavailable \(CLI or daemon\)/.test(text)) return null;
  return NETWORK_SIGNATURES.find((sig) => text.includes(sig)) ?? null;
}

function deepNetworkRefusal({ first, second, refusal }) {
  return {
    kind: "network",
    repair: `the deep gate failed twice on a transient network signature (${first}, then ${second}) — no repair session is spent on it: the deepRequired marker stands, nothing is published, and the next boundary or run retries the gate. A real red would have kept the repair path.`,
    mergeErr: refusal.mergeErr,
    detail: `deep gate transient network failure twice (${first}; ${second})`,
  };
}

async function deepAttemptInWorktree({ root, tree, branch, commit, gate, out, trigger, announce }) {
  const { wt, logPath } = gateTempPaths(root, "afk-deep");
  try {
    const added = addGateWorktree({ root, tree, branch, commit, wt, what: " for the deep gate" });
    if (added.refusal) return { refusal: added.refusal };
    if (announce) deepAnnounce({ gate, out, trigger });
    return await runDeepSmoke({ wt, gate, logPath });
  } finally {
    removeGateWorktree({ root, wt, logPath });
  }
}

async function deepRetryOnNetwork({ first, attempt }) {
  const sig = first.network;
  if (!sig) return first;
  attempt.out.write(`==> The AFK run's deep gate hit a transient network failure (${sig}) — retrying the same gate once in a fresh throwaway worktree; counted apart from the repair budget (deep-gate network retry 1 of 1).\n`);
  const second = await deepAttemptInWorktree({ ...attempt, announce: false });
  if (!second.refusal || !second.network) return second;
  return { refusal: deepNetworkRefusal({ first: sig, second: second.network, refusal: second.refusal }) };
}

function deepTrigger({ root, branch, gate, landedTickets, out }) {
  const landed = landedTickets instanceof Set ? new Set(landedTickets) : landedTicketNumbers(root);
  const pending = pendingTicketNumbers(root, branch);
  for (const n of pending) landed.add(n);
  const marker = readDeepRequired(root);
  if (landed.size < gate.minTickets && !marker) return null;
  ensureDeepRequiredBestEffort({ root, gate, tickets: landed.size, pending, branch, out });
  return { tickets: landed.size, marker };
}

function deepFreshPass({ root, keys, branch, out, treeKeyed = false }) {
  const pass = readDeepPass(root);
  if (!(treeKeyed ? treePassStillFresh(pass, keys) : passStillFresh(pass, keys))) return false;
  out.write(deepReuseLine({ branch, pass, treeKeyed }));
  clearDeepRequired(root);
  return true;
}

function addGateWorktree({ root, tree, branch, commit, wt, what }) {
  const resolved = materializeGateCommit({ root, tree, branch, commit });
  if (resolved.refusal) return { refusal: resolved.refusal };
  const add = git(["worktree", "add", "--detach", wt, resolved.sha], root);
  if (add.status !== 0) {
    return {
      refusal: {
        kind: "plumbing",
        repair: `checking out the publishable tree into a throwaway worktree${what} failed — git's real output below; no merge was attempted.`,
        mergeErr: add.stderr,
        detail: add.stderr.trim(),
      },
    };
  }
  return {};
}

function recordDeepPass({ root, keys, out }) {
  try {
    writeDeepPass(root, { ...keys, testedAt: new Date().toISOString() });
  } catch (e) {
    out.write(`WARNING: the deep gate passed but recording the pass failed (${e?.message ?? e}) — the next boundary re-runs it.\n`);
  }
}

function gateKeysFor({ root, tree, branch, gateKeys }) {
  if (gateKeys) return gateKeys;
  return { tip: revOf(root, branch), head: revOf(root, "HEAD"), tree };
}

function gateTempPaths(root, prefix) {
  const wtBase = `${prefix}-${process.pid}-${Date.now().toString(36)}`;
  const wt = join(root, "tmp", wtBase);
  return { wtBase, wt, logPath: join(root, "tmp", `${wtBase}.log`), verifyLog: join(root, ".sandcastle", "logs", `gate-${wtBase}`, "verify-local.log") };
}

function removeGateWorktree({ root, wt, logPath }) {
  git(["worktree", "remove", "--force", wt], root);
  rmSync(wt, { recursive: true, force: true });
  rmSync(logPath, { force: true });
}

function deepAnnounce({ gate, out, trigger }) {
  const markerTickets = Number.isFinite(Number(trigger.marker?.landed)) ? Number(trigger.marker.landed) : trigger.tickets;
  out.write(trigger.marker ? deepMarkerLine({ gate, tickets: markerTickets }) : deepProgressLine({ gate, tickets: trigger.tickets }));
}

async function gateDeepTest({ root, tree, branch, gate, out, commit = null, landedTickets = null, gateKeys = null, treeKeyed = false }) {
  const misconfig = deepGateMisconfigRefusal(gate);
  if (misconfig) return misconfig;
  const trigger = deepTrigger({ root, branch, gate, landedTickets, out });
  if (!trigger) return null;
  const keys = gateKeysFor({ root, tree, branch, gateKeys });
  if (deepFreshPass({ root, keys, branch, out, treeKeyed })) return null;
  mkdirSync(join(root, "tmp"), { recursive: true });
  const attempt = { root, tree, branch, commit, gate, out, trigger };
  const first = await deepAttemptInWorktree({ ...attempt, announce: true });
  const result = first.refusal ? await deepRetryOnNetwork({ first, attempt }) : first;
  if (result.refusal) return result.refusal;
  recordDeepPass({ root, keys, out });
  clearDeepRequired(root);
  return null;
}

export const LANDING_GATES = [
  {
    id: "imageownership",
    option: "imageOwnershipGate",
    phase: "pre-ff",
    judges: "the staging branch's own diff — merge-base(host branch, afk/staging)...afk/staging — against the human-only image path set: the image definitions and their templates, the build machinery and smoke batteries, and the two image pins — no unattended session's diff may touch them, because a landed edit triggers a host docker build (root, build-time egress) at the next launch (#651)",
    executor: "node .github/scripts/humanonlygate.mjs check, over the set declared in .github/scripts/human-only-paths.json — the boundary appends --base <merge-base> and --head afk/staging; the commit-time half runs check --staged from .githooks/pre-commit",
    boundSecs: 30,
    refusalKind: "capability",
    defaults: () => defaultImageOwnershipGate(),
    run: runImageOwnershipGate,
  },
  {
    id: "shape",
    option: "shapeGate",
    phase: "pre-ff",
    judges: "the staging branch's own diff — merge-base(host branch, afk/staging)...afk/staging — against the repowise health ratchet: code-shape findings at high severity or above, worsened rather than absolute",
    executor: "bash .github/scripts/verify-local.sh --only health --strict, with VERIFY_BASE=<merge-base> and VERIFY_HEAD=afk/staging",
    boundSecs: 120,
    refusalKind: "shape",
    defaults: () => defaultShapeGate(),
    run: runShapeGate,
  },
  {
    id: "suite",
    option: "suiteGate",
    phase: "publish",
    judges: "the whole tree of the publishable head — the staging branch's tip when the boundary can fast-forward, the staging branch rebased onto the host branch's tip (the throwaway rebase worktree; the rebase path) when main has moved and the rebase is clean, the staging branch merged into the host branch (the throwaway probe commit + temp worktree) when the reconcile lands it — against the landing battery, strictly (the non-ff path; mandatory before every landing since #541)",
    executor: "bin/lib/safeinstall.sh host ci --no-audit --no-fund --loglevel=error, then CI=true npm run verify -- --all --strict, cwd = the throwaway worktree",
    boundSecs: 600,
    refusalKind: "suite",
    defaults: (env) => defaultSuiteGate(env),
    run: gateWholeTree,
  },
  {
    id: "coverage",
    option: "coverageGate",
    phase: "publish",
    judges: "the landing's own changed lines — git diff -U0 --no-renames of the same publishable tree the whole-tree gate just tested against the base the publish diffs (the host branch's tip; the frozen main tip on the rebase path) — against #640's rule: every added candidate line must carry a DA count >= 1 in the capture, where a candidate line is an added line that is neither blank nor brace-only, and the judged set is `\".mjs\" only` — tracked .mjs outside test/, node_modules/, fixtures/, dist/ and coverage/ segments and outside vito/front-end/, with a .sandcastle/ twin remapped to its source twin (the same set test/lib/v8tolcov.mjs emits); the capture is first key-verified against the judged tree itself (#663) — every SF path must resolve inside the judged tree and every judged file's measured span must fit the tree's own file, so a record grown over a different tree or worktree refuses unmeasured, never scored; hand-written shell outside bin/ has no measured basis at the boundary and refuses unmeasured",
    executor: "node afk-run/src/diffcov.mjs --root <repo> --base <base> --head <tree> --lcov <capture> --json <verdict>, scored against .sandcastle/logs/coverage-capture/<tree>.info — the js-lcov.info the whole-tree gate's capture (node .github/scripts/suite-guard.mjs over the nine suite globs under NODE_V8_COVERAGE in the same throwaway worktree, converted by node test/lib/v8tolcov.mjs) wrote for exactly this tree; a missing or stale capture refuses, never passes (measured-only)",
    boundSecs: 30,
    refusalKind: "coverage",
    defaults: (env) => defaultCoverageGate(env),
    run: runCoverageGate,
  },
  {
    id: "deep",
    option: "deepGate",
    phase: "publish",
    judges: "the host full system test (rung 4 of the verification ladder) over the publishable tree — real provisioning with RPI_E2E=1 bash test/e2e/smoke.sh — when the publish takes the run's distinct landed tickets to the AFK_DEEP_MIN_TICKETS threshold (default 5) or the .sandcastle/deepRequired marker stands (written at the threshold, cleared only by a pass against the publishable head, so a crash, a timeout, a failed repair, or a restart keeps it)",
    executor: "RPI_E2E=1 bash test/e2e/smoke.sh, cwd = a throwaway worktree at the publishable tree (the whole-tree gate's mechanics), no dependency install — the smoke is bash + docker and provisions its own fixture",
    boundSecs: 1800,
    refusalKind: "deep",
    defaults: (env) => defaultDeepGate(env),
    run: gateDeepTest,
  },
];

function gatesForPhase(phase) {
  return LANDING_GATES.filter((gate) => gate.phase === phase);
}

function resolveGateConfigs(options) {
  return new Map(LANDING_GATES.map((gate) => [gate.id, options[gate.option] ?? gate.defaults()]));
}

async function runPhaseGates({ phase, gateConfigs, args, out }) {
  for (const gate of gatesForPhase(phase)) {
    const refusal = await gate.run({ ...args, gate: gateConfigs.get(gate.id), out });
    if (refusal) return { gate, refusal };
  }
  return null;
}

function suiteGateMisconfigRefusal(gate) {
  if (Array.isArray(gate.testArgv) && gate.testArgv.length > 0) return null;
  return {
    kind: "suite",
    repair: "the whole-tree gate is misconfigured (no test command) — the tree cannot be tested host-side, so nothing lands (fail closed: no untested tree ever lands).",
    mergeErr: null,
    detail: "suite gate misconfigured",
  };
}

function passStillFresh(pass, keys) {
  return Boolean(pass) && pass.tip === keys.tip && pass.head === keys.head && pass.tree === keys.tree;
}

function treePassStillFresh(pass, keys) {
  return Boolean(pass) && pass.tree === keys.tree && pass.head === keys.head;
}

function materializeGateCommit({ root, tree, branch, commit }) {
  if (commit) return { sha: commit, refusal: null };
  const probe = git(
    ["commit-tree", tree, "-p", "HEAD", "-p", branch, "-m", `suite-gate probe: merged tree of ${branch} (never referenced by any branch)`],
    root,
  );
  if (probe.status === 0 && (probe.stdout || "").trim()) return { sha: probe.stdout.trim(), refusal: null };
  return {
    sha: null,
    refusal: {
      kind: "plumbing",
      repair: "materializing the merged tree for the whole-tree gate (git commit-tree) failed — git's real output below; no merge was attempted.",
      mergeErr: probe.stderr,
      detail: probe.stderr.trim(),
    },
  };
}

function recordPassBestEffort({ root, keys, out }) {
  try {
    writeSuitePass(root, { ...keys, testedAt: new Date().toISOString() });
  } catch (e) {
    out.write(`WARNING: the whole-tree gate passed but recording the pass failed (${e?.message ?? e}) — the next boundary re-runs the gate.\n`);
  }
}

function suiteFreshPass({ root, keys, branch, out, treeKeyed = false }) {
  const pass = readSuitePass(root);
  if (!(treeKeyed ? treePassStillFresh(pass, keys) : passStillFresh(pass, keys))) return false;
  out.write(suiteReuseLine({ branch, pass, treeKeyed }));
  return true;
}

function clearVerifyLogBestEffort({ verifyLog, wtBase, subject, out }) {
  try {
    rmSync(dirname(verifyLog), { recursive: true, force: true });
  } catch (e) {
    out.write(`WARNING: ${subject} passed but clearing its per-domain TAP directory failed (${e?.message ?? e}) — .sandcastle/logs/gate-${wtBase}/ keeps the green run's logs.\n`);
  }
}

function hasArgv(argv) {
  return Array.isArray(argv) && argv.length > 0;
}

async function prepareGateWorktree({ root, wt, gate, logPath, verifyLog = null }) {
  const keep = (refusal) => ({ refusal: keepGateLog({ root, wt, logPath, refusal, verifyLog }) });
  const installed = await installMergedDeps({ wt, gate, logPath });
  if (installed) return keep(installed);
  const deny = readEgressDenyPlan(wt);
  const probe = deny.absent ? null : egressProbeRefusal({ deny, logPath, wt });
  return probe ? keep(probe) : { deny };
}

async function runWholeTreeSteps({ root, tree, branch, hostBranch, gate, wt, logPath, verifyLog, wtBase, keys, out, commit, rebase = false, what, subject }) {
  const added = addGateWorktree({ root, tree, branch, commit, wt, what });
  if (added.refusal) return { refusal: added.refusal };
  mkdirSync(dirname(verifyLog), { recursive: true });
  out.write(gateProgressLine({ branch, hostBranch, gate, ff: commit != null, rebase }));
  const prep = await prepareGateWorktree({ root, wt, gate, logPath, verifyLog });
  if (prep.refusal) return prep;
  const suite = await runMergedSuite({ wt, gate, logPath, verifyLog, deny: prep.deny });
  if (suite) return { refusal: keepGateLog({ root, wt, logPath, refusal: suite, verifyLog }) };
  if (hasArgv(gate.captureArgv)) {
    const capture = await runCoverageCapture({ root, wt, gate, logPath, keys, deny: prep.deny });
    if (capture) return { refusal: keepGateLog({ root, wt, logPath, refusal: capture, verifyLog }) };
  }
  recordPassBestEffort({ root, keys, out });
  clearVerifyLogBestEffort({ verifyLog, wtBase, subject, out });
  return { refusal: null };
}

/**
 * The reuse-path capture top-up (#663): a fresh recorded pass may
 * skip the suite's verify run, never the capture — when the judged tree's own
 * capture record is missing, stale, or foreign, the reuse runs the capture
 * steps (dependency install, then the suite re-run under NODE_V8_COVERAGE,
 * then the lcov conversion) in a throwaway worktree of its own, so the
 * coverage gate always scores this tree's own basis. A capture that fails
 * refuses (kind "suite") — never a pass, never a silent skip. A gate that
 * declares no capture step has nothing to top up: the capture-less reuse
 * stands and the coverage gate refuses it measured-only.
 */
async function reuseCaptureTopUp({ root, tree, branch, hostBranch, gate, keys, out, commit = null }) {
  if (!hasArgv(gate.captureArgv)) return null;
  const state = captureRecordState({ root, tree });
  if (state.fresh) return null;
  out.write(
    `==> The AFK run's sync reuses the recorded whole-tree pass for ${branch} but must produce the judged tree's coverage capture first — ` +
      `${state.why}, so the capture steps (dependency install, the suite re-run under NODE_V8_COVERAGE, the lcov conversion) run in a throwaway worktree, ` +
      `up to ${gate.timeoutSecs}s per step; the verify run is not re-run — the recorded pass stands (the #663 reuse-path decoupling).\n`,
  );
  mkdirSync(join(root, "tmp"), { recursive: true });
  const { wt, logPath } = gateTempPaths(root, "afk-recapture");
  try {
    const added = addGateWorktree({ root, tree, branch, commit, wt, what: " for the reuse path's capture" });
    if (added.refusal) return added.refusal;
    const prep = await prepareGateWorktree({ root, wt, gate, logPath });
    if (prep.refusal) return prep.refusal;
    const capture = await runCoverageCapture({ root, wt, gate, logPath, keys, deny: prep.deny });
    if (capture) return keepGateLog({ root, wt, logPath, refusal: capture });
    return null;
  } finally {
    removeGateWorktree({ root, wt, logPath });
  }
}

async function gateWholeTree({ root, tree, branch, hostBranch, gate, out, commit = null, gateKeys = null, treeKeyed = false, rebase = false }) {
  const misconfig = suiteGateMisconfigRefusal(gate);
  if (misconfig) return misconfig;
  const bash = suiteBashRefusal(gate);
  if (bash) return bash;
  const keys = gateKeysFor({ root, tree, branch, gateKeys });
  if (suiteFreshPass({ root, keys, branch, out, treeKeyed })) {
    const refusal = await reuseCaptureTopUp({ root, tree, branch, hostBranch, gate, keys, out, commit });
    if (refusal) return refusal;
    return null;
  }
  mkdirSync(join(root, "tmp"), { recursive: true });
  const { wt, logPath, verifyLog, wtBase } = gateTempPaths(root, "afk-reconcile");
  try {
    const step = await runWholeTreeSteps({ root, tree, branch, hostBranch, gate, wt, logPath, verifyLog, wtBase, keys, out, commit, rebase, what: "", subject: "the whole-tree gate" });
    if (step.refusal) return step.refusal;
    return null;
  } finally {
    removeGateWorktree({ root, wt, logPath });
  }
}

export function candidateHostGatePrecheck({ root, tip, head, tree, gate }) {
  const misconfig = suiteGateMisconfigRefusal(gate);
  if (misconfig) return { refusal: misconfig };
  const bash = suiteBashRefusal(gate);
  if (bash) return { refusal: bash };
  if (passStillFresh(readSuitePass(root), { tip, head, tree })) return { reused: true };
  return { willRun: true };
}

export async function runCandidateHostGate({ root, tree, tip, head, gate, out, commit = null }) {
  const pre = candidateHostGatePrecheck({ root, tip, head, tree, gate });
  if (pre.refusal) return { refusal: pre.refusal };
  if (pre.reused) {
    out.write(suiteReuseLine({ branch: "afk/staging", pass: readSuitePass(root) }));
    const refusal = await reuseCaptureTopUp({ root, tree, branch: "afk/staging", hostBranch: "main", gate, keys: { tip, head, tree }, out, commit });
    if (refusal) return { refusal };
    return { reused: true };
  }
  mkdirSync(join(root, "tmp"), { recursive: true });
  const { wt, logPath, verifyLog, wtBase } = gateTempPaths(root, "afk-candidate");
  try {
    const step = await runWholeTreeSteps({ root, tree, branch: "afk/staging", hostBranch: "main", gate, wt, logPath, verifyLog, wtBase, keys: { tip, head, tree }, out, commit, what: " for the landing candidate's host run", subject: "the landing candidate's host run" });
    if (step.refusal) return { refusal: step.refusal };
    return { transcript: readGateLog(logPath) };
  } finally {
    removeGateWorktree({ root, wt, logPath });
  }
}

function rebaseFallbackNote(out, why) {
  out.write(`AFK sync: ${why} — one rebase attempt per boundary, so the boundary falls back to the gated reconcile merge.\n`);
}

function rebaseInputRefusal() {
  return {
    kind: "plumbing",
    repair: `reading the rebase inputs failed (main's tip, the staging tip, or the merge base is unreadable) — git's real output above the guide; no rebase was attempted.`,
    mergeErr: null,
    detail: "rebase inputs unreadable",
  };
}

async function rebaseGateVerdict({ root, branch, hostBranch, mainTip, rebasedTip, rebasedTree, gateConfigs, out, landedTickets }) {
  try {
    const phases = await runPhaseGates({
      phase: "publish",
      gateConfigs,
      args: {
        root,
        tree: rebasedTree,
        branch,
        hostBranch,
        commit: rebasedTip,
        landedTickets,
        gateKeys: { tip: rebasedTip, head: mainTip, tree: rebasedTree },
        treeKeyed: true,
        rebase: true,
      },
      out,
    });
    if (!phases) return { rebasedTip, rebasedTree };
    return { refusal: { ...phases.refusal, kind: phases.refusal.kind ?? phases.gate.refusalKind } };
  } catch (e) {
    return {
      refusal: {
        kind: "unknown",
        repair: `a publish gate over the rebased tree failed unexpectedly (${e?.message ?? e}) — the host branch was left untouched; the refusal stands.`,
        mergeErr: null,
        detail: String(e?.message ?? e),
      },
    };
  }
}

async function rebaseTreeOntoMain({ root, branch, hostBranch, mainTip, stagingTip, base, gateConfigs, out, landedTickets }) {
  const wtBase = `afk-rebase-${process.pid}-${Date.now().toString(36)}`;
  const wt = join(root, "tmp", wtBase);
  let wtActive = false;
  const cleanup = () => {
    if (!wtActive) return;
    git(["rebase", "--abort"], wt);
    git(["worktree", "remove", "--force", wt], root);
    rmSync(wt, { recursive: true, force: true });
    wtActive = false;
  };
  try {
    const added = git(["worktree", "add", "--detach", wt, stagingTip], root);
    wtActive = added.status === 0 && existsSync(wt);
    if (!wtActive) return { fallback: `the rebase worktree for ${branch} could not be created under tmp/` };
    const rebased = git(["rebase", "--onto", mainTip, base], wt);
    if (rebased.status !== 0) {
      cleanup();
      return { fallback: `the rebase of ${branch} onto ${hostBranch}'s tip did not apply cleanly` };
    }
    const rebasedTip = revOf(wt, "HEAD");
    const rebasedTree = revOf(wt, "HEAD^{tree}");
    if (!rebasedTip || !rebasedTree) {
      cleanup();
      return { fallback: `the rebased tip of ${branch} could not be read back` };
    }
    return await rebaseGateVerdict({ root, branch, hostBranch, mainTip, rebasedTip, rebasedTree, gateConfigs, out, landedTickets });
  } finally {
    cleanup();
  }
}

function rebaseInputs({ root, branch, hostBranch }) {
  return {
    mainTip: headOrNull(root),
    stagingTip: revOf(root, branch),
    base: (git(["merge-base", hostBranch, branch], root).stdout || "").trim(),
  };
}

async function fastForwardRebasedLanding({ root, branch, hostBranch, work, out, commits, preMergeHead, deleteOnSuccess, onLanded, stagingTip, declaredRed }) {
  const rebasedVeto = await containerVeto({ declaredRed, root, commit: work.rebasedTip, out });
  if (rebasedVeto) return { refusal: rebasedVeto };
  const moved = git(["branch", "-f", branch, work.rebasedTip], root);
  if (moved.status !== 0) {
    rebaseFallbackNote(out, `moving ${branch} to the rebased tip failed`);
    return { fallback: true };
  }
  const ff = git(["merge", "--ff-only", branch], root);
  if (ff.status !== 0) {
    rebaseFallbackNote(out, `${branch} moved to the rebased tip but ${hostBranch} could not fast-forward to it`);
    return { fallback: true };
  }
  return { landed: await land({ root, branch, hostBranch, deleteOnSuccess, onLanded, out, commits, preMergeHead, via: "rebase", rebaseFrom: stagingTip }) };
}

async function rebaseLanding({ root, branch, hostBranch, commits, preMergeHead, gateConfigs, out, landedTickets, deleteOnSuccess, onLanded, declaredRed = null }) {
  const capability = checkCapability({ root, gate: gateConfigs.get("suite") });
  if (capability) return { refusal: capability };
  const inputs = rebaseInputs({ root, branch, hostBranch });
  if (!inputs.mainTip || !inputs.stagingTip || !inputs.base) return { refusal: rebaseInputRefusal() };
  mkdirSync(join(root, "tmp"), { recursive: true });
  const work = await rebaseTreeOntoMain({ root, branch, hostBranch, ...inputs, gateConfigs, out, landedTickets });
  if (work.fallback) {
    rebaseFallbackNote(out, work.fallback);
    return { fallback: true };
  }
  if (work.refusal) return { refusal: work.refusal };
  return fastForwardRebasedLanding({ root, branch, hostBranch, work, out, commits, preMergeHead, deleteOnSuccess, onLanded, stagingTip: inputs.stagingTip, declaredRed });
}

function performMerge({ root, branch, hostBranch, commits }) {
  const subject = reconcileSubject(root, branch, hostBranch, commits);
  const real = git(["merge", "--no-ff", "-m", subject, branch], root);
  if (real.status === 0) return null;
  const mid = git(["rev-parse", "-q", "--verify", "MERGE_HEAD"], root);
  if (mid.status === 0) {
    git(["merge", "--abort"], root);
    const stillMid = git(["rev-parse", "-q", "--verify", "MERGE_HEAD"], root);
    return {
      kind: "hook",
      repair:
        "the reconcile merge was refused after it started (a pre-merge-commit gate failed — most likely the gitleaks scan) and was aborted; git's real output is below. " +
        "Never bypass the gate (--no-verify): the secret-scan CI workflow remains the floor.",
      mergeErr: real.stderr + (stillMid.status === 0 ? "\nWARNING: MERGE_HEAD survived the abort — finish or undo the merge by hand." : ""),
      detail: real.stderr.trim(),
    };
  }
  return {
    kind: "merge",
    repair:
      "the reconcile merge refused before it started (an untracked file would be overwritten, or a git lock is held) — nothing was merged and the tree is unchanged; " +
      "git's real output below is the diagnosis. Clear the named collision or lock, then re-run the launcher.",
    mergeErr: real.stderr,
    detail: real.stderr.trim(),
  };
}

async function mergedTreeVeto({ root, tree, declaredRed, out }) {
  const candidate = declaredRed == null ? null : git(["commit-tree", tree, "-p", "HEAD", "-m", "afk: declared-red candidate"], root);
  const candidateSha = (candidate?.stdout ?? "").trim();
  const candidateRef = "refs/afk/declared-red-candidate";
  if (candidateSha) git(["update-ref", candidateRef, candidateSha], root);
  try {
    return await containerVeto({ declaredRed, root, commit: candidateSha, out });
  } finally {
    if (candidateSha) git(["update-ref", "-d", candidateRef], root);
  }
}

async function reconcileNonFf({ root, branch, hostBranch, commits, gateConfigs, out, landedTickets = null, declaredRed = null }) {
  const capability = checkCapability({ root, gate: gateConfigs.get("suite") });
  if (capability) return capability;
  const probed = probeMergedTree({ root, branch, hostBranch });
  if (probed.refusal) return probed.refusal;
  const phases = await runPhaseGates({ phase: "publish", gateConfigs, args: { root, tree: probed.tree, branch, hostBranch, landedTickets }, out });
  if (phases) return phases.refusal;
  const mergedVeto = await mergedTreeVeto({ root, tree: probed.tree, declaredRed, out });
  if (mergedVeto) return mergedVeto;
  const merged = performMerge({ root, branch, hostBranch, commits });
  if (merged) return merged;
  return { outcome: "synced", via: "reconcile" };
}

function nothingToSyncResult() {
  return { outcome: "nothing-to-sync", kind: null, deleted: false, commits: 0, detail: null };
}

function refusedResult(kind, commits, detail) {
  return { outcome: "refused", kind, deleted: false, commits, detail };
}

function syncedResult({ deleted, commits, head, preMergeHead, via, rebaseFrom = null }) {
  return { outcome: "synced", kind: null, deleted, commits, detail: null, head, preMergeHead, via, rebaseFrom };
}

function deleteStagingBranch({ root, branch, out }) {
  const del = git(["branch", "-d", branch], root);
  if (del.status === 0) return true;
  out.write(`WARNING: the merge landed but deleting ${branch} failed — \n${del.stderr.trim()}\n`);
  return false;
}

function landedSummaryLine({ via, branch, hostBranch, commits, rebaseFrom = null, head = null }) {
  if (via === "rebase") {
    return `AFK sync: ${branch} rebased onto ${hostBranch}'s tip and landed by fast-forward (pre-rebase tip ${(rebaseFrom || "").slice(0, 12)} → landed ${(head || "").slice(0, 12)}; ${commits} commit${commits === 1 ? "" : "s"})`;
  }
  return via === "ff"
    ? `AFK sync: ${branch} fast-forwarded into ${hostBranch} (${commits} commit${commits === 1 ? "" : "s"})`
    : `AFK sync: ${branch} landed on ${hostBranch} via a gated non-ff reconcile merge (whole-tree gate green; ${commits} commit${commits === 1 ? "" : "s"})`;
}

function landedStatusLine({ deleted, landed }) {
  return deleted
    ? `${landed}; staging branch deleted.\n`
    : `${landed}; staging branch KEPT (catch path — inspect before deleting).\n`;
}

async function callOnLanded({ onLanded, preMergeHead, head, branch, hostBranch, deleted, commits, via, rebaseFrom = null, out }) {
  if (typeof onLanded !== "function") return;
  try {
    await onLanded({ preMergeHead, head, branch, hostBranch, deleted, commits, via, rebaseFrom, out });
  } catch (e) {
    out.write(`WARNING: the post-merge closure step threw (${e?.message ?? e}) — the merge has landed; a closure failure never fails the sync (the run-end report and the push straggler check surface what stayed open).\n`);
  }
}

async function land({ root, branch, hostBranch, deleteOnSuccess, onLanded, out, commits, preMergeHead, via, rebaseFrom = null }) {
  const deleted = deleteOnSuccess ? deleteStagingBranch({ root, branch, out }) : false;
  const head = headOrNull(root);
  const landed = landedSummaryLine({ via, branch, hostBranch, commits, rebaseFrom, head });
  out.write(landedStatusLine({ deleted, landed }));
  await callOnLanded({ onLanded, preMergeHead, head, branch, hostBranch, deleted, commits, via, rebaseFrom, out });
  return syncedResult({ deleted, commits, head, preMergeHead, via, rebaseFrom });
}

function revCount(root, range) {
  return parseInt((git(["rev-list", "--count", range], root).stdout || "0").trim(), 10) || 0;
}

function headOrNull(root) {
  return revOf(root, "HEAD") || null;
}

function baseRangeHasCommits({ root, base, branch }) {
  const count = git(["rev-list", "--count", `${base || "HEAD"}..${branch}`], root);
  return count.status === 0 && parseInt((count.stdout || "0").trim(), 10) !== 0;
}

function boundaryState({ root, branch, base, deleteOnSuccess }) {
  const haveBranch = git(["rev-parse", "--verify", "--quiet", branch], root);
  if (haveBranch.status !== 0) return null;
  if (!deleteOnSuccess && !baseRangeHasCommits({ root, base, branch })) return null;
  return {
    commits: revCount(root, `HEAD..${branch}`),
    preMergeHead: headOrNull(root),
  };
}

async function attemptGatedRebase(args) {
  try {
    return await rebaseLanding(args);
  } catch (e) {
    args.out.write(`AFK sync: the gated rebase failed unexpectedly (${e?.message ?? e}) — one rebase attempt per boundary, so the boundary falls back to the gated reconcile merge.\n`);
    return { fallback: true };
  }
}

async function reconcileFallbackLanding({ root, branch, hostBranch, commits, preMergeHead, gateConfigs, out, deleteOnSuccess, onLanded, landedTickets = null, declaredRed = null }) {
  let rec;
  try {
    rec = await reconcileNonFf({ root, branch, hostBranch, commits, gateConfigs, out, landedTickets, declaredRed });
  } catch (e) {
    rec = {
      kind: "unknown",
      repair: `the gated reconcile merge failed unexpectedly (${e?.message ?? e}) — the host branch was left untouched; the refusal stands.`,
      mergeErr: null,
      detail: String(e?.message ?? e),
    };
  }
  if (rec.outcome !== "synced") return reportRefused({ branch, hostBranch, refusal: rec, commits, out });
  return land({ root, branch, hostBranch, deleteOnSuccess, onLanded, out, commits, preMergeHead, via: "reconcile" });
}

async function containerVeto({ declaredRed, root, commit, out }) {
  if (declaredRed == null) return null;
  if (typeof declaredRed.check !== "function") {
    out.write("AFK sync: REFUSED — this launch declared its container red but the container check is missing from the boundary call (fail closed).\n");
    return {
      kind: "container",
      repair:
        "the launch declared its container red (a probe-red repair that did not go green), so this landing must be compared against that declaration — but the boundary was given no check to run. Fail closed: nothing publishes. This is a launcher wiring defect, not a tree problem; the refusal names it so the next run does not land unchecked.",
      mergeErr: null,
      detail: "the declared-red container check was not callable",
    };
  }
  let res = null;
  try {
    res = await declaredRed.check({ root, commit });
  } catch (e) {
    res = { grown: [`the container check crashed (${e?.message ?? e})`] };
  }
  const grown = Array.isArray(res?.grown) ? res.grown : ["the container check gave no verdict (fail closed)"];
  if (grown.length === 0) {
    out.write(`AFK sync: the declared-red container check passed — ${String(commit).slice(0, 12)} adds no failure the launch did not already have.\n`);
    return null;
  }
  out.write(`AFK sync: REFUSED — the container got worse than the launch's declared red: ${grown.join("; ")}.\n`);
  return {
    kind: "container",
    repair:
      "the launch's container probe was red and a repair did not turn it green, so this night continues on the recorded failures and refuses any landing that adds a new one. This candidate adds " +
      `${grown.join("; ")}. Fix the new failure (or land a fix that keeps the set no larger than the launch's) and let the boundary judge again — main never moves for a tree the container reads worse than its launch.`,
    mergeErr: null,
    detail: `the container got worse: ${grown.join("; ")}`,
  };
}

async function reconcileFailedFf({ root, syncPath, branch, hostBranch, commits, preMergeHead, gateConfigs, out, merge, deleteOnSuccess, onLanded, landedTickets = null, declaredRed = null }) {
  const re = preflight(syncPath, root);
  if (!re.ok) return reportRefused({ branch, hostBranch, refusal: preflightRecheckRefusal({ re, merge }), commits, out });
  const kind = classifyMergeFailure(merge.stderr);
  if (kind !== "non-ff") return reportRefused({ branch, hostBranch, refusal: refusalFromMerge({ kind, merge }), commits, out });
  const args = { root, branch, hostBranch, commits, preMergeHead, gateConfigs, out, landedTickets, deleteOnSuccess, onLanded, declaredRed };
  const rebase = await attemptGatedRebase(args);
  if (rebase.landed) return rebase.landed;
  if (rebase.refusal) return reportRefused({ branch, hostBranch, refusal: rebase.refusal, commits, out, fallbackKind: "unknown" });
  return reconcileFallbackLanding(args);
}

function preflightRecheckRefusal({ re, merge }) {
  return { kind: "preflight", repair: re.stderr, mergeErr: merge.stderr, detail: re.stderr };
}

function refusalFromMerge({ kind, merge }) {
  return {
    kind,
    repair: "the merge failed for an unrecognized reason — git's real output below is the diagnosis; work through the steps under it by hand.",
    mergeErr: merge.stderr,
    detail: merge.stderr,
  };
}

function reportRefused({ branch, hostBranch, refusal, commits, out, fallbackKind = null }) {
  printRefusal({ branch, hostBranch, repair: refusal.repair, mergeErr: refusal.mergeErr, reds: refusal.reds ?? null, out });
  return refusedResult(refusal.kind ?? fallbackKind, commits, refusal.detail);
}

async function publishGateRefusal({ root, branch, hostBranch, commits, gateConfigs, tree, commit, out, landedTickets = null }) {
  try {
    const pub = await runPhaseGates({ phase: "publish", gateConfigs, args: { root, tree, branch, hostBranch, commit, landedTickets }, out });
    if (!pub) return null;
    return reportRefused({ branch, hostBranch, refusal: pub.refusal, commits, out, fallbackKind: pub.gate.refusalKind });
  } catch (e) {
    return reportRefused({
      branch,
      hostBranch,
      refusal: {
        repair: `a publish gate failed unexpectedly (${e?.message ?? e}) — the host branch was left untouched; the refusal stands.`,
        mergeErr: null,
        detail: String(e?.message ?? e),
      },
      fallbackKind: "unknown",
      commits,
      out,
    });
  }
}

function endOfRunOptions(options = {}) {
  return {
    repoRoot: options.repoRoot ?? resolve(import.meta.dirname, ".."),
    branch: options.branch ?? STAGING_BRANCH,
    base: options.base ?? process.env.AFKREPORT_BASE ?? "",
    deleteOnSuccess: options.deleteOnSuccess ?? true,
    onLanded: options.onLanded ?? null,
    landedTickets: options.landedTickets ?? null,
    declaredRed: options.declaredRed ?? null,
    out: options.out ?? process.stderr,
  };
}

function syncPreflightRefusal(pre) {
  return { kind: "preflight", repair: pre.stderr, mergeErr: null, detail: pre.stderr };
}

async function publishableHeadRefusal({ root, branch, hostBranch, commits, gateConfigs, out, landedTickets, declaredRed }) {
  if (commits <= 0) return null;
  const phases = await runPhaseGates({ phase: "pre-ff", gateConfigs, args: { root, branch, hostBranch }, out });
  if (phases) return reportRefused({ branch, hostBranch, refusal: phases.refusal, commits, out, fallbackKind: phases.gate.refusalKind });
  const anc = git(["merge-base", "--is-ancestor", "HEAD", branch], root);
  if (anc.status !== 0) return null;
  const t = git(["rev-parse", `${branch}^{tree}`], root);
  if (t.status !== 0) {
    return reportRefused({
      branch,
      hostBranch,
      refusal: {
        kind: "plumbing",
        repair: "resolving the staging branch's tree for the whole-tree gate failed — git's real output below; no merge was attempted (fail closed).",
        mergeErr: t.stderr,
        detail: t.stderr.trim(),
      },
      commits,
      out,
    });
  }
  const pub = await publishGateRefusal({ root, branch, hostBranch, commits, gateConfigs, tree: t.stdout.trim(), commit: branch, out, landedTickets });
  if (pub) return pub;
  const veto = await containerVeto({ declaredRed, root, commit: revOf(root, branch), out });
  if (veto) return reportRefused({ branch, hostBranch, refusal: veto, commits, out });
  return null;
}

export async function endOfRunSync(options = {}) {
  const { repoRoot, branch, base, deleteOnSuccess, onLanded, landedTickets, declaredRed, out } = endOfRunOptions(options);
  const gateConfigs = resolveGateConfigs(options);
  const root = resolve(repoRoot);
  const syncPath = join(root, "bin", "lib", "afksync.sh");
  const hostBranch = (git(["rev-parse", "--abbrev-ref", "HEAD"], root).stdout || "").trim() || "HEAD";

  const pre = preflight(syncPath, root);
  if (!pre.ok) return reportRefused({ branch, hostBranch, refusal: syncPreflightRefusal(pre), commits: 0, out });

  const state = boundaryState({ root, branch, base, deleteOnSuccess });
  if (!state) return nothingToSyncResult();

  const refused = await publishableHeadRefusal({ root, branch, hostBranch, commits: state.commits, gateConfigs, out, landedTickets, declaredRed });
  if (refused) return refused;

  const merge = git(["merge", "--ff-only", branch], root);
  if (merge.status === 0) {
    return land({ root, branch, hostBranch, deleteOnSuccess, onLanded, out, commits: state.commits, preMergeHead: state.preMergeHead, via: "ff" });
  }
  return reconcileFailedFf({ root, syncPath, branch, hostBranch, commits: state.commits, preMergeHead: state.preMergeHead, gateConfigs, out, merge, deleteOnSuccess, onLanded, landedTickets, declaredRed });
}

export const GATE_STAGING_ENV = "AFK_GATE_STAGING";

export function gateStagingFromEnv(env = process.env) {
  return !["0", "false", "off", "no"].includes(String(env[GATE_STAGING_ENV] ?? "").trim().toLowerCase());
}

function conflictResult(commits, pinnedMain, detail) {
  return { outcome: "conflict", kind: null, deleted: false, commits, detail, pinnedMain };
}

function stagedResult({ commits, pinnedMain, candidate, tree, stagingTip }) {
  return { outcome: "staged", kind: null, deleted: false, commits, detail: null, pinnedMain, candidate, tree, stagingTip };
}

function stagingCommits({ root, branch, base, deleteOnSuccess, pinnedMain }) {
  if (git(["rev-parse", "--verify", "--quiet", branch], root).status !== 0) return null;
  if (!deleteOnSuccess && !baseRangeHasCommits({ root, base, branch })) return null;
  return revCount(root, `${pinnedMain}..${branch}`);
}

function plumbingRefusal(repair, r) {
  return { kind: "plumbing", repair, mergeErr: r.stderr, detail: r.stderr.trim() };
}

function mergeTreeOf({ root, pinnedMain, branch, mainBranch }) {
  const mt = git(["merge-tree", "--write-tree", pinnedMain, branch], root);
  if (mt.status === 1) return { conflict: (mt.stdout || mt.stderr).trim() || "merge-tree conflict" };
  const tree = (mt.stdout || "").split("\n")[0].trim();
  if (mt.status === 0 && tree) return { tree };
  return { refusal: plumbingRefusal(`the read-only merge pre-check (git merge-tree) of ${branch} against ${mainBranch}@${pinnedMain.slice(0, 12)} failed — git's real output below; nothing was gated (fail closed).`, mt) };
}

function candidateOf({ root, pinnedMain, branch, mainBranch }) {
  const merged = mergeTreeOf({ root, pinnedMain, branch, mainBranch });
  if (!merged.tree) return merged;
  const commit = git(["commit-tree", merged.tree, "-p", pinnedMain, "-p", branch, "-m", `staging gate candidate: ${branch} merged onto ${mainBranch}@${pinnedMain.slice(0, 12)} (never referenced by any branch)`], root);
  const sha = (commit.stdout || "").trim();
  if (commit.status === 0 && sha) return { tree: merged.tree, candidate: sha };
  return { refusal: plumbingRefusal("materializing the staging gate candidate (git commit-tree) failed — git's real output below; nothing was gated.", commit) };
}

async function candidatePhaseRefusal({ root, branch, hostBranch, pinnedMain, commits, gateConfigs, out }) {
  const phases = await runPhaseGates({ phase: "pre-ff", gateConfigs, args: { root, branch, hostBranch, baseRef: pinnedMain }, out });
  if (!phases) return null;
  return reportRefused({ branch, hostBranch, refusal: phases.refusal, commits, out, fallbackKind: phases.gate.refusalKind });
}

async function candidateGateRefusal({ root, branch, hostBranch, pinnedMain, commits, gateConfigs, tree, candidate, out, landedTickets, declaredRed }) {
  const gateKeys = { tip: candidate, head: pinnedMain, tree };
  try {
    const pub = await runPhaseGates({ phase: "publish", gateConfigs, args: { root, tree, branch, hostBranch, commit: candidate, landedTickets, gateKeys, treeKeyed: true }, out });
    if (pub) return reportRefused({ branch, hostBranch, refusal: pub.refusal, commits, out, fallbackKind: pub.gate.refusalKind });
    const veto = await containerVeto({ declaredRed, root, commit: candidate, out });
    return veto ? reportRefused({ branch, hostBranch, refusal: veto, commits, out }) : null;
  } catch (e) {
    return reportRefused({
      branch,
      hostBranch,
      refusal: { repair: `a gate over the staging candidate failed unexpectedly (${e?.message ?? e}) — nothing left ${branch}; the refusal stands.`, mergeErr: null, detail: String(e?.message ?? e) },
      fallbackKind: "unknown",
      commits,
      out,
    });
  }
}

export async function gateStaging(options = {}) {
  const { repoRoot, branch, base, deleteOnSuccess, landedTickets, declaredRed, out } = endOfRunOptions(options);
  const gateConfigs = resolveGateConfigs(options);
  const root = resolve(repoRoot);
  const hostBranch = options.mainBranch ?? "main";
  const pinnedMain = revOf(root, `refs/heads/${hostBranch}`);
  if (!pinnedMain) {
    return reportRefused({ branch, hostBranch, refusal: { kind: "plumbing", repair: `${hostBranch} does not resolve to a commit — nothing was gated (fail closed).`, mergeErr: null, detail: `${hostBranch} unresolved` }, commits: 0, out });
  }
  const commits = stagingCommits({ root, branch, base, deleteOnSuccess, pinnedMain });
  if (commits === null || commits <= 0) return nothingToSyncResult();
  const stagingTip = revOf(root, branch);
  const built = candidateOf({ root, pinnedMain, branch, mainBranch: hostBranch });
  if (built.conflict) {
    out.write(`AFK gate: ${branch} conflicts with ${hostBranch}@${pinnedMain.slice(0, 12)} (merge-tree) — neither green nor red; the ticket is not parked and the end landing handles it.\n`);
    return conflictResult(commits, pinnedMain, built.conflict);
  }
  if (built.refusal) return reportRefused({ branch, hostBranch, refusal: built.refusal, commits, out });
  const refused =
    (await candidatePhaseRefusal({ root, branch, hostBranch, pinnedMain, commits, gateConfigs, out })) ??
    (await candidateGateRefusal({ root, branch, hostBranch, pinnedMain, commits, gateConfigs, tree: built.tree, candidate: built.candidate, out, landedTickets, declaredRed }));
  if (refused) return { ...refused, pinnedMain };
  out.write(`AFK gate: ${branch} gated green as a candidate over ${hostBranch}@${pinnedMain.slice(0, 12)} (${commits} commit${commits === 1 ? "" : "s"}); nothing reached ${hostBranch}.\n`);
  return stagedResult({ commits, pinnedMain, candidate: built.candidate, tree: built.tree, stagingTip });
}

export function sessionBoundary(options = {}) {
  return options.gateStaging ? gateStaging(options) : endOfRunSync(options);
}
