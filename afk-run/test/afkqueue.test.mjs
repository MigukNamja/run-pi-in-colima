import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  buildAbsorbPrompt,
  buildMainRedRepairPrompt,
  buildRepairPrompt,
  buildTicketPrompt,
  boundaryFloorSecs,
  CANDIDATE_BUDGET_CAP,
  candidateDifferential,
  defaultBaselineGate,
  defaultProbeGate,
  landedIssueNumbers,
  parseBaselineOutput,
  parseWaivers,
  pickNext,
  probeDifferential,
  probeHostWaiverRefusals,
  probeVerdict,
  runQueue,
  selectLandingCandidate,
  stagingStranded,
} from "../src/afkqueue.mjs";
import { coverageVerdictRefusal, deepGateRequired, mergeBlockedLabel, STAGING_BRANCH, writeDeepRequired } from "../src/afksync.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const BRANCH = STAGING_BRANCH;

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "afkqueue-"));
  const git = (args) => {
    const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  spawnSync("bash", ["-c", `mkdir -p "${join(dir, "bin", "lib")}" "${join(dir, ".sandcastle")}"`]);
  writeFileSync(join(dir, ".gitignore"), "bin/\n.sandcastle/\n");
  copyFileSync(join(ROOT, "bin", "lib", "afksync.sh"), join(dir, "bin", "lib", "afksync.sh"));
  copyFileSync(join(ROOT, "afk-run", "test", "fake-capture.cjs"), join(dir, "fake-capture.cjs"));
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "t@t"]);
  git(["config", "user.name", "t"]);
  writeFileSync(join(dir, "base.txt"), "base\n");
  git(["add", "base.txt", "fake-capture.cjs"]);
  git(["commit", "-q", "-m", "base"]);
  let n = 0;
  const commitOn = (ref, subject) => {
    if (spawnSync("git", ["-C", dir, "rev-parse", "--verify", "--quiet", ref], { encoding: "utf8" }).status === 0) {
      git(["checkout", "-q", ref]);
    } else {
      git(["checkout", "-q", "-b", ref]);
    }
    writeFileSync(join(dir, `f-${++n}.txt`), "work\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", subject]);
    const tip = git(["rev-parse", "HEAD"]);
    git(["checkout", "-q", "main"]);
    return tip;
  };
  return {
    dir,
    git,
    rev: (ref) => {
      const r = spawnSync("git", ["-C", dir, "rev-parse", "--verify", "--quiet", ref], { encoding: "utf8" });
      return r.status === 0 ? r.stdout.trim() : null;
    },
    commitStaging: (subject) => commitOn(BRANCH, subject),
    commitMain: (subject) => commitOn("main", subject),
    commitFixed: (ref, subject, content) => {
      if (spawnSync("git", ["-C", dir, "rev-parse", "--verify", "--quiet", ref], { encoding: "utf8" }).status === 0) {
        git(["checkout", "-q", ref]);
      } else {
        git(["checkout", "-q", "-b", ref]);
      }
      writeFileSync(join(dir, "shared.txt"), content);
      git(["add", "-A"]);
      git(["commit", "-q", "-m", subject]);
      const tip = git(["rev-parse", "HEAD"]);
      git(["checkout", "-q", "main"]);
      return tip;
    },
    absorbResolved: () => {
      git(["checkout", "-q", BRANCH]);
      const r = spawnSync("git", ["-C", dir, "merge", "main", "-m", "absorb: merge main into staging"], { encoding: "utf8" });
      assert.notEqual(r.status, 0, "the fixture's conflict actually conflicts");
      writeFileSync(join(dir, "shared.txt"), "resolved\n");
      git(["add", "-A"]);
      git(["commit", "-q", "-m", "absorb: merge main into staging"]);
      git(["checkout", "-q", "main"]);
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function collector() {
  const chunks = [];
  return { stream: { write: (s) => chunks.push(s) }, text: () => chunks.join("") };
}

function writeNote(h, number, body) {
  const dir = join(h.dir, ".sandcastle", "outbox");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${number}.md`), body);
}

const noteAt = (h, number) => join(h.dir, ".sandcastle", "outbox", `${number}.md`);

const ghFlag = (args, name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};

const issueNumber = (s) => Number(String(s).match(/(\d+)$/)?.[1]);

function applyIssueEdit(issue, { body, addLabel, removeLabel }) {
  if (body !== null) issue.body = body;
  if (addLabel !== null) issue.labels = [...(issue.labels ?? []), addLabel];
  if (removeLabel !== null) issue.labels = (issue.labels ?? []).filter((l) => l !== removeLabel);
}

const GH_HANDLERS = {
  "issue list": (args, t) => JSON.stringify(
    t.issues.map((i) => ({ number: i.number, title: i.title, body: i.body ?? "", comments: [], labels: (i.labels ?? []).map((name) => ({ name })) })),
  ),
  api: (args, t) => {
    const n = issueNumber(args[1]);
    return JSON.stringify({ number: n, issue_dependencies_summary: { blocked_by: t.blocked[n] ?? 0 } });
  },
  "issue view": (args, t) => {
    const n = issueNumber(args[2]);
    if (t.failView.includes(n)) throw new Error("gh: simulated view failure");
    return JSON.stringify({ state: t.states[n] ?? "OPEN" });
  },
  "issue create": (args, t) => {
    if (t.failCreate) throw new Error("gh: simulated create failure");
    const label = ghFlag(args, "--label");
    const issue = {
      number: 400 + t.creates.length,
      title: args[args.indexOf("--title") + 1],
      body: args[args.indexOf("--body") + 1],
      labels: label === null ? [] : [label],
    };
    t.creates.push(issue);
    t.issues.push(issue);
    return `https://github.com/t/t/issues/${issue.number}`;
  },
  "issue comment": (args, t) => {
    const n = issueNumber(args[2]);
    if (t.failComment.includes(n)) throw new Error("gh: simulated comment failure");
    t.comments.push({ number: n, body: args[args.indexOf("--body") + 1] });
    return "";
  },
  "issue edit": (args, t) => {
    const n = issueNumber(args[2]);
    if (t.failEdit.includes(n)) throw new Error("gh: simulated edit failure");
    const edit = { number: n, body: ghFlag(args, "--body"), addLabel: ghFlag(args, "--add-label"), removeLabel: ghFlag(args, "--remove-label") };
    t.edits.push(edit);
    const issue = t.issues.find((i) => i.number === n);
    if (issue) applyIssueEdit(issue, edit);
    return "";
  },
  "issue close": (args, t) => {
    const n = issueNumber(args[2]);
    t.closes.push({ number: n, comment: ghFlag(args, "--comment") ?? "" });
    if (t.failClose.includes(n)) throw new Error("gh: simulated close failure");
    t.states[n] = "CLOSED";
    return "";
  },
};

function fakeGh({ issues = [], blocked = {}, states = {}, failView = [], failClose = [], failCreate = false, failComment = [], failEdit = [] } = {}) {
  const t = { issues, blocked, states, failView, failClose, failCreate, failComment, failEdit, calls: [], closes: [], creates: [], comments: [], edits: [] };
  const gh = async (args) => {
    t.calls.push(args);
    const handle = GH_HANDLERS[args[0] === "issue" ? `${args[0]} ${args[1]}` : args[0]];
    if (!handle) throw new Error(`fake gh: unexpected call ${args.join(" ")}`);
    return handle(args, t);
  };
  gh.calls = t.calls;
  gh.closes = t.closes;
  gh.creates = t.creates;
  gh.comments = t.comments;
  gh.edits = t.edits;
  return gh;
}

function fakeRun(h, handlers = [], prompts = [], result = null) {
  let i = 0;
  return async ({ prompt }) => {
    prompts.push(prompt);
    const handler = handlers[Math.min(i, handlers.length - 1)];
    i++;
    if (handler) handler(prompt);
    return result ?? { iterations: [{ sessionId: "s1" }] };
  };
}

const agentSession = (jsonl) => ({ sessionStorage: { readHostSession: async () => jsonl } });
const HEALTHY_SESSION = `${JSON.stringify({ type: "message", message: { role: "assistant", stopReason: "stopTool" } })}\n`;
const ERRORED_SESSION = `${JSON.stringify({ type: "message", message: { role: "assistant", stopReason: "error", errorMessage: "model exploded" } })}\n`;

function queueEnvScope(env, minutesEnv) {
  const saved = {
    AFK_MAX_TICKETS: env === undefined ? undefined : process.env.AFK_MAX_TICKETS,
    AFK_MAX_MINUTES: process.env.AFK_MAX_MINUTES,
    AFKREPORT_BASE: process.env.AFKREPORT_BASE,
  };
  delete process.env.AFKREPORT_BASE;
  delete process.env.AFK_MAX_MINUTES;
  if (minutesEnv !== undefined) process.env.AFK_MAX_MINUTES = minutesEnv;
  if (env !== undefined) process.env.AFK_MAX_TICKETS = env;
  return () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

async function runQ(h, opts = {}) {
  if (opts.suiteGate && opts.suiteGate.captureArgv === undefined) {
    opts.suiteGate.captureArgv = ["node", "fake-capture.cjs"];
  }
  const { gh, ghBin, run, agent, maxTickets, maxMinutes, now, sessionRetries, sleep, retryBackoffMs = 0, suiteGate = greenGate, shapeGate = greenShapeGate, deepGate = greenDeepGate, baselineGate = greenBaselineGate, probeGate = greenProbeGate, probeSandbox = greenProbeSandbox(), outC = collector(), errC = collector(), env, minutesEnv, hooks } = opts;
  const restoreEnv = queueEnvScope(env, minutesEnv);
  try {
    const r = await runQueue({
      repoRoot: h.dir,
      run,
      agent: agent ?? agentSession(HEALTHY_SESSION),
      gh,
      ghBin,
      maxTickets,
      maxMinutes,
      now,
      sessionRetries,
      retryBackoffMs,
      sleep,
      suiteGate,
      shapeGate,
      deepGate,
      baselineGate,
      probeGate,
      probeSandbox,
      hooks,
      out: outC.stream,
      errOut: errC.stream,
    });
    return { r, out: outC.text(), err: errC.text() };
  } finally {
    restoreEnv();
  }
}

const greenGate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["true"], captureArgv: ["node", "fake-capture.cjs"], timeoutSecs: 5 };
const redGate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["false"], timeoutSecs: 5 };
const greenDeepGate = { argv: ["true"], minTickets: 5, timeoutSecs: 5 };

function commitLandedTicket(h, n) {
  h.git(["checkout", "-q", "main"]);
  writeFileSync(join(h.dir, `landed-${n}.txt`), `#${n}\n`);
  h.git(["add", "-A"]);
  h.git(["commit", "-q", "-m", `#${n}: landed earlier`]);
}

const greenShapeGate = { argv: ["true"], timeoutSecs: 5 };
const greenBaselineGate = { argv: ["true"], timeoutSecs: 5, targetSecs: 300 };
const greenProbeGate = { argv: ["true"], timeoutSecs: 5 };
const PROBE_GREEN_OUTPUT = [
  "== deps", "   PASS deps",
  "== comments", "   PASS comments",
  "== secrets", "   PASS secrets",
  "== workflows", "   PASS workflows",
  "== health", "   PASS health",
  "== complexity", "   PASS complexity",
  "== suite", "   PASS suite",
  "contract group: PASS — 10 cross-domain pins",
].join("\n");
const PROBE_RED_OUTPUT = [
  "== deps", "   PASS deps",
  "== comments", "   PASS comments",
  "== secrets", "   PASS secrets",
  "== workflows", "   PASS workflows",
  "== health", "   PASS health",
  "== complexity", "   PASS complexity",
  "== suite", "   FAIL suite",
  "   FAIL vito/back-end — cmd exited 1 (verdict null)",
  "contract group: PASS — 10 cross-domain pins",
].join("\n");
const greenProbeSandbox = (log) => async () => ({
  exec: async (command, { onLine } = {}) => {
    if (log) log.push(command);
    if (onLine) for (const line of PROBE_GREEN_OUTPUT.split("\n")) onLine(line);
    return { stdout: "", stderr: "", exitCode: 0 };
  },
  close: async () => ({}),
});
const localExecProbeSandbox = (root) => async (opts) => {
  const { execFile } = await import("node:child_process");
  return {
    worktreePath: root,
    exec: async (command, { onLine } = {}) =>
      new Promise((res) => {
        execFile("bash", ["-c", command], { cwd: root, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
          const text = `${stdout}${stderr}`;
          if (onLine) for (const line of text.split("\n")) if (line !== "") onLine(line);
          res({ stdout, stderr, exitCode: err?.code ?? 0 });
        });
      }),
    close: async () => ({}),
  };
};
const probeRecordOf = (h) => JSON.parse(readFileSync(join(h.dir, ".sandcastle", "container-probe.json"), "utf8"));
const probeArtifactOf = (h) => readFileSync(join(h.dir, ".sandcastle", "outbox", "probe.md"), "utf8");
const probeLines = (err) => err.match(/^==> AFK probe: .*$/gm) ?? [];
const redShapeGate = { argv: ["sh", "-c", "echo 'CRITICAL src/hotspot.mjs:12 fn_ccn CCN 25 (was 20)' >&2; exit 1"], timeoutSecs: 5 };


test("#260 pick: lowest-numbered open ready-for-agent issue wins; blocked and tried tickets are skipped; an empty queue drains", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 261, title: "b" }, { number: 260, title: "a" }, { number: 262, title: "c" }], blocked: { 261: 2 } });
    const first = await pickNext(gh, { repoRoot: h.dir });
    assert.equal(first.picked, true);
    assert.equal(first.issue.number, 260, "lowest number with no open blocker");
    const second = await pickNext(gh, { repoRoot: h.dir, tried: new Set([260]) });
    assert.equal(second.picked, true);
    assert.equal(second.issue.number, 262, "the tried ticket is not re-picked");
    const third = await pickNext(gh, { repoRoot: h.dir, tried: new Set([260, 262]) });
    assert.equal(third.picked, false);
    assert.equal(third.reason, "no unblocked, untried ticket", "all remaining tickets blocked/tried → a distinguishable end");
    const drained = await pickNext(fakeGh({ issues: [] }));
    assert.equal(drained.picked, false);
    assert.equal(drained.reason, "queue drained");
  } finally {
    h.cleanup();
  }
});

test("#260 pick: an issue whose `#N:` subject already reached main is never re-picked (the straggler check's job)", async () => {
  const h = fixture();
  try {
    h.commitMain("#7: already landed work");
    const gh = fakeGh({ issues: [{ number: 7, title: "landed earlier" }, { number: 8, title: "fresh" }] });
    const pick = await pickNext(gh, { repoRoot: h.dir });
    assert.equal(pick.picked, true);
    assert.equal(pick.issue.number, 8, "the landed issue is excluded by its commit subject");
    assert.ok(!gh.calls.some((c) => c[1] === "view" && c[2] === "7"), "no lookups for the landed issue");
  } finally {
    h.cleanup();
  }
});


test("#260 queue: a landed session closes its issue with the merge sha and drains; the summary line pins the vocabulary", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "make close imply merged", body: "the body" }] });
    const prompts = [];
    const run = fakeRun(h, [() => h.commitStaging("#260: the ticket work")], prompts);
    const { r, out, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
    assert.equal(r.stopReason, "no unblocked, untried ticket", "the second pick sees only the tried ticket");
    assert.match(out, /AFK queue summary — landed 1 · skipped 0 · absorbed 0 · failed 0 · stop: no unblocked, untried ticket\n$/);
    assert.equal(h.rev("main"), h.rev("HEAD"), "main fast-forwarded");
    assert.equal(h.rev(BRANCH), null, "the landed boundary deletes the staging branch");
    assert.deepEqual(gh.closes.map((c) => c.number), [260], "the launcher closed exactly the landed issue");
    const comment = gh.closes[0].comment;
    const mainSha = h.rev("main");
    assert.match(comment, new RegExp(`Landed on main in ${mainSha}`), "the comment carries the merge evidence");
    assert.match(comment, /#260: the ticket work/, "and the synced commit subjects");
    assert.match(comment, /the run itself never closes tickets/);
    assert.match(out, new RegExp(`AFK✔ #260 closed on merge \\(${mainSha.slice(0, 7)}\\)`));
    assert.ok(!gh.calls.some((c) => c[0] === "issue" && c[1] === "close" && c[2] !== "260"));
  } finally {
    h.cleanup();
  }
});


test("#260 skip invariant: a session that lands nothing skips — no sync, no close, the ticket stays open, the loop moves on", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 300, title: "needs a human decision", body: "unlandable" }] });
    const prompts = [];
    const run = fakeRun(h, [], prompts);
    const { r, out, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 0, skipped: 1, absorbed: 0, failed: 0 });
    assert.match(out, /landed 0 · skipped 1 · absorbed 0 · failed 0 · stop: no unblocked, untried ticket/);
    assert.equal(gh.closes.length, 0, "a skipped ticket is never closed");
    assert.equal(h.rev("main"), h.rev("HEAD"), "main never moved");
    assert.equal(err.includes("AFK sync"), false, "endOfRunSync is not even called for an empty session");
    assert.match(prompts[0], /print `AFK⏸ #<n> blocked`/, "the prompt carries the blocked-ticket protocol");
    assert.match(prompts[0], /# AFK run/, "the template body (fallback here) follows the context block");
  } finally {
    h.cleanup();
  }
});


test("#267 boundary: a clean non-ff reconcile-merges at the boundary itself — no agent session spent, the ticket closes via the reconcile", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "the work" }] });
    const prompts = [];
    const run = fakeRun(h, [
      () => {
        h.commitStaging("#260: the ticket work");
        h.commitMain("main moved under the run");
      },
    ], prompts);
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: greenGate });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
    assert.equal(prompts.length, 1, "only the ticket session ran — the boundary landed the clean non-ff itself");
    assert.match(err, /rebased onto main's tip and landed by fast-forward/, "the boundary takes the gated rebase path (ADR-0014 §1's rebase amendment)");
    assert.deepEqual(gh.closes.map((c) => c.number), [260], "the rebase landing still closes the ticket");
    assert.match(gh.closes[0].comment, /gated rebase/);
    assert.match(gh.closes[0].comment, /no agent session was spent/, "the rebase path also spends no agent session on the divergence");
    assert.match(gh.closes[0].comment, /pre-rebase tip `[0-9a-f]{7,12}` → landed `[0-9a-f]{7,12}`/, "the close comment carries the pre-rebase tip → landed tip mapping");
    assert.equal(h.rev(BRANCH), null, "the staging branch is deleted after the rebase lands");
    const subj = h.git(["log", "-1", "--format=%s", "main"]);
    assert.equal(subj, "#260: the ticket work", "the landing is the rewritten ticket commit itself — no reconcile commit is created");
    assert.equal(h.git(["rev-list", "--parents", "-1", "main"]).split(/\s+/).length, 2, "history stays linear — a fast-forward, never a merge commit");
    const files = h.git(["ls-tree", "--name-only", "main"]);
    assert.match(files, /f-1\.txt/, "the staging side's file landed");
    assert.match(files, /f-2\.txt/, "main's own move survived");
  } finally {
    h.cleanup();
  }
});

test("#260 absorb: a non-ff the boundary cannot reconcile (a true conflict) makes the NEXT session merge main into staging; that boundary closes the ticket via staging absorb", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "the work" }] });
    const prompts = [];
    const run = fakeRun(
      h,
      [
        () => {
          h.commitFixed(BRANCH, "#260: the ticket work", "staging\n");
          h.commitFixed("main", "main moved under the run", "main\n");
        },
        () => h.absorbResolved(),
      ],
      prompts,
    );
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: greenGate });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 1, failed: 0 }, "the landing counts as absorbed, not landed");
    assert.match(out, /landed 0 · skipped 0 · absorbed 1 · failed 0 · stop: no unblocked, untried ticket/);
    assert.match(prompts[1], /absorb session/, "the second prompt is the absorb session");
    assert.match(prompts[1], /no ticket is assigned/);
    assert.match(err, /the gated reconcile found a conflict/);
    assert.deepEqual(gh.closes.map((c) => c.number), [260], "the absorbed boundary still closes the landed ticket");
    assert.match(gh.closes[0].comment, /landed via staging absorb/);
  } finally {
    h.cleanup();
  }
});

test("#260 absorb: one attempt — an absorb session that still refuses stops the invocation non-zero, commits safe on staging, the merge-blocked bug is filed", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "the work" }] });
    const run = fakeRun(h, [
      () => {
        h.commitFixed(BRANCH, "#260: the ticket work", "staging\n");
        h.commitFixed("main", "main moved under the run", "main\n");
      },
      () => {},
    ]);
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: greenGate });
    assert.equal(r.exitCode, 1);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.match(out, /stop: sync refused \(non-ff\)/, "the absorb that still refuses stops the invocation once the queue drains");
    assert.match(out, /stranded 1 · bug #400 filed/, "the exit hook files the merge-blocked bug — never a silent strand");
    assert.match(err, /the gated reconcile found a conflict/);
    assert.equal(gh.creates.length, 1, "exactly one merge-blocked bug");
    assert.match(gh.creates[0].title, /AFK cannot merge afk\/staging to main — non-ff/);
    assert.ok(gh.creates[0].labels.includes("ready-for-agent"), "a conflict is agent-actionable");
    assert.match(gh.creates[0].body, /afk:merge-blocked tip=/);
    assert.match(gh.creates[0].body, /classified reason: non-ff/);
    assert.equal(gh.closes.length, 0, "nothing reached main → nothing is closed");
    assert.notEqual(h.rev(BRANCH), null, "the staging branch survives for the next invocation");
  } finally {
    h.cleanup();
  }
});

test("#267 repair: a suite-gate refusal gets exactly one repair session, then stops non-zero and files the merge-blocked bug", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "the work" }] });
    const prompts = [];
    const run = fakeRun(h, [
      () => {
        h.commitStaging("#260: the ticket work");
        h.commitMain("main moved under the run");
      },
      () => {},
    ], prompts);
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: redGate });
    assert.equal(r.exitCode, 1);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.equal(prompts.length, 2, "the refusal is repaired by exactly one extra session");
    assert.match(prompts[1], /repair session/);
    assert.match(prompts[1], /one repair attempt this invocation/);
    assert.match(out, /stop: sync refused \(suite\)/);
    assert.match(out, /stranded 1 · bug #400 filed/);
    assert.equal(gh.creates.length, 1);
    assert.ok(gh.creates[0].labels.includes("ready-for-agent"), "a suite red is agent-actionable");
    assert.match(gh.creates[0].body, /classified reason: suite/);
    assert.match(gh.creates[0].body, /repair attempts failed: 1/, "the repair attempt is counted in the bug body");
    assert.ok(!gh.edits.some((e) => e.addLabel), "one genuine failure never escalates — the threshold is two");
  } finally {
    h.cleanup();
  }
});

test("#541 a red whole-tree gate on the fast-forward path strands the ticket the same way: exactly one repair session, then the merge-blocked bug", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "the work" }] });
    const prompts = [];
    const mainBefore = h.rev("main");
    const run = fakeRun(h, [() => h.commitStaging("#260: the ticket work"), () => {}], prompts);
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: redGate });
    assert.equal(r.exitCode, 1, err);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.equal(prompts.length, 2, "the refusal is repaired by exactly one extra session");
    assert.match(prompts[1], /repair session/);
    assert.match(prompts[1], /one repair attempt this invocation/);
    assert.match(out, /stop: sync refused \(suite\)/);
    assert.match(out, /stranded 1 · bug #400 filed/);
    assert.equal(gh.creates.length, 1);
    assert.ok(gh.creates[0].labels.includes("ready-for-agent"), "a red whole-tree gate is agent-actionable, whatever the merge mechanics were");
    assert.match(gh.creates[0].body, /classified reason: suite/);
    assert.match(gh.creates[0].body, /repair attempts failed: 1/);
    assert.equal(h.rev("main"), mainBefore, "nothing published — the fast-forward never happened under a red gate");
    assert.notEqual(h.rev(BRANCH), null, "the staging branch survives for the next invocation");
  } finally {
    h.cleanup();
  }
});

test("#525 a shape-gate refusal is agent-actionable: exactly one repair session, then the sync refuses", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "the work" }] });
    const prompts = [];
    const run = fakeRun(h, [() => h.commitStaging("#260: the ticket work"), () => {}], prompts);
    const { r, out, err } = await runQ(h, { gh, run, shapeGate: redShapeGate });
    assert.equal(r.exitCode, 1, err);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.match(out, /stop: sync refused \(shape\)/);
    assert.match(out, /stranded 1 · bug #400 filed/);
    assert.equal(prompts.length, 2, "the refusal is repaired by exactly one extra session, same budget as a suite red");
    assert.match(err, /CRITICAL src\/hotspot\.mjs:12/, "repowise's finding lines reach the run log");
    assert.match(err, /commits are safe on the staging branch/);
  } finally {
    h.cleanup();
  }
});

test("#525 the shape-gate merge-blocked bug carries the fix-the-finding repair and ready-for-agent", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "the work" }] });
    const prompts = [];
    const mainBefore = h.rev("main");
    const run = fakeRun(h, [() => h.commitStaging("#260: the ticket work"), () => {}], prompts);
    await runQ(h, { gh, run, shapeGate: redShapeGate });
    assert.equal(gh.creates.length, 1);
    assert.equal(mergeBlockedLabel("shape"), "ready-for-agent");
    assert.ok(gh.creates[0].labels.includes("ready-for-agent"), "a shape red is agent-actionable — the agent can fix its own finding");
    assert.match(gh.creates[0].title, /— shape/);
    assert.match(gh.creates[0].body, /classified reason: shape/);
    assert.match(gh.creates[0].body, /Fix the finding and commit to `afk\/staging`/, "the repair names the finding fix, never a bare re-run — re-running bin\/afk.sh would re-refuse");
    assert.match(gh.creates[0].body, /VERIFY_HEAD=afk\/staging bash \.github\/scripts\/verify-local\.sh --only health --strict/, "the re-run command is in the bug body for the next repair session — the strict form the boundary runs");
    assert.match(gh.creates[0].body, /CRITICAL src\/hotspot\.mjs:12/, "the captured gate output rides the bug body");
    assert.equal(gh.closes.length, 0, "nothing reached main → nothing is closed");
    assert.notEqual(h.rev(BRANCH), null, "the staging branch survives for the next invocation");
    assert.equal(h.rev("main"), mainBefore, "host HEAD unchanged");
  } finally {
    h.cleanup();
  }
});

test("#525 the merge-blocked label vocabulary is unchanged for the existing kinds", () => {
  assert.equal(mergeBlockedLabel("non-ff"), "ready-for-agent");
  assert.equal(mergeBlockedLabel("suite"), "ready-for-agent");
  assert.equal(mergeBlockedLabel("hook"), "ready-for-agent");
  assert.equal(mergeBlockedLabel("merge"), "ready-for-human");
  assert.equal(mergeBlockedLabel("unknown"), "ready-for-human");
});

test("#674 an untraceable landing routes to a human, not a repair session — the night's waste becomes a one-command morning", () => {
  assert.equal(mergeBlockedLabel("untraceable"), "ready-for-human", "no repair session can clear a missing tracer, so the label is the human's");
  assert.equal(mergeBlockedLabel("coverage"), "ready-for-agent", "a coverage refusal stays the agent's: a test can execute the line");
  const ref = coverageVerdictRefusal({
    verdict: { kind: "untraceable", detail: "untraceable: .github/scripts/verify-local.sh", shellFiles: [".github/scripts/verify-local.sh"], unmeasuredFiles: [], repair: "a human lands it" },
    tail: "t",
  });
  assert.equal(ref.kind, "untraceable", "the scorer's kind survives the afksync wrapper — the label is decided from it");
  assert.match(ref.detail, /refuse \(untraceable\)/);
  const unmeasured = coverageVerdictRefusal({
    verdict: { kind: "unmeasured", detail: "unmeasured: x.mjs", shellFiles: [], unmeasuredFiles: ["x.mjs"], repair: "r" },
    tail: "t",
  });
  assert.equal(unmeasured.kind, "coverage", "unmeasured .mjs is still the agent's to fix");
});

test("#525 the generated ticket prompt carries the boundary's shape-gate command and the verdict-line duty", () => {
  const p = buildTicketPrompt({ issue: { number: 525, title: "the work", body: "the spec body" }, recentCommits: [] });
  assert.match(p, /VERIFY_BASE=\$\(git merge-base main afk\/staging\) VERIFY_HEAD=afk\/staging bash \.github\/scripts\/verify-local\.sh --only health --strict/, "the exact command the boundary will run — strict, so a missing tool fails rather than skips");
  assert.match(p, /keep committing fixes until it exits 0/);
  assert.match(p, /record its verdict \(green, or the finding\) in the outbox note/, "no skip verdict exists under --strict — a did-not-run gate is a failure (#543)");
  assert.match(p, /a red verdict strands the whole branch on `afk\/staging`/);
});

test("#603 the generated ticket prompt states the verification ladder and the cut-once staging branch", () => {
  const p = buildTicketPrompt({ issue: { number: 603, title: "the ladder", body: "b" }, recentCommits: [] });
  assert.match(p, /rung 1 — the ticket's own tests/, "rung 1 names the ticket's own tests");
  assert.match(p, /a change to a surface adds or updates its test/, "the per-ticket test rule is stated in the prompt");
  assert.match(p, /Stated, not enforced: there is no test-file→surface map, so no gate or report line claims it as verified/, "the rule is stated, never enforced — nothing claims it as verified");
  assert.match(p, /rung 2 — `npm run verify`/, "rung 2's exact command is the change-scoped mirror");
  assert.match(p, /the always-run cross-domain contract group \(~37 s measured for three domains plus the contract group\)/, "rung 2's scope and measured cost");
  assert.match(p, /`npm run gate` \(3\.8 s measured\)/, "the gate's exact command and measured cost");
  assert.match(p, /Whole-tree runs \(`--all`, the landing form\) belong to the invocation/, "whole-tree runs are the invocation's job, never a per-ticket step");
  assert.match(p, /The launcher cut `afk\/staging` once, from the main it saw at launch/, "the staging branch is cut once, from the main the launch saw");
  assert.match(p, /a session never re-cuts it and never lands it/, "a session never re-cuts the branch and never lands it");
});

test("#670 both prompt surfaces bound a command by its runtime, not its shape, and carry the 600s arithmetic", () => {
  const template = readFileSync(join(ROOT, ".sandcastle", "prompt.md"), "utf8");
  assert.match(template, /600 s with no line from your stream/, "the template states the arithmetic as a budget of silence");
  assert.match(template, /warnings go to the human console only — you never see them/, "the human-only warning channel is named, so watching for warnings is not a strategy");
  assert.match(template, /each streamed output line resets the timer/, "the measured mechanism (tool output feeds the stream) is stated as the reason printing works at all");
  assert.match(template, /longer than ~5 minutes/, "the trigger is the expected runtime");
  assert.match(template, /in the background with its output going to a file/, "the sanctioned form is background + file");
  assert.match(template, /bounded polls \(`tail -n 20 tmp\/x\.log`, `grep -c …`, `kill -0 <pid>`\)/, "the polls are bounded and named");
  assert.match(template, /The polls are what keeps the stream alive; a backgrounded command on its own is silence too/, "backgrounding alone is not a fix either");
  assert.match(template, /`timeout` around such a command is not a fix either — it converts the kill into a truncated result/, "a timeout around the whole batch truncates data, never bounds silence");
  assert.match(template, /`tail -f`\/`tail -F`, `watch`, long-running servers or dev daemons/, "the bare follower the old rule forbade stays forbidden");

  const p = buildTicketPrompt({ issue: { number: 670, title: "t", body: "b" }, recentCommits: [] });
  assert.match(p, /Bound every command by runtime, not shape/, "SESSION_RULES' one-line form triggers on runtime");
  assert.match(p, /the runner rejects the session after 600s with no line from your stream/, "the session rules carry the same arithmetic in their own spelling");
  assert.match(p, /its idle warnings are the human console's, never yours/, "the session is told it cannot see the warnings");
  assert.match(p, /runs in the background writing to a file and is checked with bounded `tail -n`\/`grep` polls/, "the sanctioned background + poll pattern is in the session rules too");
  assert.match(p, /a `timeout` around the whole batch only truncates the result into data that looks real/, "the timeout-as-fix is refused in both surfaces");
  assert.match(p, /the bare follower — `tail -f`, `watch`, a never-closing pipe — stays forbidden/, "the session rules keep the follower prohibition");

  assert.ok(
    readFileSync(join(ROOT, ".sandcastle", "afkqueue.mjs")).equals(readFileSync(join(ROOT, "afk-run", "src", "afkqueue.mjs"))),
    "the shipped twin stays byte-identical to its source",
  );
});

test("#426 chooser: the boundary refusal's one repair session, once it lands, counts as landed and the invocation continues to its natural end", async () => {
  const h = fixture();
  try {
    const markerGate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["bash", "-c", "test -f repair-marker"], timeoutSecs: 5 };
    const gh = fakeGh({ issues: [{ number: 260, title: "the work" }] });
    const prompts = [];
    const run = fakeRun(h, [
      () => {
        h.commitStaging("#260: the ticket work");
        h.commitMain("main moved under the run");
      },
      () => {
        h.git(["checkout", "-q", BRANCH]);
        h.git(["merge", "main", "-m", "repair: merge main into staging"]);
        writeFileSync(join(h.dir, "repair-marker"), "green\n");
        h.git(["add", "-A"]);
        h.git(["commit", "-q", "-m", "repair: the marker turns the merged-tree suite green"]);
        h.git(["checkout", "-q", "main"]);
      },
    ], prompts);
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: markerGate });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 }, "a landed repair session counts as landed, never absorbed");
    assert.equal(prompts.length, 2, "the refusal's repair session ran, then the invocation ended naturally");
    assert.match(prompts[0], /Ticket #260/);
    assert.match(prompts[1], /repairs the previous boundary's sync refusal \(classified reason: suite\)/, "the chooser's repair row carries no bug number — the refusal itself is the aim");
    assert.match(err, /exactly one repair session is spent on it this invocation/);
    assert.deepEqual(gh.closes.map((c) => c.number), [260], "the repaired strand closes its ticket at the landing");
    assert.equal(h.rev(BRANCH), null, "the landing deletes the staging branch");
    assert.match(out, /stop: no unblocked, untried ticket/);
  } finally {
    h.cleanup();
  }
});

test("#570 a startup boundary whose gate cannot run on this host refuses without spending a session — one battery, then stop", async () => {
  const h = fixture();
  try {
    h.commitStaging("#570: a stranded landing");
    const tip = h.rev(BRANCH);
    const gh = fakeGh({ issues: [{ number: 571, title: "a ticket that must not be picked" }] });
    const prompts = [];
    const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)], prompts);
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: ["sh", "-c", "printf '%s\\n' '   FAIL workflows — the step cannot run here: install actionlint: brew install actionlint' >&2; exit 1"],
      timeoutSecs: 5,
    };
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: gate });
    assert.equal(r.exitCode, 1);
    assert.equal(prompts.length, 0, "a host short a tool is not something a session can repair — no absorb, no ticket");
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.match(out, /stop: sync refused \(capability\) at startup/, "the stop names the startup boundary, not a wasted session");
    assert.match(err, /not something a session can repair/);
    assert.equal(h.rev(BRANCH), tip, "the strand is untouched");
    const filed = gh.creates.find((c) => /AFK cannot merge/.test(c.title ?? ""));
    assert.ok(filed, "the strand is reported so the human has a tracked repair");
    assert.ok((filed.labels ?? []).includes("ready-for-human"), "and it is a human's repair, not an agent's");
  } finally {
    h.cleanup();
  }
});

test("#300 escalation: a successful absorb plus a later unrelated refusal updates the bug without consuming repair budget", async () => {
  const h = fixture();
  try {
    h.commitFixed(BRANCH, "#300: last invocation's refused work", "staging\\n");
    h.commitFixed("main", "main moved after the refusal", "main\\n");
    const orphan = "ab".repeat(20);
    const gh = fakeGh({
      issues: [
        { number: 260, title: "the fresh ticket" },
        { number: 420, title: "AFK cannot merge afk/staging to main — non-ff", body: `<!-- afk:merge-blocked tip=${orphan} -->\\nrefs: #300\\nrepair attempts failed: 1`, labels: ["ready-for-agent"] },
      ],
    });
    const prompts = [];
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["true"], timeoutSecs: 5 };
    const run = fakeRun(h, [
      () => {
        h.absorbResolved();
        gate.gitVersion = "git version 2.30.0";
      },
      () => {
        h.commitStaging("#260: the ticket work");
        h.commitMain("main moved under the run");
      },
    ], prompts);
    const { r, out } = await runQ(h, { gh, run, suiteGate: gate });
    assert.equal(r.exitCode, 1);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 1, failed: 1 }, "the absorb succeeded and consumed no budget; the capability refusal is the one failure");
    assert.equal(prompts.length, 2, "the absorb ran, then the ticket — no repair session");
    assert.match(prompts[0], /absorb session/);
    assert.match(prompts[1], /Ticket #260/);
    assert.deepEqual(gh.closes.map((c) => c.number), [300], "the absorbed strand's ticket closes; the bug stays open");
    assert.ok(!gh.comments.some((c) => /Two consecutive repair attempts/.test(c.body)), "no runbook — a successful absorb is not a failed repair");
    assert.ok(!gh.edits.some((e) => e.addLabel), "no relabel — the counter stayed at its genuine value");
    assert.ok(gh.comments.some((c) => c.number === 420 && /The strand persists/.test(c.body)), "the new strand is still reported on the open bug");
    const section = gh.edits.find((e) => e.number === 420 && e.body);
    assert.ok(section, "the bug body records the new strand");
    assert.match(section.body, /repair attempts failed: 1/);
    assert.doesNotMatch(section.body, /repair attempts failed: 2/);
    assert.match(out, /landed 0 · skipped 0 · absorbed 1 · failed 1 · stranded 1 · bug #420 updated · stop: sync refused \(capability\)/);
  } finally {
    h.cleanup();
  }
});

test("#300 escalation: a second genuine failure — the absorb that still refuses — crosses the threshold and relabels ready-for-human with the runbook", async () => {
  const h = fixture();
  try {
    h.commitFixed(BRANCH, "#300: last invocation's refused work", "staging\\n");
    h.commitFixed("main", "main moved after the refusal", "main\\n");
    const tip = h.rev(BRANCH);
    const gh = fakeGh({
      issues: [{ number: 420, title: "AFK cannot merge afk/staging to main — non-ff", body: `<!-- afk:merge-blocked tip=${tip} -->\\nrefs: #300\\nrepair attempts failed: 1`, labels: ["ready-for-agent"] }],
    });
    const prompts = [];
    const run = fakeRun(h, [() => {}], prompts);
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: greenGate });
    assert.equal(r.exitCode, 1);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.match(out, /stop: sync refused \(non-ff\)/);
    assert.match(err, /two consecutive failed repair attempts on the merge-blocked bug \(#420\)/);
    const relabel = gh.edits.find((e) => e.number === 420 && e.addLabel === "ready-for-human");
    assert.ok(relabel, "the second genuine failure relabels the bug");
    assert.equal(relabel.removeLabel, "ready-for-agent");
    assert.ok(gh.comments.some((c) => c.number === 420 && /Two consecutive repair attempts have failed/.test(c.body)), "the runbook is posted at the threshold");
    const section = gh.edits.find((e) => e.number === 420 && e.body);
    assert.match(section.body, /repair attempts failed: 2/);
  } finally {
    h.cleanup();
  }
});

test("#418 merge-blocked dedupe: the strand's own bug is updated, not whichever open bug is lowest-numbered", async () => {
  const h = fixture();
  try {
    const tip = h.commitFixed(BRANCH, "stranded work from an earlier refusal", "staging\\n");
    h.commitFixed("main", "main moved under it", "main\\n");
    const orphan = "ab".repeat(20);
    const gh = fakeGh({
      issues: [
        { number: 420, title: "AFK cannot merge afk/staging to main — non-ff", body: `<!-- afk:merge-blocked tip=${orphan} -->\nrepair attempts failed: 0`, labels: ["ready-for-agent"] },
        { number: 500, title: "AFK cannot merge afk/staging to main — non-ff", body: `<!-- afk:merge-blocked tip=${tip} -->\nrepair attempts failed: 0`, labels: ["ready-for-agent"] },
      ],
    });
    const prompts = [];
    const run = fakeRun(h, [() => {}], prompts);
    const { r, out } = await runQ(h, { gh, run, suiteGate: greenGate });
    assert.equal(r.exitCode, 1);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.ok(gh.comments.some((c) => c.number === 500 && /The strand persists/.test(c.body)), "the strand reports on the bug that records its tip");
    assert.ok(!gh.comments.some((c) => c.number === 420), "the unrelated lower-numbered bug is left alone");
    assert.ok(gh.edits.some((e) => e.number === 500 && e.body && e.body.includes(tip)), "the strand's tip lands in the right bug's body");
    assert.ok(!gh.edits.some((e) => e.number === 420));
    assert.match(out, /bug #500 updated/);
  } finally {
    h.cleanup();
  }
});

test("#418 merge-blocked dedupe: a strand no open bug records still reports on the one open bug — never a second bug", async () => {
  const h = fixture();
  try {
    h.commitFixed(BRANCH, "#300: last invocation's refused work", "staging\\n");
    h.commitFixed("main", "main moved after the refusal", "main\\n");
    const orphan = "ab".repeat(20);
    const gh = fakeGh({
      issues: [
        { number: 260, title: "the fresh ticket" },
        { number: 420, title: "AFK cannot merge afk/staging to main — non-ff", body: `<!-- afk:merge-blocked tip=${orphan} -->\nrefs: #300\nrepair attempts failed: 1`, labels: ["ready-for-agent"] },
      ],
    });
    const prompts = [];
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["true"], timeoutSecs: 5 };
    const run = fakeRun(h, [
      () => {
        h.absorbResolved();
        gate.gitVersion = "git version 2.30.0";
      },
      () => {
        h.commitStaging("#260: the ticket work");
        h.commitMain("main moved under the run");
      },
    ], prompts);
    const { r, out } = await runQ(h, { gh, run, suiteGate: gate });
    assert.equal(r.exitCode, 1);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 1, failed: 1 });
    assert.equal(gh.creates.length, 0, "an open merge-blocked bug absorbs the report — no second bug is filed");
    assert.ok(gh.comments.some((c) => c.number === 420 && /The strand persists/.test(c.body)), "the new strand is still reported on the open bug");
    assert.match(out, /bug #420 updated/);
  } finally {
    h.cleanup();
  }
});

test("#418 escalation once-guard: an already-ready-for-human bug at the threshold is updated without re-posting the runbook", async () => {
  const h = fixture();
  try {
    const tip = h.commitFixed(BRANCH, "#300: last invocation's refused work", "staging\\n");
    h.commitFixed("main", "main moved after the refusal", "main\\n");
    const gh = fakeGh({
      issues: [{ number: 420, title: "AFK cannot merge afk/staging to main — non-ff", body: `<!-- afk:merge-blocked tip=${tip} -->\nrefs: #300\nrepair attempts failed: 2`, labels: ["ready-for-human"] }],
    });
    const run = fakeRun(h, [() => {}]);
    const { r, out } = await runQ(h, { gh, run, suiteGate: greenGate });
    assert.equal(r.exitCode, 1);
    assert.ok(!gh.edits.some((e) => e.addLabel), "no relabel — the bug is already ready-for-human");
    assert.ok(!gh.comments.some((c) => /Two consecutive repair attempts have failed/.test(c.body)), "the runbook is not re-posted on every later failure");
    assert.ok(gh.comments.some((c) => c.number === 420 && /The strand persists/.test(c.body)), "the refusal is still reported");
    const section = gh.edits.find((e) => e.number === 420 && e.body);
    assert.match(section.body, /repair attempts failed: 3/);
    assert.match(out, /bug #420 updated/);
  } finally {
    h.cleanup();
  }
});

test("#418 escalation in the sweep: the threshold is crossed at startup before any session, and the exit sweep does not re-post", async () => {
  const h = fixture();
  try {
    const tip = h.commitFixed(BRANCH, "stranded work from an earlier refusal", "staging\\n");
    h.commitFixed("main", "main moved under it", "main\\n");
    const gh = fakeGh({
      issues: [{ number: 420, title: "AFK cannot merge afk/staging to main — non-ff", body: `<!-- afk:merge-blocked tip=${tip} -->\nrepair attempts failed: 2`, labels: ["ready-for-agent"] }],
      blocked: { 420: 1 },
    });
    const prompts = [];
    const run = fakeRun(h, [() => h.absorbResolved()], prompts);
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: greenGate });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 1, failed: 0 });
    assert.equal(prompts.length, 1, "no repair session — the relabel made the bug ready-for-human before the drained-queue guard looked");
    const relabel = gh.edits.find((e) => e.number === 420 && e.addLabel === "ready-for-human");
    assert.ok(relabel, "the startup sweep relabels the bug at the threshold");
    assert.equal(relabel.removeLabel, "ready-for-agent");
    assert.equal(gh.comments.filter((c) => /Two consecutive repair attempts have failed/.test(c.body)).length, 1, "the runbook posts exactly once");
    assert.match(err, /two consecutive failed repair attempts on the merge-blocked bug \(#420\)/);
    assert.deepEqual(gh.closes.map((c) => c.number), [420], "the strand landed via the absorb; the exit sweep closes the bug");
    assert.match(gh.closes[0].comment, /recorded stranded tip/);
  } finally {
    h.cleanup();
  }
});

test("#300 empty repair: the landing is retried without a session and a drained queue still ends normally", async () => {
  const h = fixture();
  try {
    const orphan = "cd".repeat(20);
    const gh = fakeGh({
      issues: [{ number: 500, title: "AFK cannot merge afk/staging to main — suite", body: `<!-- afk:merge-blocked tip=${orphan} -->\nrefs: #300\nrepair attempts failed: 1`, labels: ["ready-for-agent"] }],
      blocked: { 500: 1 },
    });
    const prompts = [];
    const run = fakeRun(h, [() => {}], prompts);
    const { r, out, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, "an empty repair re-runs the landing, finds nothing, and the drained queue ends the invocation");
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 0 });
    assert.match(out, /stop: no unblocked, untried ticket/);
    assert.doesNotMatch(out, /skipped 1/);
    assert.match(prompts[0], /repair session/);
    assert.match(prompts[0], /bug #500/);
    assert.match(err, /the repair session produced no commits — the landing is retried without a session/);
    assert.equal(gh.comments.length, 0, "nothing is stranded — the open bug is not updated");
    assert.equal(gh.edits.length, 0);
    assert.equal(gh.closes.length, 0);
  } finally {
    h.cleanup();
  }
});

test("#300 empty absorb: the landing is retried without a session and the queue moves on to the next ticket", async () => {
  const h = fixture();
  try {
    h.commitFixed(BRANCH, "#300: last invocation's refused work", "staging\n");
    h.commitFixed("main", "main moved after the refusal", "main\n");
    const gh = fakeGh({ issues: [{ number: 300, title: "the strand's ticket" }] });
    const prompts = [];
    const run = fakeRun(h, [() => h.git(["branch", "-f", BRANCH, "main"]), () => h.commitStaging("#300: the ticket work")], prompts);
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: greenGate });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 }, "an empty absorb is not a failure — the next ticket lands");
    assert.match(prompts[0], /absorb session/);
    assert.match(prompts[1], /Ticket #300/, "the queue picks the next ticket after the retried landing");
    assert.deepEqual(gh.closes.map((c) => c.number), [300]);
    assert.equal(gh.creates.length, 0, "nothing is stranded — no bug is filed");
    assert.doesNotMatch(out, /skipped 1/);
  } finally {
    h.cleanup();
  }
});

test("#267 sweep: a merge-blocked bug whose recorded tip has landed closes at the exit sweep, with the landing sha", async () => {
  const h = fixture();
  try {
    h.commitStaging("#300: last invocation's refused work");
    h.commitMain("main moved after the refusal");
    const tip = h.rev(BRANCH);
    const gh = fakeGh({
      issues: [{ number: 420, title: "AFK cannot merge afk/staging to main — non-ff", body: `<!-- afk:merge-blocked tip=${tip} -->\nrefs: #300\nrepair attempts failed: 1`, labels: ["ready-for-agent"] }],
    });
    const prompts = [];
    const run = fakeRun(h, [() => h.commitStaging("#260: the ticket work")], prompts);
    const { r, err } = await runQ(h, { gh, run, suiteGate: greenGate });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 2, skipped: 0, absorbed: 0, failed: 0 }, "the startup reconcile landing and the fresh ticket's landing");
    assert.equal(prompts.length, 1, "no repair session — the startup reconcile landed the strand itself");
    assert.deepEqual(gh.closes.map((c) => c.number), [300, 260, 420], "the strand's ticket closes at the startup landing, the fresh one at its boundary; the bug closes at the exit sweep");
    assert.match(gh.closes[2].comment, /rewritten tips are never ancestors/, "the rebase path rewrites the recorded tip — the sweep closes through the rebase repair cell");
    assert.match(gh.closes[2].comment, /The merge-blocked bug closes/);
    assert.match(gh.closes[2].comment, new RegExp(`Landed on main in ${h.rev("main").slice(0, 7)}`), "the sweep still names the landing sha from the ticket's history");
    assert.equal(gh.creates.length, 0, "nothing is stranded at the exit — no new bug");
  } finally {
    h.cleanup();
  }
});


test("#260 stranded startup: a strand the boundary cannot reconcile (a true conflict) absorbs BEFORE any pick; its ticket closes at that boundary", async () => {
  const h = fixture();
  try {
    h.commitFixed(BRANCH, "#300: last invocation's refused work", "staging\n");
    h.commitFixed("main", "main moved after the refusal", "main\n");
    const gh = fakeGh({ issues: [{ number: 260, title: "fresh work" }] });
    const prompts = [];
    const run = fakeRun(h, [
      () => h.absorbResolved(),
      () => h.commitStaging("#260: the ticket work"),
    ], prompts);
    const { r, err } = await runQ(h, { gh, run, suiteGate: greenGate });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 1, failed: 0 });
    assert.match(err, /stranded .*the first session absorbs main into the staging branch \(merge or rebase\) before any pick/);
    assert.match(prompts[0], /absorb session/, "the first session is the absorb, before any pick");
    assert.deepEqual(gh.closes.map((c) => c.number), [300, 260], "the stranded ticket closes at the absorb boundary, the fresh one at its own");
  } finally {
    h.cleanup();
  }
});

test("#260 stale staging branch: an already-merged tip is best-effort deleted and the pick proceeds normally", () => {
  const h = fixture();
  try {
    h.commitStaging("#260: synced long ago");
    h.git(["merge", "--ff-only", BRANCH]);
    h.commitMain("main moved on past the synced tip");
    const before = stagingStranded(h.dir);
    assert.equal(before.stranded, false);
    assert.equal(before.stale, true);
    assert.equal(before.cleaned, true, "`branch -d` refuses unmerged branches, so the cleanup is safe");
    assert.equal(stagingStranded(h.dir).stale, false, "the second call sees no branch at all");
    assert.equal(stagingStranded(join(h.dir, "nope")).stranded, false, "a missing repo degrades to not-stranded");
  } finally {
    h.cleanup();
  }
});


test("#260 AFK_MAX_TICKETS: the cap bounds ticket sessions per invocation; natural end, exit 0", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }, { number: 261, title: "b" }, { number: 262, title: "c" }] });
    const prompts = [];
    const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)], prompts);
    const { r, out } = await runQ(h, { gh, run, maxTickets: 2 });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.summary, { landed: 2, skipped: 0, absorbed: 0, failed: 0 });
    assert.match(out, /stop: AFK_MAX_TICKETS reached \(2 ticket sessions this invocation\)/);
    assert.equal(prompts.length, 2, "no session is spawned past the cap");
    assert.deepEqual(gh.closes.map((c) => c.number), [260, 261]);
  } finally {
    h.cleanup();
  }
});

test("#260 AFK_MAX_TICKETS: the env var feeds the default (0 = unlimited), a junk value falls back", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }, { number: 261, title: "b" }] });
    const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)]);
    const { r, out } = await runQ(h, { gh, run, env: "1" });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 }, "the env cap stopped the second ticket");
    assert.match(out, /AFK_MAX_TICKETS reached \(1 ticket session this invocation\)/);
    const gh2 = fakeGh({ issues: [{ number: 260, title: "a" }] });
    const run2 = fakeRun(h, [() => {}]);
    const { r: r2 } = await runQ(h, { gh: gh2, run: run2, env: "garbage" });
    assert.equal(r2.exitCode, 0, "a junk value falls back to the built-in default and the loop still works");
    const gh3 = fakeGh({ issues: [{ number: 262, title: "a" }, { number: 263, title: "b" }] });
    const run3 = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)]);
    const { r: r3, out: out3 } = await runQ(h, { gh: gh3, run: run3, env: "1e3" });
    assert.equal(r3.exitCode, 0);
    assert.deepEqual(r3.summary, { landed: 2, skipped: 0, absorbed: 0, failed: 0 }, "`1e3` is not a plain non-negative integer — it falls back to 10 instead of truncating to one session");
    assert.match(out3, /stop: no unblocked, untried ticket/);
  } finally {
    h.cleanup();
  }
});

test("#581 AFK_MAX_TICKETS: a value that is not a plain non-negative integer is named at startup and means unlimited", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }, { number: 261, title: "b" }] });
    const prompts = [];
    const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)], prompts);
    const { r, out, err } = await runQ(h, { gh, run, env: "1e3" });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.summary, { landed: 2, skipped: 0, absorbed: 0, failed: 0 }, "an invalid value removes no cap — both tickets ran");
    assert.match(err, /^AFK queue: AFK_MAX_TICKETS=1e3 is not a non-negative integer — treating this invocation as unlimited$/m);
    assert.doesNotMatch(out, /AFK_MAX_TICKETS reached/, "no cap is claimed to have been reached");
    assert.equal(prompts.length, 2, "unlimited really is unlimited");
    assert.match(out, /stop: no unblocked, untried ticket/);
  } finally {
    h.cleanup();
  }
});

test("#581 AFK_MAX_TICKETS: a valid cap and an unset one warn nothing", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }, { number: 261, title: "b" }] });
    const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)]);
    const { r, err } = await runQ(h, { gh, run, env: "1" });
    assert.equal(r.exitCode, 0);
    assert.doesNotMatch(err, /is not a non-negative integer/, "a valid value is never named as invalid");
    const gh2 = fakeGh({ issues: [{ number: 262, title: "a" }] });
    const run2 = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)]);
    const { r: r2, err: err2 } = await runQ(h, { gh: gh2, run: run2 });
    assert.equal(r2.exitCode, 0);
    assert.doesNotMatch(err2, /is not a non-negative integer/, "unset is the documented unlimited default, not a typo");
  } finally {
    h.cleanup();
  }
});

test("#581 AFK_MAX_MINUTES: a budget that expires between sessions ends the invocation cleanly, before the next session", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }, { number: 261, title: "b" }] });
    const prompts = [];
    let clock = 1_000_000;
    const run = fakeRun(h, [
      (p) => {
        clock += 61_000;
        h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`);
      },
    ], prompts);
    const { r, out } = await runQ(h, { gh, run, maxMinutes: 1, now: () => clock });
    assert.equal(r.exitCode, 0, "a budget stop is a natural end, not a refusal");
    assert.equal(prompts.length, 1, "the second session never starts once the budget is spent");
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
    assert.deepEqual(gh.closes.map((c) => c.number), [260], "the session that ran still landed and closed");
    assert.match(out, /stop: AFK_MAX_MINUTES budget reached \(1 min this invocation\)/);
    assert.doesNotMatch(out, /stranded/, "nothing was refused — the budget is not the strand piece");
  } finally {
    h.cleanup();
  }
});

test("#581 AFK_MAX_MINUTES: expiry after a failed session stops before the retry it had queued", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }] });
    const prompts = [];
    let clock = 0;
    const run = async ({ prompt }) => {
      prompts.push(prompt);
      clock += 61_000;
      throw new Error("model exploded");
    };
    const { r, out } = await runQ(h, { gh, run, maxMinutes: 1, now: () => clock, sessionRetries: 2 });
    assert.equal(r.exitCode, 0);
    assert.equal(prompts.length, 1, "the queued retry never spends a session past the budget");
    assert.match(out, /stop: AFK_MAX_MINUTES budget reached \(1 min this invocation\)/);
  } finally {
    h.cleanup();
  }
});

test("#581 AFK_MAX_MINUTES: expiry stops the loop before an absorb session", async () => {
  const h = fixture();
  try {
    h.commitFixed(BRANCH, "#300: last invocation's refused work", "staging\\n");
    h.commitFixed("main", "main moved after the refusal", "main\\n");
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }] });
    const prompts = [];
    const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)], prompts);
    let calls = 0;
    const now = () => (calls++ === 0 ? 0 : 2 * 60_000);
    const { r, out } = await runQ(h, { gh, run, maxMinutes: 1, now });
    assert.equal(r.exitCode, 0);
    assert.equal(prompts.length, 0, "the pending absorb session never starts");
    assert.match(out, /stop: AFK_MAX_MINUTES budget reached \(1 min this invocation\)/);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 0 });
  } finally {
    h.cleanup();
  }
});

test("#581 AFK_MAX_MINUTES: an invalid value is named at startup and falls back to the documented default", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }] });
    const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)]);
    const { r, out, err } = await runQ(h, { gh, run, minutesEnv: "ten" });
    assert.equal(r.exitCode, 0);
    assert.match(err, /^AFK queue: AFK_MAX_MINUTES=ten is not a non-negative integer — using the default 720 minutes$/m);
    assert.match(out, /stop: no unblocked, untried ticket/, "the fallback budget does not stop a queue that drains");
  } finally {
    h.cleanup();
  }
});

test("#581 AFK_MAX_MINUTES=0 disables the budget", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }, { number: 261, title: "b" }] });
    const prompts = [];
    let clock = 0;
    const run = fakeRun(h, [
      (p) => {
        clock += 10 * 60 * 60 * 1000;
        h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`);
      },
    ], prompts);
    const { r, out, err } = await runQ(h, { gh, run, minutesEnv: "0", now: () => clock });
    assert.equal(r.exitCode, 0);
    assert.equal(prompts.length, 2, "0 means unbounded — the whole queue still runs");
    assert.doesNotMatch(out, /AFK_MAX_MINUTES budget reached/);
    assert.doesNotMatch(err, /is not a non-negative integer/, "0 is a valid value");
  } finally {
    h.cleanup();
  }
});

test("#607 the boundary floor's P4 term is two whole-tree runs — the arithmetic, not a number", () => {
  const f = boundaryFloorSecs({ wholeTreeSecs: 300, shapeSecs: 120, deepSecs: 0 });
  assert.equal(f.p4Secs, 2 * 300, "P4's worst case is exactly two whole-tree runs: a rebase attempt that loses the race, then the reconcile fallback");
  assert.equal(f.p3Secs, 120 + 1 * 300, "P3's worst case is the shape gate plus one whole-tree run");
  assert.equal(f.secs, f.p3Secs + f.p4Secs);
  assert.match(f.arithmetic, /P3 420s \(shape gate 120s \+ whole-tree gate 1×300s \+ deep gate 0s\)/);
  assert.match(f.arithmetic, /P4 600s \(2 whole-tree runs × 300s — a rebase attempt that loses the race, then the reconcile fallback\)/);
  const withDeep = boundaryFloorSecs({ wholeTreeSecs: 300, shapeSecs: 120, deepSecs: 1800 });
  assert.equal(withDeep.p3Secs, 120 + 300 + 1800, "the deep gate's bound joins P3's worst case when the threshold says it is remaining");
  assert.equal(withDeep.p4Secs, 600, "the deep term never changes P4 — P4 is whole-tree runs only");
});

test("#607 the floor: a ticket that cannot finish before (deadline − floor) is not started, and the night report carries the floor's arithmetic", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }] });
    const prompts = [];
    const now = () => 0;
    const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)], prompts);
    const { r, out, err } = await runQ(h, {
      gh,
      run,
      maxMinutes: 1,
      now,
      shapeGate: { argv: ["true"], timeoutSecs: 90 },
    });
    assert.equal(r.exitCode, 0, "the floor stop is a natural end, not a refusal");
    assert.equal(prompts.length, 0, "no ticket session starts once the floor cannot fit the remaining budget");
    assert.match(out, /stop: the boundary floor reserves 90s of the AFK_MAX_MINUTES budget \(1 min — 60s left\): no further ticket session starts/);
    assert.doesNotMatch(out, /stranded/);
    const report = readFileSync(join(h.dir, ".sandcastle", "outbox", "night.md"), "utf8");
    assert.match(report, /^# AFK night report$/m);
    assert.match(report, /^deadline: 1 min \(AFK_MAX_MINUTES\)$/m);
    assert.match(report, /^floor: 90s = P3 90s \(shape gate 90s \+ whole-tree gate 1×0s \+ deep gate 0s\) \+ P4 0s \(2 whole-tree runs × 0s — a rebase attempt that loses the race, then the reconcile fallback\)$/m, "the report shows the floor's value and its arithmetic");
    assert.match(report, /^whole-tree measurement: the host baseline's system-full run — the worst host whole-tree run this invocation$/m, "the whole-tree term is measured this invocation, never a pinned number");
    assert.match(report, /^- P0 host baseline: green in 0s$/m);
    assert.match(report, /^- P1 container probe: green in \d+s$/m);
    assert.match(report, /^- landing candidate \(diagnostic\): skipped — the boundary floor \(90s\) reserves the remaining 60s — the candidate is diagnostic and never eats the boundary's reserve$/m);
    assert.match(report, /^- P2 sessions: 0 ticket sessions started · further tickets not started — the boundary floor \(90s\) holds the rest of the budget$/m);
    assert.match(report, /^- P3\/P4 boundary: no landing$/m);
    assert.match(report, /^## Tickets landed$/m);
    assert.match(report, /^none$/m);
    assert.match(err, /^AFK queue: the landing-candidate phase is skipped — the boundary floor \(90s\) reserves the remaining 60s/m);
  } finally {
    h.cleanup();
  }
});

test("#607 a night that hits the deadline still lands what it validated — the report carries the tickets with their shas, the summary names the phases", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }, { number: 261, title: "b" }] });
    const prompts = [];
    let clock = 1_000_000;
    const run = fakeRun(h, [
      (p) => {
        clock += 61_000;
        h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`);
      },
    ], prompts);
    const { r, out } = await runQ(h, { gh, run, maxMinutes: 1, now: () => clock });
    assert.equal(r.exitCode, 0);
    assert.equal(prompts.length, 1);
    assert.deepEqual(gh.closes.map((c) => c.number), [260]);
    assert.match(out, /landed 1 · skipped 0 · absorbed 0 · failed 0 · 1 ticket session · tickets not started — the AFK_MAX_MINUTES budget expired · stop: AFK_MAX_MINUTES budget reached \(1 min this invocation\)/, "the summary says which phases ran and which were skipped");
    const report = readFileSync(join(h.dir, ".sandcastle", "outbox", "night.md"), "utf8");
    assert.match(report, /^floor: \d+s = P3 \d+s \(shape gate 5s \+ whole-tree gate 1×\d+s \+ deep gate 0s\) \+ P4 \d+s \(2 whole-tree runs × \d+s — a rebase attempt that loses the race, then the reconcile fallback\)$/m);
    assert.match(report, /^- P0 host baseline: green in \d+s$/m);
    assert.match(report, /^- P1 container probe: green in \d+s$/m);
    assert.match(report, /^- landing candidate \(diagnostic\): skipped — afk\/staging does not exist$/m);
    assert.match(report, /^- P2 sessions: 1 ticket session started · further tickets not started — the AFK_MAX_MINUTES budget expired$/m);
    assert.match(report, /^- P3\/P4 boundary: 1 landing \(ff\)$/m);
    const sha = h.git(["rev-parse", "--short=7", "HEAD"]);
    assert.match(report, new RegExp(`^- #260 \`${sha}\` #260: work$`, "m"), "a landed ticket is named with its landing sha");
    assert.match(report, /^## Differential — host@host-macos vs container@container-linux, per step$/m);
    assert.match(report, /^\| step \| host \| container \| reading \|$/m);
    assert.match(report, /^\| suite \| not-run \| pass \| pass-both \|$/m);
    assert.match(report, /^## Waivers applied$/m);
    assert.match(report, /^none$/m);
    assert.match(report, /^stop: AFK_MAX_MINUTES budget reached \(1 min this invocation\)$/m);
  } finally {
    h.cleanup();
  }
});

test("#607 deepGateRequired: the threshold counts landed tickets, pending staging subjects and the session about to run", async () => {
  const h = fixture();
  try {
    const gate = { argv: ["true"], minTickets: 3, timeoutSecs: 5 };
    assert.equal(deepGateRequired({ root: h.dir, branch: BRANCH, gate, landedTickets: new Set() }), false, "nothing landed and nothing pending — the next session cannot cross the threshold");
    assert.equal(deepGateRequired({ root: h.dir, branch: BRANCH, gate, landedTickets: new Set([260, 261]), extraTickets: 1 }), true, "two landed plus the session about to run reaches the threshold");
    assert.equal(deepGateRequired({ root: h.dir, branch: BRANCH, gate, landedTickets: new Set([260, 261]), extraTickets: 0 }), false, "without the +1 the pending session does not count");
    h.commitStaging("#270: pending work");
    assert.equal(deepGateRequired({ root: h.dir, branch: BRANCH, gate, landedTickets: new Set([260]), extraTickets: 1 }), true, "a pending staging subject counts toward the threshold");
    assert.equal(deepGateRequired({ root: h.dir, branch: BRANCH, gate, landedTickets: new Set() }), false, "one pending subject alone stays under the threshold");
    writeDeepRequired(h.dir, { required: "test" });
    assert.equal(deepGateRequired({ root: h.dir, branch: BRANCH, gate, landedTickets: new Set() }), true, "an existing deepRequired marker forces the deep test regardless of the count");
  } finally {
    h.cleanup();
  }
});

test("#418 budget: the drained-queue repair session does not consume the ticket budget", async () => {
  const h = fixture();
  try {
    const orphan = "ee".repeat(20);
    const gh = fakeGh({
      issues: [
        { number: 260, title: "a" },
        { number: 500, title: "AFK cannot merge afk/staging to main — suite", body: `<!-- afk:merge-blocked tip=${orphan} -->\nrepair attempts failed: 0`, labels: ["ready-for-agent"] },
      ],
      blocked: { 500: 1 },
    });
    const prompts = [];
    const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`), () => h.commitStaging("repair: make the staging branch landable")], prompts);
    const { r, out, err } = await runQ(h, { gh, run, maxTickets: 2 });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.summary, { landed: 2, skipped: 0, absorbed: 0, failed: 0 }, "two landings: the one ticket session and the budget-free repair session");
    assert.equal(prompts.length, 2);
    assert.match(prompts[1], /repair session/);
    assert.match(err, /running ONE repair session/);
    assert.match(out, /stop: no unblocked, untried ticket/);
  } finally {
    h.cleanup();
  }
});

test("#418 budget: the absorb session rides outside AFK_MAX_TICKETS — one ticket session still runs after it", async () => {
  const h = fixture();
  try {
    h.commitFixed(BRANCH, "stranded work from an earlier refusal", "staging\\n");
    h.commitFixed("main", "main moved under it", "main\\n");
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }] });
    const prompts = [];
    const run = fakeRun(h, [() => h.absorbResolved(), (p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)], prompts);
    const { r, out } = await runQ(h, { gh, run, maxTickets: 1, suiteGate: greenGate });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 1, failed: 0 }, "the absorb landed the old strand; the single budgeted ticket session landed after it");
    assert.equal(prompts.length, 2, "the absorb session plus one ticket session");
    assert.match(prompts[0], /absorb session/);
    assert.match(out, /stop: AFK_MAX_TICKETS reached \(1 ticket session this invocation\)/);
  } finally {
    h.cleanup();
  }
});


test("#260 closure: fail-soft per issue — one close failing leaves it open, warns, and never fails the invocation", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }, { number: 261, title: "b" }], failClose: [261] });
    const run = fakeRun(h, [() => {
      h.commitStaging("#260: first");
      h.commitStaging("#261: second");
    }]);
    const { r, out, err } = await runQ(h, { gh, run, maxTickets: 1 });
    assert.equal(r.exitCode, 0, "closure failures are fail-soft — the commits already reached the host branch");
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
    assert.match(out, /AFK✔ #260 closed on merge/);
    assert.match(err, /closing #261 failed — it stays open; the push straggler check closes it after the next landing/);
    assert.deepEqual(gh.closes.map((c) => c.number), [260, 261], "both were attempted");
  } finally {
    h.cleanup();
  }
});

test("#260 closure: a tracker state query that fails leaves the issue open with the straggler deferral", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }], failView: [260] });
    const run = fakeRun(h, [() => h.commitStaging("#260: work")]);
    const { r, err } = await runQ(h, { gh, run, maxTickets: 1 });
    assert.equal(r.exitCode, 0, err);
    assert.equal(gh.closes.length, 0, "never close blind");
    assert.match(err, /tracker state for #260 unavailable — leaving it open for the push straggler check/);
  } finally {
    h.cleanup();
  }
});


test("#260 guard: an errored final turn still syncs and closes what landed, then the queue ends normally", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }] });
    const run = fakeRun(h, [() => h.commitStaging("#260: work done before the model died")], [],
      { iterations: [{ sessionId: "s1" }] });
    const { r, err } = await runQ(h, { gh, run, agent: agentSession(ERRORED_SESSION) });
    assert.equal(r.exitCode, 0, "the work landed, so the errored turn is not the invocation's failure");
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
    assert.match(err, /final model turn errored \(model exploded\)/);
    assert.equal(h.rev("main"), h.rev("HEAD"), "the landed work still syncs (the guard is deferred until after the sync)");
    assert.deepEqual(gh.closes.map((c) => c.number), [260], "close-implies-merged holds even for an errored turn");
    assert.notEqual(h.rev(BRANCH), null, "deleteOnSuccess is false on the guard path — the branch survives for diagnosis");
  } finally {
    h.cleanup();
  }
});

test("#260 guard: a healthy session is never flagged (the guard must not break a good run)", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }] });
    const run = fakeRun(h, [() => h.commitStaging("#260: work")]);
    const { r } = await runQ(h, { gh, run, maxTickets: 1, agent: agentSession(HEALTHY_SESSION) });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
  } finally {
    h.cleanup();
  }
});


test("#260 rejected run: run() rejecting after a successful run reconciles the commits and closes the landed ticket", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }] });
    const run = async () => {
      h.commitStaging("#260: the work");
      throw new Error("release failed after a successful run (upstream #1048)");
    };
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, "the commits landed, so the rejection does not end the invocation as a failure");
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
    assert.match(err, /AFK run rejected: release failed/);
    assert.match(err, /landed anyway, so the queue moves on/);
    assert.equal(h.rev("main"), h.rev("HEAD"), "the staging branch's commits were reconciled onto main");
    assert.deepEqual(gh.closes.map((c) => c.number), [260], "the landed work is closed — close-implies-merged");
    assert.notEqual(h.rev(BRANCH), null, "the reconcile path never deletes the branch");
  } finally {
    h.cleanup();
  }
});


test("#564: the launcher's pinned base never leaks into a fixture repo, so an ambient AFKREPORT_BASE cannot no-op the sync", async () => {
  const h = fixture();
  const prev = process.env.AFKREPORT_BASE;
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }] });
    const run = fakeRun(h, [() => h.commitStaging("#260: the work")], []);
    process.env.AFKREPORT_BASE = "0000000000000000000000000000000000000000";
    const { r } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 }, "an unreadable ambient base must not silence the boundary");
    assert.deepEqual(gh.closes.map((c) => c.number), [260], "the landed work is still closed — close-implies-merged");
  } finally {
    if (prev === undefined) delete process.env.AFKREPORT_BASE;
    else process.env.AFKREPORT_BASE = prev;
    h.cleanup();
  }
});


test("#260 pick failure: queue state is unknowable → the invocation stops non-zero with the diagnosis", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [] });
    gh.calls;
    const breaking = async (args) => {
      if (args[0] === "issue" && args[1] === "list") throw new Error("gh: api flake");
      return fakeGh({})(args);
    };
    const run = fakeRun(h, []);
    const { r, err, out } = await runQ(h, { gh: breaking, run });
    assert.equal(r.exitCode, 1);
    assert.match(err, /the pick failed — gh: api flake/);
    assert.match(out, /stop: queue query failed/, "the summary line is a run-end output");
  } finally {
    h.cleanup();
  }
});


test("#260 token hygiene: the gh token rides only the spawned gh's env — never the prompts, never process.env", async () => {
  const h = fixture();
  const TOKEN = "sekret-afk-token";
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }] });
    const prompts = [];
    const run = fakeRun(h, [() => h.commitStaging("#260: work")], prompts);
    const savedToken = process.env.GH_TOKEN;
    delete process.env.GH_TOKEN;
    try {
      const { r, err } = await runQ(h, { gh, run, maxTickets: 1 });
      assert.equal(r.exitCode, 0, err);
      assert.ok(prompts.length > 0, "sessions were spawned");
      assert.ok(prompts.every((p) => !p.includes(TOKEN)), "the token never appears in a prompt");
      assert.equal(process.env.GH_TOKEN, undefined, "the loop never writes the token back to process.env");
    } finally {
      if (savedToken !== undefined) process.env.GH_TOKEN = savedToken;
    }
    const src = readFileSync(join(import.meta.dirname, "..", "src", "afkqueue.mjs"), "utf8");
    assert.match(src, /if \(ghToken\) env\.GH_TOKEN = ghToken;/, "makeGh injects the token into the spawned env object only");
    assert.doesNotMatch(src, /process\.env\.GH_TOKEN =/, "the module must never write the token into process.env");
    const main = readFileSync(join(ROOT, ".sandcastle", "main.mts"), "utf8");
    const captureAt = main.indexOf('const AFK_GH_TOKEN = process.env.GH_TOKEN ?? "";');
    const delAt = main.indexOf("delete process.env.GH_TOKEN;");
    assert.ok(captureAt > -1 && delAt > captureAt,
      "main.mts captures the token BEFORE the ADR-0002 delete (#260) — the host-side gh subprocess rides the captured AFK_GH_TOKEN, never the ambient env");
  } finally {
    h.cleanup();
  }
});


test("#260 prompts: the ticket prompt leads with the generated context, forbids closing, and appends the template body", () => {
  const p = buildTicketPrompt({
    issue: { number: 260, title: "make close imply merged", body: "the spec body", comments: [{ author: "triage", body: "do it small" }, { author: { login: "triage-bot" }, body: "from the tracker" }, { body: "ghost" }] },
    recentCommits: [{ short: "abc1234", subject: "#259: earlier" }],
  });
  assert.match(p, /^## AFK session context \(generated by the launcher — one ticket per session\)/);
  assert.match(p, /\*\*Ticket #260: make close imply merged\*\*/);
  assert.match(p, /the spec body/);
  assert.match(p, /- triage: do it small/);
  assert.match(p, /- triage-bot: from the tracker/, "a gh-shaped author object renders by login, never `[object Object]`");
  assert.match(p, /- comment: ghost/, "a comment with no author renders as `comment`");
  assert.match(p, /- abc1234 #259: earlier/);
  assert.match(p, /You NEVER close the ticket/);
  assert.match(p, /`gh issue close` is forbidden/);
  assert.match(p, /print `AFK✔` NEVER — closure is the launcher's/);
  assert.match(p, /[Cc]ommit on the staging branch with the subject `#<n>: <what changed>`/);
});

test("#260 prompts: the absorb prompt assigns no ticket and carries the merge-or-rebase recipe (#267)", () => {
  const p = buildAbsorbPrompt({ hostBranch: "main", recentCommits: [{ short: "abc1234", subject: "#260: stranded" }] });
  assert.match(p, /## AFK absorb session \(generated by the launcher — no ticket is assigned\)/);
  assert.match(p, /`git merge main`/, "the merge tool");
  assert.match(p, /`git rebase main`/, "or the rebase tool — the staging branch is host-local");
  assert.match(p, /npm test/, "the suite must be green either way");
  assert.match(p, /- abc1234 #260: stranded/);
  assert.match(p, /print no AFK▶\/AFK⏸\/AFK✘ markers/);
  assert.match(p, /never rewrite or force anything on the host branch/);
});

test("#267 prompts: the repair prompt carries the absorb recipe aimed at the refusal (or the tracked bug) and pins the one-attempt budget", () => {
  const p = buildRepairPrompt({ refusalKind: "suite", recentCommits: [] });
  assert.match(p, /repairs the previous boundary's sync refusal \(classified reason: suite\)/);
  assert.match(p, /one repair attempt this invocation/);
  assert.match(p, /`git merge main`/);
  const q = buildRepairPrompt({ bugNumber: 420, recentCommits: [] });
  assert.match(q, /repairs merge-blocked bug #420/);
  assert.match(q, /never comment on or close it yourself/);
});


test("#260 landedIssueNumbers: whole-number subjects only (#182's class), capped, missing-log safe", () => {
  const h = fixture();
  try {
    h.commitMain("#12: real");
    h.commitMain("#12x: not a number");
    h.commitMain("plain");
    h.commitMain("#34: also real");
    assert.deepEqual([...landedIssueNumbers(h.dir)].sort((a, b) => a - b), [12, 34]);
    assert.deepEqual([...landedIssueNumbers(join(h.dir, "nope"))], [], "an unreadable repo yields an empty set, never a throw");
  } finally {
    h.cleanup();
  }
});


test("#356 outbox: the agent's note is posted as the ticket comment and the entry is consumed", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "the work" }] });
    const prompts = [];
    const run = fakeRun(h, [
      () => {
        writeNote(h, 260, "**What was done** — the change.\n\n**How to verify** — `npm test`.\n");
        h.commitStaging("#260: the ticket work");
      },
    ], prompts);
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(gh.comments, [{ number: 260, body: "**What was done** — the change.\n\n**How to verify** — `npm test`." }]);
    assert.equal(existsSync(noteAt(h, 260)), false, "a posted note is consumed — it never lingers to post twice");
    assert.match(prompts[0], /\/home\/agent\/outbox\/<n>\.md/, "the prompt names the outbox path the note is written to");
    assert.match(prompts[0], /`gh` has no credential inside this sandbox/, "and says why gh is unusable there");
  } finally {
    h.cleanup();
  }
});

test("#356 outbox: a blocked session's note still reaches the tracker — the skip path posts it without a sync or a close", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 300, title: "needs a human decision" }] });
    const run = fakeRun(h, [() => writeNote(h, 300, "Blocked: needs an owner decision on the custody model.")], []);
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 0, skipped: 1, absorbed: 0, failed: 0 });
    assert.deepEqual(gh.comments, [{ number: 300, body: "Blocked: needs an owner decision on the custody model." }], "the blocked explanation is the one signal a stranded agent had lost");
    assert.equal(gh.closes.length, 0, "posting the note never closes the ticket");
    assert.equal(h.rev("main"), h.rev("HEAD"), "main never moved");
  } finally {
    h.cleanup();
  }
});

test("#356 outbox: no note means no comment, and a gh failure keeps the note for the next pick", async () => {
  const h = fixture();
  try {
    const quiet = fakeGh({ issues: [{ number: 260, title: "silent agent" }] });
    const silent = fakeRun(h, [() => h.commitStaging("#260: work without a note")], []);
    const first = await runQ(h, { gh: quiet, run: silent });
    assert.equal(first.r.exitCode, 0, first.err);
    assert.deepEqual(quiet.comments, [], "an absent note posts nothing — never an empty comment");

    const failing = fakeGh({ issues: [{ number: 261, title: "lost the comment" }], failComment: [261] });
    const run = fakeRun(h, [
      () => {
        writeNote(h, 261, "the evidence");
        h.commitStaging("#261: work with a failing comment call");
      },
    ], []);
    const second = await runQ(h, { gh: failing, run });
    assert.equal(second.r.exitCode, 0, second.err);
    assert.match(second.err, /posting the agent's note for #261 failed/);
    assert.equal(readFileSync(noteAt(h, 261), "utf8"), "the evidence", "a failed post leaves the note in place — the evidence is never silently dropped");
  } finally {
    h.cleanup();
  }
});

test("#356 outbox: a stale note from an earlier session is cleared before the run, so only the current note posts", async () => {
  const h = fixture();
  try {
    writeNote(h, 260, "STALE — an earlier session's note");
    const gh = fakeGh({ issues: [{ number: 260, title: "fresh session" }] });
    const run = fakeRun(h, [
      () => {
        writeNote(h, 260, "fresh note");
        h.commitStaging("#260: the ticket work");
      },
    ], []);
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(gh.comments.map((c) => c.body), ["fresh note"]);
  } finally {
    h.cleanup();
  }
});

test("#356 outbox: the ticket prompt and the queue-loop rules carry the same note contract, and no longer order a gh comment", () => {
  const p = buildTicketPrompt({ issue: { number: 356, title: "the comment is back", body: "b" } });
  assert.match(p, /write the what-was-done\/how-to-verify note to `\/home\/agent\/outbox\/<n>\.md`/);
  assert.doesNotMatch(p, /gh issue comment <n>/, "the prompt must not order a call the sandbox cannot make");
  assert.doesNotMatch(p, /gh issue view/, "nor a read the sandbox cannot make");
  const template = readFileSync(join(ROOT, ".sandcastle", "prompt.md"), "utf8");
  assert.match(template, /\/home\/agent\/outbox\/<number>\.md/);
  assert.doesNotMatch(template, /gh issue comment <number>/, "the appended template body carries the same contract");
  assert.doesNotMatch(template, /gh issue view/, "the mid-run re-read is gone from the template too");
  assert.match(template, /Never run `gh` inside the sandbox/, "the template names the constraint explicitly");
});

test("#356 wiring: main.mts mounts the outbox and the queue loop owns the posting", () => {
  const main = readFileSync(join(ROOT, ".sandcastle", "main.mts"), "utf8");
  assert.match(main, /hostPath: "\.sandcastle\/outbox", sandboxPath: "\/home\/agent\/outbox"/, "the outbox is a rw bind mount");
  const queue = readFileSync(join(import.meta.dirname, "..", "src", "afkqueue.mjs"), "utf8");
  assert.match(queue, /ghToken: AFK_GH_TOKEN|ghToken = ""/, "the host-side token remains the only credential");
  assert.match(queue, /await gh\(\[\"issue\", \"comment\", String\(number\), \"--body\", note\]\)/, "the launcher posts the note host-side");
});

const promptTicket = (p) => p.match(/\*\*Ticket #(\d+):/)[1];

test("#671 a retried session's prompt carries what the previous attempt was doing — the watchdog's kill and the last tool call", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 671, title: "the ten-landing sweep" }] });
    const prompts = [];
    const run = async ({ prompt, logging }) => {
      prompts.push(prompt);
      if (prompts.length === 1) {
        assert.equal(logging?.type, "file", "the launcher asks the library for the run log so it can read the stream's tool calls");
        assert.match(logging.path, /\.sandcastle\/logs\/afk-staging\.log$/, "and the path is the one the human log already names");
        logging.onAgentStreamEvent({ type: "toolCall", name: "read", formattedArgs: "FILE.txt" });
        logging.onAgentStreamEvent({ type: "toolCall", name: "bash", formattedArgs: `npm run verify -- --all ${"x".repeat(400)}` });
        logging.onAgentStreamEvent({ type: "text", message: "prose after the call never displaces it" });
        throw new Error("Agent idle for 600 seconds — no output received");
      }
      h.commitStaging("#671: the work, with the sweep in the background");
      return { iterations: [{ sessionId: "s1" }] };
    };
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    assert.equal(prompts.length, 2, "the rejection bought exactly one retry");
    const retry = prompts[1];
    assert.match(retry, /The previous attempt on #671 died before it finished \(attempt 1 of 3, /);
    assert.match(retry, /Agent idle for 600 seconds/);
    assert.match(retry, /silence watchdog/, "the note names the watchdog — a crash would read the same otherwise");
    assert.match(retry, /not a failure of the work/);
    assert.match(retry, /bash\(npm run verify -- --all x+…\)/, "the last tool call and a bounded slice of its arguments reach the retry");
    assert.doesNotMatch(retry, /read\(FILE\.txt\)/, "the last call wins, not the first");
    assert.ok(!retry.includes("x".repeat(200)), "a 4 KB command is capped, never pasted whole into the prompt");
    assert.match(retry, /#670/, "the retried session is pointed at the rule that should have bound the command");
    assert.doesNotMatch(prompts[0], /previous attempt/, "the first attempt has no death notice to read");
  } finally {
    h.cleanup();
  }
});

test("#671 the note is cleared by the retry's own landing — the next ticket's prompt carries no death notice", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 671, title: "first" }, { number: 672, title: "second" }] });
    const prompts = [];
    const run = async ({ prompt }) => {
      prompts.push(prompt);
      if (prompts.length === 1) throw new Error("Agent idle for 600 seconds — no output received");
      h.commitStaging(`#${promptTicket(prompt)}: the ticket work`);
      return { iterations: [{ sessionId: "s1" }] };
    };
    const { r, err } = await runQ(h, { gh, run, maxTickets: 2 });
    assert.equal(r.exitCode, 0, err);
    assert.equal(prompts.length, 3, "671, its retry, then 672");
    assert.match(prompts[1], /previous attempt on #671/);
    assert.doesNotMatch(prompts[2], /previous attempt/);
    assert.doesNotMatch(prompts[2], /silence watchdog/);
  } finally {
    h.cleanup();
  }
});

test("#671 a skipped retry clears the note — a fresh ticket never inherits the last one's death", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 671, title: "first" }, { number: 672, title: "second" }] });
    const prompts = [];
    const run = async ({ prompt }) => {
      prompts.push(prompt);
      if (prompts.length === 1) throw new Error("Agent idle for 600 seconds — no output received");
      if (prompts.length === 2) return { iterations: [{ sessionId: "s1" }] };
      h.commitStaging(`#${promptTicket(prompt)}: the ticket work`);
      return { iterations: [{ sessionId: "s1" }] };
    };
    const { r, err } = await runQ(h, { gh, run, maxTickets: 2 });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 1, skipped: 1, absorbed: 0, failed: 0 });
    assert.equal(prompts.length, 3);
    assert.match(prompts[1], /previous attempt on #671/);
    assert.doesNotMatch(prompts[2], /previous attempt/);
  } finally {
    h.cleanup();
  }
});

test("#671 an exhausted retry budget clears the note — the ticket is left to the human, not the next prompt", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 671, title: "first" }, { number: 672, title: "second" }] });
    const prompts = [];
    const run = async ({ prompt }) => {
      prompts.push(prompt);
      if (prompts.length <= 2) throw new Error("Agent idle for 600 seconds — no output received");
      h.commitStaging(`#${promptTicket(prompt)}: the ticket work`);
      return { iterations: [{ sessionId: "s1" }] };
    };
    const { r, err } = await runQ(h, { gh, run, maxTickets: 2, sessionRetries: 1 });
    assert.equal(r.exitCode, 0, err);
    assert.match(err, /retrying the same ticket \(attempt 2 of 2\)/);
    assert.match(err, /it stays open; the queue moves on/, "the budget is spent after one retry");
    assert.equal(prompts.length, 3);
    assert.match(prompts[1], /previous attempt on #671 died before it finished \(attempt 1 of 2/);
    assert.doesNotMatch(prompts[2], /previous attempt/);
  } finally {
    h.cleanup();
  }
});

test("#671 the repair prompt can carry the kill too, and ignores a note that belongs to another ticket", () => {
  const note = {
    ticket: 655,
    attempt: 1,
    attempts: 3,
    at: "2026-11-14T18:43:00Z",
    message: "run rejected: Agent idle for 600 seconds — no output received.",
    tool: { name: "bash", args: "npm run verify -- --all" },
  };
  const repair = buildRepairPrompt({ previousAttempt: note });
  assert.match(repair, /previous attempt on #655 died before it finished/);
  assert.match(repair, /silence watchdog/);
  assert.match(repair, /bash\(npm run verify -- --all\)/);
  assert.match(repair, /make the staging branch a fast-forward of main/, "the repair instruction itself is unchanged");
  assert.doesNotMatch(buildRepairPrompt({}), /previous attempt/, "no note, no block");
  assert.doesNotMatch(
    buildTicketPrompt({ issue: { number: 700, title: "another ticket", body: "b" }, previousAttempt: note }),
    /previous attempt/,
    "a note about a different ticket never leaks into this ticket's prompt",
  );
});

test("#483 a rejected session with nothing on staging retries the ticket, then trips the no-progress breaker", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 483, title: "a" }] });
    const run = async () => {
      throw new Error("session exploded");
    };
    const { r, out, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 1);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 }, "the cleanup path counts the rejection as failed");
    assert.match(err, /AFK run rejected: session exploded/);
    assert.match(err, /retrying the same ticket \(attempt 2 of 3\)/);
    assert.match(out, /stop: 3 sessions in a row made no progress/);
    assert.doesNotMatch(err, /merge-blocked bug/, "nothing is stranded, so nothing is filed");
  } finally {
    h.cleanup();
  }
});

test("#561 a rejected run whose cleanup boundary the gate refuses files the merge-blocked bug with the gate's kind, the rejection kept as the trigger", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "the work" }] });
    const run = async () => {
      h.commitStaging("#260: the work");
      throw new Error("Agent idle for 600 seconds — no output received");
    };
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: redGate });
    assert.equal(r.exitCode, 1, "a rejected run whose cleanup refused still ends the invocation non-zero");
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.match(err, /AFK run rejected: Agent idle for 600 seconds/);
    assert.match(out, /stop: sync refused \(suite\) — the failed session's committed work could not land/);
    assert.match(out, /stranded 1 · bug #400 filed/, "the exit hook files the merge-blocked bug — never a silent strand");
    assert.equal(gh.creates.length, 1, "exactly one merge-blocked bug");
    assert.match(gh.creates[0].title, /AFK cannot merge afk\/staging to main — suite/, "the title names the gate, not unknown");
    assert.ok(gh.creates[0].labels.includes("ready-for-agent"), "a suite red is agent-actionable");
    assert.match(gh.creates[0].body, /classified reason: suite/);
    assert.doesNotMatch(gh.creates[0].body, /classified reason: unknown/, "the gate kind replaces the unknown classification");
    assert.match(gh.creates[0].body, /trigger: run rejected: Agent idle for 600 seconds/, "the rejection stays readable as the trigger");
    assert.notEqual(h.rev(BRANCH), null, "the commits stay on staging for the next invocation");
  } finally {
    h.cleanup();
  }
});

test("#483 an errored final turn over an empty staging branch fails through the cleanup path, never a refusal", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 483, title: "a" }] });
    const run = fakeRun(h, [() => {}], [], { iterations: [{ sessionId: "s1" }] });
    const { r, err } = await runQ(h, { gh, run, agent: agentSession(ERRORED_SESSION) });
    assert.equal(r.exitCode, 1);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.match(err, /final model turn errored \(model exploded\)/);
    assert.doesNotMatch(err, /refused/, "an empty boundary is nothing-to-sync, never a refusal");
  } finally {
    h.cleanup();
  }
});

test("#483 drained-queue repair: a tracker query failure ends the sweep quietly and the invocation still ends normally", async () => {
  const h = fixture();
  try {
    let listCalls = 0;
    const flaky = async (args) => {
      if (args[0] === "issue" && args[1] === "list" && ++listCalls > 3) throw new Error("gh: flake");
      return fakeGh({ issues: [{ number: 260, title: "a" }] })(args);
    };
    const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)]);
    const { r, out, err } = await runQ(h, { gh: flaky, run });
    assert.equal(r.exitCode, 0);
    assert.match(err, /could not query the tracker \(gh: flake\) — the invocation ends normally/);
    assert.match(out, /stop: no unblocked, untried ticket/);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
  } finally {
    h.cleanup();
  }
});

test("#483 startup reconcile: a failing merge-blocked sweep is diagnosed and does not abort the invocation", async () => {
  const h = fixture();
  try {
    let listCalls = 0;
    const failing = async (args) => {
      if (args[0] === "issue" && args[1] === "list" && ++listCalls === 1) throw new Error("gh: startup flake");
      return fakeGh({ issues: [{ number: 484, title: "a" }] })(args);
    };
    const run = fakeRun(h, [(p) => h.commitStaging("#484: work")]);
    const { r, err, out } = await runQ(h, { gh: failing, run });
    assert.equal(r.exitCode, 0, "the sweep failure does not abort the invocation");
    assert.match(err, /the merge-blocked sweep could not query the tracker \(gh: startup flake\) — it retries pre-pick and at the next startup/);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
    assert.match(out, /stop: no unblocked, untried ticket/);
  } finally {
    h.cleanup();
  }
});

test("#483 startup reconcile: a stale, fully-merged staging branch is cleaned with a message before the pick", async () => {
  const h = fixture();
  try {
    h.commitStaging("#483: synced long ago");
    h.git(["merge", "--ff-only", BRANCH]);
    const gh = fakeGh({ issues: [{ number: 484, title: "a" }] });
    const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)]);
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0);
    assert.match(err, /a stale staging branch \(already merged into main\) was removed/);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
  } finally {
    h.cleanup();
  }
});

test("#483 startup reconcile: a crashed startup sync (the refusal print itself explodes) is treated as a refusal and absorbed", async () => {
  const h = fixture();
  try {
    h.commitFixed(BRANCH, "#483: last invocation's refused work", "staging\n");
    h.commitFixed("main", "main moved after the refusal", "main\n");
    const gh = fakeGh({ issues: [{ number: 484, title: "a" }] });
    const prompts = [];
    const run = fakeRun(h, [
      () => h.absorbResolved(),
      (p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`),
    ], prompts);
    const chunks = [];
    const errC = {
      stream: {
        write: (s) => {
          if (String(s).startsWith("==> The AFK run's end-of-run sync refused")) throw new Error("stdout exploded");
          chunks.push(s);
        },
      },
      text: () => chunks.join(""),
    };
    const { r, err } = await runQ(h, { gh, run, errC });
    assert.equal(r.exitCode, 0, err);
    assert.match(err, /the startup boundary sync crashed \(stdout exploded\) — treating it as a refusal; the exit hook files the merge-blocked bug/);
    assert.match(prompts[0], /absorb session/, "the crash is treated as a refusal, so the first session absorbs");
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 1, failed: 0 });
  } finally {
    h.cleanup();
  }
});

test("#483 final-turn guard: garbage session lines, a session with no assistant turns, and a crashing session reader never flag the run", async () => {
  const h = fixture();
  try {
    const garbageAfterAssistant = [
      JSON.stringify({ type: "message", message: { role: "assistant", stopReason: "stopTool" } }),
      JSON.stringify({ type: "message", message: { role: "user", content: "hi" } }),
      "not json at all",
    ].join("\n") + "\n";
    const gh = fakeGh({ issues: [{ number: 483, title: "a" }] });
    const run = fakeRun(h, [(p) => h.commitStaging("#483: work")]);
    const { r } = await runQ(h, { gh, run, maxTickets: 1, agent: agentSession(garbageAfterAssistant) });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 }, "unparseable trailing lines are skipped, not errors");

    const noAssistant = `${JSON.stringify({ type: "message", message: { role: "user", content: "hi" } })}\n`;
    const gh2 = fakeGh({ issues: [{ number: 484, title: "a" }] });
    const run2 = fakeRun(h, [(p) => h.commitStaging("#484: work")]);
    const { r: r2 } = await runQ(h, { gh: gh2, run: run2, maxTickets: 1, agent: agentSession(noAssistant) });
    assert.equal(r2.exitCode, 0);
    assert.deepEqual(r2.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 }, "no assistant turn at all degrades to healthy");

    const throwing = { sessionStorage: { readHostSession: async () => { throw new Error("reader exploded"); } } };
    const gh3 = fakeGh({ issues: [{ number: 485, title: "a" }] });
    const run3 = fakeRun(h, [(p) => h.commitStaging("#485: work")]);
    const { r: r3 } = await runQ(h, { gh: gh3, run: run3, maxTickets: 1, agent: throwing });
    assert.equal(r3.exitCode, 0);
    assert.deepEqual(r3.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 }, "a crashing session reader degrades to healthy");
  } finally {
    h.cleanup();
  }
});

test("#483 exit funnel: a tracker failure filing the merge-blocked bug leaves the refusal record as the floor", async () => {
  const h = fixture();
  try {
    h.commitFixed(BRANCH, "#483: last invocation's refused work", "staging\n");
    h.commitFixed("main", "main moved after the refusal", "main\n");
    const gh = async (args) => {
      if (args[0] === "issue" && args[1] === "list") throw new Error("gh: list down");
      return fakeGh({})(args);
    };
    const run = async () => {
      throw new Error("session exploded");
    };
    const { r, out, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 1);
    assert.match(err, /the merge-blocked bug could not be filed — gh failed \(gh: list down\)/);
    assert.match(out, /bug blocked/, "the summary piece reports the filing as blocked");
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.notEqual(h.rev(BRANCH), null, "the commits stay stranded for the next invocation");
  } finally {
    h.cleanup();
  }
});

test("#483 sweep: a merge-blocked bug whose recorded refs are all closed and whose staging is gone closes at startup", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({
      issues: [{ number: 500, title: "AFK cannot merge afk/staging to main — suite", body: `<!-- afk:merge-blocked tip=${"cd".repeat(20)} -->\nrefs: #481, #482\nrepair attempts failed: 1`, labels: ["ready-for-human"] }],
      states: { 481: "CLOSED", 482: "CLOSED" },
      blocked: { 500: 1 },
    });
    const prompts = [];
    const run = fakeRun(h, [], prompts);
    const { r } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0);
    const close = gh.closes.find((c) => c.number === 500);
    assert.ok(close, "the drained-refs closer fired at the startup sweep");
    assert.match(close.comment, /every recorded ticket ref \(#481, #482\) is closed/);
    assert.match(close.comment, /patch-equivalent/);
    assert.equal(prompts.length, 0, "no session ran — the sweep alone settled it");
  } finally {
    h.cleanup();
  }
});

test("#483 sweep: a merged-tip bug whose close fails stays open and is diagnosed at both sweeps", async () => {
  const h = fixture();
  try {
    const tip = h.commitStaging("#483: landed work");
    h.git(["merge", "--ff-only", BRANCH]);
    const gh = fakeGh({
      issues: [{ number: 500, title: "AFK cannot merge afk/staging to main — suite", body: `<!-- afk:merge-blocked tip=${tip} -->\nrefs: #300\nrepair attempts failed: 0`, labels: ["ready-for-human"] }],
      failClose: [500],
      blocked: { 500: 1 },
    });
    const run = fakeRun(h, []);
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0);
    const failures = err.match(/closing the merge-blocked bug #500 failed — gh: simulated close failure; it stays open and retries at the next startup\/pre-pick/g) ?? [];
    assert.ok(failures.length >= 1, "the close failure is diagnosed");
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 0 });
  } finally {
    h.cleanup();
  }
});

test("#483 exit funnel: a failing comment on the existing merge-blocked bug is diagnosed and reported blocked", async () => {
  const h = fixture();
  try {
    h.commitFixed(BRANCH, "#483: last invocation's refused work", "staging\n");
    h.commitFixed("main", "main moved after the refusal", "main\n");
    const gh = fakeGh({
      issues: [{ number: 500, title: "AFK cannot merge afk/staging to main — non-ff", body: `<!-- afk:merge-blocked tip=${h.rev(BRANCH)} -->\nrepair attempts failed: 0`, labels: ["ready-for-human"] }],
      failComment: [500],
    });
    const run = async () => {
      throw new Error("absorb session exploded");
    };
    const { r, out, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 1);
    assert.match(err, /filing the merge-blocked bug failed — gh: simulated comment failure; the refusal record and the guide remain the floor/);
    assert.match(out, /bug #500 blocked/, "the known bug number survives the failed update");
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
  } finally {
    h.cleanup();
  }
});

test("#483 sweep: a drained-refs close that fails is diagnosed and the bug stays open", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({
      issues: [{ number: 500, title: "AFK cannot merge afk/staging to main — suite", body: `<!-- afk:merge-blocked tip=${"cd".repeat(20)} -->\nrefs: #481, #482\nrepair attempts failed: 1`, labels: ["ready-for-human"] }],
      states: { 481: "CLOSED", 482: "CLOSED" },
      failClose: [500],
      blocked: { 500: 1 },
    });
    const run = fakeRun(h, [], []);
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0);
    assert.match(err, /closing the merge-blocked bug #500 failed — gh: simulated close failure; it stays open and retries at the next startup\/pre-pick/);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 0 });
  } finally {
    h.cleanup();
  }
});

test("#484 hoist: the landed-subjects git fact spawns once per invocation, not once per pick (spawns counted, not timed)", async () => {
  const h = fixture();
  try {
    const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    const shimDir = mkdtempSync(join(tmpdir(), "afkqueue-gitshim-"));
    const spawnLog = join(shimDir, "spawns.log");
    writeFileSync(
      join(shimDir, "git"),
      ["#!/bin/sh", `printf '%s\\n' "$*" >> ${JSON.stringify(spawnLog)}`, `exec ${JSON.stringify(realGit)} "$@"`, ""].join("\n"),
    );
    chmodSync(join(shimDir, "git"), 0o755);
    const prevPath = process.env.PATH;
    process.env.PATH = `${shimDir}:${prevPath}`;
    try {
      const gh = fakeGh({ issues: [{ number: 260, title: "a" }, { number: 261, title: "b" }] });
      const prompts = [];
      const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)], prompts);
      const { r, err } = await runQ(h, { gh, run });
      assert.equal(r.exitCode, 0, err);
      assert.equal(prompts.length, 2, "two ticket sessions ran, so the pick ran three times");
      assert.deepEqual(gh.closes.map((c) => c.number), [260, 261], "the invocation's own landings still close and never re-pick");
      const landedReads = readFileSync(spawnLog, "utf8").split("\n").filter((l) => /^log --format=%s -n\d+ HEAD$/.test(l));
      assert.equal(landedReads.length, 1, `the landed-subjects fact is one subprocess per invocation, not one per pick (got ${landedReads.length})`);
    } finally {
      process.env.PATH = prevPath;
      rmSync(shimDir, { recursive: true, force: true });
    }
  } finally {
    h.cleanup();
  }
});

function capturingRun({ handler = null, rejected = null } = {}) {
  const captured = [];
  const run = async (opts) => {
    captured.push(opts);
    if (handler) handler(opts);
    if (rejected) throw rejected;
    return { iterations: [{ sessionId: "s1" }] };
  };
  run.captured = captured;
  return run;
}

const writeStatus = (h, body) => writeFileSync(join(h.dir, ".sandcastle", "outbox", "setup-status.txt"), body);
const statusAt = (h) => join(h.dir, ".sandcastle", "outbox", "setup-status.txt");

test("#508 setup: runQueue forwards the sandbox setup hook into run(), the command is bounded and always exits 0, and a caller-supplied hooks wins", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 508, title: "t" }] });
    const run = capturingRun({ handler: () => h.commitStaging("#508: work") });
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    const hook = run.captured[0].hooks?.sandbox?.onSandboxReady?.[0];
    assert.equal(typeof hook?.command, "string", "hooks.sandbox.onSandboxReady[0].command is forwarded — presence alone is not enough");
    const cmd = hook.command;
    assert.ok(!cmd.includes("\n"), "the hook command is one line — every line of it is echoed into the raw run log (#524) and a multi-line command dumps the whole script there");
    assert.match(cmd, /^bash afk-run\/src\/sandbox-setup\.sh/, "the command invokes the tracked script the worktree carries — #524 moved the body out of the hook definition");
    assert.match(cmd, /\|\| true$/, "a missing or failing script must not abort setup — the worst case is the AFK setup status-unavailable line, never a dead session");
    const script = readFileSync(resolve(ROOT, "afk-run", "src", "sandbox-setup.sh"), "utf8");
    assert.match(script, /npm ci --no-audit --no-fund --loglevel=error --fetch-retries=3/, "the install command itself");
    const inner = script.match(/timeout (\d+) npm ci/);
    assert.ok(inner, "the install runs under an inner timeout bound");
    assert.match(script, /\/home\/agent\/outbox\/setup-status\.txt/, "the status file path is the outbox mount");
    assert.match(script.trimEnd(), /exit 0$/, "the wrapper's terminal exit is 0 — fail-soft, never aborting setup");
    assert.ok(Number(inner[1]) * 1000 < hook.timeoutMs, "the inner bound must fire strictly before the outer timeoutMs, or no marker is ever written");

    const custom = { sandbox: { onSandboxReady: [{ command: "true", timeoutMs: 1 }] } };
    const run2 = capturingRun({ handler: () => h.commitStaging("#508: work") });
    await runQ(h, { gh: fakeGh({ issues: [{ number: 509, title: "t" }] }), run: run2, hooks: custom });
    assert.equal(run2.captured[0].hooks, custom, "a caller-supplied hooks wins over the default");
  } finally {
    h.cleanup();
  }
});

test("#508 setup: a successful install's marker surfaces as exactly one AFK setup line and is consumed", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 508, title: "t" }] });
    const run = capturingRun({ handler: () => {
      writeStatus(h, "ok in 62s\n");
      h.commitStaging("#508: work");
    } });
    const { out } = await runQ(h, { gh, run });
    assert.equal((out.match(/AFK setup: ok in 62s/g) ?? []).length, 1, "the log carries the line exactly once");
    assert.ok(!existsSync(statusAt(h)), "the marker is gone after reading");
  } finally {
    h.cleanup();
  }
});

test("#508 setup: an install failure and the inner timeout surface their named lines", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 508, title: "t" }] });
    const run = capturingRun({ handler: () => {
      writeStatus(h, "failed after 41s: npm error code ENOTFOUND\n");
      h.commitStaging("#508: work");
    } });
    const { out } = await runQ(h, { gh, run });
    assert.match(out, /AFK setup: failed after 41s: npm error code ENOTFOUND\n/);

    const run2 = capturingRun({ handler: () => {
      writeStatus(h, "failed after 240s: install timed out\n");
      h.commitStaging("#508: work");
    } });
    const second = await runQ(h, { gh: fakeGh({ issues: [{ number: 509, title: "t" }] }), run: run2 });
    assert.match(second.out, /AFK setup: failed after 240s: install timed out\n/, "exit code 124 reads as the inner timeout, not a generic failure");
  } finally {
    h.cleanup();
  }
});

test("#508 setup: no marker is an explicit status-unavailable line, never silence", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 508, title: "t" }] });
    const run = capturingRun({ handler: () => h.commitStaging("#508: work") });
    const { out } = await runQ(h, { gh, run });
    assert.match(out, /AFK setup: status unavailable — the sandbox recorded no install outcome\n/);
  } finally {
    h.cleanup();
  }
});

test("#508 setup: a stale marker from a prior session is removed before the run and never reported as this session's", async () => {
  const h = fixture();
  try {
    mkdirSync(join(h.dir, ".sandcastle", "outbox"), { recursive: true });
    writeStatus(h, "ok in 1s\n");
    const gh = fakeGh({ issues: [{ number: 508, title: "t" }] });
    const run = capturingRun({ handler: () => h.commitStaging("#508: work") });
    const { out } = await runQ(h, { gh, run });
    assert.doesNotMatch(out, /ok in 1s/, "the previous session's line is gone");
    assert.match(out, /AFK setup: status unavailable/, "this session wrote nothing, so the report says so");
  } finally {
    h.cleanup();
  }
});

test("#508 setup: a rejected run() still surfaces the marker, and the marker is one sanitized line", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 508, title: "t" }] });
    const run = capturingRun({
      handler: () => {
        writeStatus(h, "failed after 41s: npm error network\n");
      },
      rejected: new Error("sandbox exploded"),
    });
    const { r, out } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 1, "a rejected run still fails the invocation");
    assert.match(out, /AFK setup: failed after 41s: npm error network\n/, "a run() rejection must not swallow the marker");

    const run2 = capturingRun({ handler: () => {
      writeStatus(h, "ok in \u000762s\nsecond line\n");
      h.commitStaging("#508: work");
    } });
    const second = await runQ(h, { gh: fakeGh({ issues: [{ number: 509, title: "t" }] }), run: run2 });
    assert.match(second.out, /AFK setup: ok in 62s\n/, "first line only, control characters stripped");
    assert.doesNotMatch(second.out, /second line/);

    const run3 = capturingRun({ handler: () => {
      writeStatus(h, `${"x".repeat(300)}\n`);
      h.commitStaging("#508: work");
    } });
    const third = await runQ(h, { gh: fakeGh({ issues: [{ number: 510, title: "t" }] }), run: run3 });
    const reported = third.out.split("\n").find((l) => l.startsWith("AFK setup: "));
    assert.ok(reported.length <= "AFK setup: ".length + 200, "the reported line is length-capped");
  } finally {
    h.cleanup();
  }
});

test("#508 setup: the session rules tell the agent where the provisioning outcome lives", () => {
  const p = buildTicketPrompt({ issue: { number: 508, title: "t", body: "b" } });
  assert.match(p, /read `\/home\/agent\/outbox\/setup-status\.txt` for the provisioning outcome/);
  assert.match(p, /a missing dependency tree is the environment, not your commit/);
});

test("#542 ticket close persists the deepRequired marker once the run's distinct landed tickets reach the threshold", async () => {
  const h = fixture();
  try {
    for (const n of [101, 102, 103, 104]) commitLandedTicket(h, n);
    const gh = fakeGh({ issues: [{ number: 260, title: "the crossing ticket" }] });
    const prompts = [];
    const run = fakeRun(h, [() => h.commitStaging("#260: the crossing work")], prompts);
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
    assert.deepEqual(gh.closes.map((c) => c.number), [260]);
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "deepRequired"), "utf8"));
    assert.equal(rec.landed, 5, "the marker records the post-close landed count — five distinct tickets");
    assert.equal(rec.minTickets, 5);
    assert.match(rec.requiredAt, /^\d{4}-\d{2}-\d{2}T/);
  } finally {
    h.cleanup();
  }
});

test("#542 four distinct landed tickets after a landing persist no deepRequired marker — the threshold is not met", async () => {
  const h = fixture();
  try {
    for (const n of [101, 102, 103]) commitLandedTicket(h, n);
    const gh = fakeGh({ issues: [{ number: 260, title: "the fourth ticket" }] });
    const prompts = [];
    const run = fakeRun(h, [() => h.commitStaging("#260: the fourth ticket's work")], prompts);
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
    let threw = false;
    try {
      readFileSync(join(h.dir, ".sandcastle", "deepRequired"));
    } catch {
      threw = true;
    }
    assert.ok(threw, "no marker below the threshold");
  } finally {
    h.cleanup();
  }
});

test("#542 a red deep gate at the boundary refuses the landing: the run is not successful, the ticket stays open, and the refusal spends its repair session", async () => {
  const h = fixture();
  try {
    for (const n of [101, 102, 103, 104]) commitLandedTicket(h, n);
    const gh = fakeGh({ issues: [{ number: 260, title: "the crossing ticket" }] });
    const prompts = [];
    const run = fakeRun(h, [() => h.commitStaging("#260: the crossing work"), () => {}], prompts);
    const { r, out, err } = await runQ(h, { gh, run, deepGate: { argv: ["sh", "-c", "echo deep-explosion >&2; exit 7"], minTickets: 5, timeoutSecs: 5 } });
    assert.equal(r.exitCode, 1, `the run ends failed: out=${out} err=${err}`);
    assert.equal(r.summary.failed >= 1, true, "the refusal is a failure, not a success declaration");
    assert.deepEqual(gh.closes.map((c) => c.number), [], "nothing landed — the crossing ticket stays open");
    assert.equal(prompts.length, 2, "the ticket session ran, then the refusal's one repair session");
    assert.match(prompts[1], /classified reason: deep/, "the repair row names the deep gate as the refusal's reason");
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "deepRequired"), "utf8"));
    assert.equal(rec.landed, 5, "the failed gate leaves the marker set");
    const bug = gh.creates.find((c) => /merge/i.test(c.title ?? ""));
    assert.ok(bug, "the stranded commits file the merge-blocked bug");
    assert.ok((bug.labels ?? []).includes("ready-for-agent"), "the deep refusal's bug is ready-for-agent — the next session repairs it");
  } finally {
    h.cleanup();
  }
});

test("#579 a ticket session that fails once is retried and the queue keeps landing", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 500, title: "a" }, { number: 501, title: "b" }] });
    const prompts = [];
    let call = 0;
    const run = async ({ prompt }) => {
      prompts.push(prompt);
      call++;
      if (call === 1) throw new Error("docker release failed (upstream #1048)");
      if (call === 2) h.commitStaging("#500: work");
      if (call === 3) h.commitStaging("#501: work");
      return { iterations: [{ sessionId: `s${call}` }] };
    };
    const { r, err } = await runQ(h, { gh, run, sessionRetries: 2 });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 2, skipped: 0, absorbed: 0, failed: 0 }, "a retried ticket lands and the next one lands too");
    assert.match(err, /AFK run rejected: docker release failed/);
    assert.match(err, /retrying the same ticket \(attempt 2 of 3\)/);
    assert.equal(prompts.length, 3);
    assert.match(prompts[1], /Ticket #500/, "the retry re-serves the same ticket, not the next one");
    assert.deepEqual(gh.closes.map((c) => c.number), [500, 501]);
  } finally {
    h.cleanup();
  }
});

test("#579 a ticket whose retries are exhausted is skipped and the next ticket still lands", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 500, title: "a" }, { number: 501, title: "b" }] });
    const prompts = [];
    let call = 0;
    const run = async ({ prompt }) => {
      prompts.push(prompt);
      call++;
      if (call <= 2) throw new Error("the model gateway is down");
      h.commitStaging("#501: work");
      return { iterations: [{ sessionId: `s${call}` }] };
    };
    const { r, out, err } = await runQ(h, { gh, run, sessionRetries: 1 });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 1 }, "the skipped ticket is the one failure; the next ticket lands");
    assert.match(err, /retrying the same ticket \(attempt 2 of 2\)/);
    assert.match(err, /#500 — it stays open; the queue moves on/);
    assert.match(out, /stop: no unblocked, untried ticket/);
    assert.deepEqual(gh.closes.map((c) => c.number), [501], "the failed ticket stays open; the landed one closes");
  } finally {
    h.cleanup();
  }
});

test("#579 a gate refusal no longer ends the invocation while tickets remain", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 500, title: "a" }, { number: 501, title: "b" }] });
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["false"], timeoutSecs: 5 };
    const prompts = [];
    const run = async ({ prompt }) => {
      prompts.push(prompt);
      const call = prompts.length;
      if (call === 1) h.commitStaging("#500: work");
      if (call === 2) gate.testArgv = ["true"];
      if (call === 3) h.commitStaging("#501: work");
      return { iterations: [{ sessionId: `s${call}` }] };
    };
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: gate });
    assert.equal(r.exitCode, 0, err);
    assert.equal(prompts.length, 3, "the repair session ran, the landing was retried, then the queue picked the next ticket");
    assert.match(prompts[1], /repair session/, "the red gate spends exactly one repair session");
    assert.match(prompts[2], /Ticket #501/, "the queue keeps moving after the gate refusal");
    assert.deepEqual(gh.closes.map((c) => c.number).sort(), [500, 501], "both tickets' work landed and both are closed");
    assert.match(out, /stop: no unblocked, untried ticket/, "the invocation ends when the queue drains, not at the first refusal");
  } finally {
    h.cleanup();
  }
});

test("#579 three consecutive refusals stop the invocation with the strand preserved", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 500, title: "a" }, { number: 501, title: "b" }, { number: 502, title: "c" }, { number: 503, title: "d" }] });
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["false"], timeoutSecs: 5 };
    const prompts = [];
    const run = async ({ prompt }) => {
      prompts.push(prompt);
      const call = prompts.length;
      if (call !== 2) h.commitStaging(`#${500 + call - (call > 2 ? 1 : 0)}: work`);
      return { iterations: [{ sessionId: `s${call}` }] };
    };
    const { r, out } = await runQ(h, { gh, run, suiteGate: gate });
    assert.equal(r.exitCode, 1, "the third consecutive refusal ends the invocation");
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 3 });
    assert.equal(prompts.length, 4, "one repair session, then three refused boundary attempts");
    assert.match(out, /stop: sync refused \(suite\)/);
    assert.match(out, /stranded 3/, "every session's commits are preserved on the staging branch");
  } finally {
    h.cleanup();
  }
});

test("#579 the retry waits the configured backoff", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 500, title: "a" }] });
    const slept = [];
    let call = 0;
    const run = async () => {
      call++;
      if (call === 1) throw new Error("transient");
      h.commitStaging("#500: work");
      return { iterations: [{ sessionId: `s${call}` }] };
    };
    const { r } = await runQ(h, { gh, run, retryBackoffMs: 250, sleep: async (ms) => slept.push(ms) });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(slept, [250], "one retry waits exactly the configured backoff");
  } finally {
    h.cleanup();
  }
});

test("#587 a second absorb refusal after the one absorb is spent stops the invocation without a further attempt", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }, { number: 261, title: "b" }, { number: 262, title: "c" }] });
    const prompts = [];
    const run = fakeRun(h, [
      () => {
        h.commitFixed(BRANCH, "#260: the ticket work", "staging\n");
        h.commitFixed("main", "main moved under the run", "main\n");
      },
      () => {},
      () => h.commitStaging("#261: still diverged"),
      () => h.commitStaging("#262: still diverged"),
    ], prompts);
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: greenGate });
    assert.equal(r.exitCode, 1, err);
    assert.match(out, /stop: absorb failed — the staging branch still refuses to fast-forward; the repair guide is above/);
    assert.equal(prompts.filter((p) => /absorb session/.test(p)).length, 1, "the spent absorb is never retried — the second refusal spends no session");
  } finally {
    h.cleanup();
  }
});

test("#587 a deepRequired write that fails warns, and the landing still closes its ticket", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 300, title: "the work" }] });
    mkdirSync(join(h.dir, ".sandcastle", `deepRequired.${process.pid}.tmp`), { recursive: true });
    const run = fakeRun(h, [() => h.commitStaging("#300: the ticket work")]);
    const deepGate = { argv: ["true"], minTickets: 1, timeoutSecs: 5 };
    const { r, out, err } = await runQ(h, { gh, run, deepGate });
    assert.equal(r.exitCode, 0, err);
    assert.match(
      err,
      /persisting the deepRequired marker failed \(.*\) — the boundary re-derives the deep requirement from the landed count, but a crash mid-test would not re-run the deep test/,
    );
    assert.deepEqual(gh.closes.map((c) => c.number), [300], "the failed marker write does not strand the landing or its ticket");
    assert.match(out, /landed 1/);
  } finally {
    h.cleanup();
  }
});

test("#587 a gh invocation that exits non-zero rejects naming the subcommand and carrying stderr", async () => {
  const h = fixture();
  try {
    const bin = join(h.dir, "bin", "offline-gh");
    writeFileSync(bin, "#!/bin/sh\necho 'tracker down: socket refused' >&2\nexit 9\n");
    chmodSync(bin, 0o755);
    const { r, err } = await runQ(h, { gh: null, ghBin: bin, run: fakeRun(h, []) });
    assert.equal(r.exitCode, 1);
    assert.match(err, /the merge-blocked sweep could not query the tracker \(gh issue list [\s\S]*failed: [\s\S]*tracker down: socket refused\)/);
    assert.match(err, /the pick failed — gh issue list [\s\S]*failed: [\s\S]*tracker down: socket refused/, "an undiagnosed gh failure names the subcommand it tried");
  } finally {
    h.cleanup();
  }
});

test("#587 an escalation whose gh edit fails reports the retry and the sweep continues", async () => {
  const h = fixture();
  try {
    const orphan = "cd".repeat(20);
    const gh = fakeGh({
      issues: [{ number: 420, title: "AFK cannot merge afk/staging to main — non-ff", body: `<!-- afk:merge-blocked tip=${orphan} -->\nrepair attempts failed: 2`, labels: ["ready-for-agent"] }],
      failEdit: [420],
    });
    const { r, out, err } = await runQ(h, { gh, run: fakeRun(h, []) });
    assert.equal(r.exitCode, 0, err);
    assert.match(err, /escalating the merge-blocked bug #420 failed — gh: simulated edit failure; it retries at the next sweep\./);
    assert.equal(gh.comments.length, 0, "the runbook posts only after a successful relabel");
    assert.match(out, /stop: no unblocked, untried ticket/, "the failed escalation does not abort the sweep or the invocation");
  } finally {
    h.cleanup();
  }
});

test("#587 an empty prompt.md falls back to the built-in session body", async () => {
  const h = fixture();
  try {
    writeFileSync(join(h.dir, ".sandcastle", "prompt.md"), "   \n");
    const gh = fakeGh({ issues: [{ number: 300, title: "a" }] });
    const prompts = [];
    const run = fakeRun(h, [() => h.commitStaging("#300: the work")], prompts);
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    assert.match(prompts[0], /Work the ticket in the context block above, then move to the next session the launcher hands you/, "an empty prompt.md falls back to the built-in body");
  } finally {
    h.cleanup();
  }
});

test("#587 an unreadable prompt.md falls back to the built-in session body", async () => {
  const h = fixture();
  try {
    mkdirSync(join(h.dir, ".sandcastle", "prompt.md"));
    const gh = fakeGh({ issues: [{ number: 300, title: "a" }] });
    const prompts = [];
    const run = fakeRun(h, [() => h.commitStaging("#300: the work")], prompts);
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    assert.match(prompts[0], /Work the ticket in the context block above, then move to the next session the launcher hands you/, "an unreadable prompt.md falls back to the built-in body");
  } finally {
    h.cleanup();
  }
});

const baselineRecordOf = (h) => JSON.parse(readFileSync(join(h.dir, ".sandcastle", "host-baseline.json"), "utf8"));
const baselineLines = (err) => (err.match(/^==> AFK baseline: .*$/gm) ?? []);

test("#601 the host baseline runs before the first pick: one line, a record with sha/verdict/census, and the night proceeds", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 186, title: "the work" }] });
    const run = fakeRun(h);
    const prompts = [];
    const runWrapped = async (args) => {
      prompts.push(args.prompt);
      return { iterations: [{ sessionId: "s1" }] };
    };
    const { r, err } = await runQ(h, { gh, run: runWrapped });
    assert.equal(r.exitCode, 0, "a green baseline does not stop the night");
    assert.equal(r.stopReason, "no unblocked, untried ticket");
    assert.equal(baselineLines(err).length, 1, "a launch prints exactly one baseline line");
    assert.match(err, /^==> AFK baseline: [0-9a-f]{12} · green · \d+s$/m);
    const rec = baselineRecordOf(h);
    assert.equal(rec.verdict, "green");
    assert.equal(rec.sha, h.rev("main"), "the record pins the host tip the baseline judged");
    assert.equal(rec.targetSecs, 300);
    assert.equal(rec.overTarget, false);
    assert.deepEqual(rec.census, {}, "the stub gate prints no mirror lines, so the census is empty");
    assert.deepEqual(rec.logs, [], "a green baseline keeps no captured log");
    assert.deepEqual(rec.failing, null);
    assert.ok(rec.attempts.length === 1 && rec.attempts[0].verdict === "green");
    assert.ok(rec.attempts[0].startedAt && rec.attempts[0].finishedAt && Number.isFinite(rec.attempts[0].durationSecs));
    assert.equal(prompts.length, 1, "the ticket session ran after the green baseline");
    assert.equal(r.stopReason, "no unblocked, untried ticket");
  } finally {
    h.cleanup();
  }
});

test("#606 a red-suite baseline files one repair issue and buys exactly one repair run; the repair landing green continues the night", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 186, title: "the ticket work", body: "the body" }] });
    const prompts = [];
    const run = fakeRun(h, [
      () => {
        writeNote(h, 400, "what the repair did");
        h.commitStaging("main-red: fix the suite");
      },
      () => h.commitStaging("#186: the ticket work"),
    ], prompts);
    const { r, err } = await runQ(h, {
      gh,
      run,
      baselineGate: {
        argv: ["sh", "-c", "printf '== suite\\n   FAIL suite\\n   FAIL vito/back-end — cmd exited 1 (verdict null)\\n'; exit 1"],
        timeoutSecs: 5,
        targetSecs: 300,
      },
    });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 2, skipped: 0, absorbed: 0, failed: 0 }, "the repair run and the ticket session both landed");
    assert.equal(baselineLines(err).length, 1, "no re-baseline tonight — the boundary's green run is the evidence");
    assert.match(err, /==> AFK baseline: [0-9a-f]{12} · red-suite · \d+s · failed: vito\/back-end/);
    assert.match(err, /filed repair issue #400 and buying the invocation's one repair run/);
    assert.match(err, /the main-red repair landed via the boundary — the whole-tree gate's green run is tonight's evidence; the night proceeds \(no re-baseline\)/);
    assert.match(err, /==> AFK probe:/, "the night proceeds past the container probe");
    assert.equal(gh.creates.length, 1, "exactly one repair issue is filed");
    const subjects = h.git(["log", "--format=%s", "main"]).split("\n");
    assert.deepEqual(subjects.slice(0, 2), ["#186: the ticket work", "main-red: fix the suite"], "the repair landed through the boundary like anything else");
    assert.deepEqual(gh.closes.map((c) => c.number), [186], "the repair issue is never closed by the landing — its commits carry no #<n>: prefix");
    assert.ok(!gh.calls.some((c) => c[0] === "issue" && c[1] === "close" && c[2] === "400"));
  } finally {
    h.cleanup();
  }
});

test("#606 the filed repair issue carries the baseline's failing evidence, the failing tests and the ready-for-agent labels", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 186, title: "the ticket work", body: "the body" }] });
    const prompts = [];
    const run = fakeRun(h, [
      () => {
        writeNote(h, 400, "what the repair did");
        h.commitStaging("main-red: fix the suite");
      },
      () => h.commitStaging("#186: the ticket work"),
    ], prompts);
    await runQ(h, {
      gh,
      run,
      baselineGate: {
        argv: ["sh", "-c", "printf '== suite\\n   FAIL suite\\n   FAIL vito/back-end — cmd exited 1 (verdict null)\\n'; exit 1"],
        timeoutSecs: 5,
        targetSecs: 300,
      },
    });
    const create = gh.creates[0];
    assert.equal(create.title, "AFK main is red — vito/back-end");
    assert.deepEqual(create.labels, ["ready-for-agent"], "the repair issue is agent-actionable (#570's suite routing)");
    assert.match(create.body, /afk:main-red/);
    assert.match(create.body, /- baseline: red-suite at [0-9a-f]{12} \(\d+s\)/);
    assert.match(create.body, /- failing domain: vito\/back-end/);
    assert.match(create.body, /- failing tests:/);
    assert.match(create.body, /- vito\/back-end — cmd exited 1 \(verdict null\)/);
    assert.match(create.body, /install lines are filtered out as capability/);
    assert.match(create.body, /never a `#<n>:` subject/);
    assert.match(create.body, /\.sandcastle\/host-baseline\.json/);
  } finally {
    h.cleanup();
  }
});

test("#606 the repair session's prompt carries the failing evidence and the main-red subject vocabulary; its outbox note posts to its own issue", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 186, title: "the ticket work", body: "the body" }] });
    const prompts = [];
    const run = fakeRun(h, [
      () => {
        writeNote(h, 400, "what the repair did");
        h.commitStaging("main-red: fix the suite");
      },
      () => h.commitStaging("#186: the ticket work"),
    ], prompts);
    await runQ(h, {
      gh,
      run,
      baselineGate: {
        argv: ["sh", "-c", "printf '== suite\\n   FAIL suite\\n   FAIL vito/back-end — cmd exited 1 (verdict null)\\n'; exit 1"],
        timeoutSecs: 5,
        targetSecs: 300,
      },
    });
    assert.equal(prompts.length, 2, "one repair session, then the ticket session");
    assert.match(prompts[0], /AFK main-red repair session/);
    assert.match(prompts[0], /issue #400 as this repair's own ticket/);
    assert.match(prompts[0], /- failing domain: vito\/back-end/);
    assert.match(prompts[0], /- vito\/back-end — cmd exited 1 \(verdict null\)/);
    assert.match(prompts[0], /`main-red: <what changed>`/);
    assert.match(prompts[0], /NEVER a `#<n>:` subject/);
    assert.match(prompts[0], /\/home\/agent\/outbox\/400\.md/);
    assert.match(prompts[0], /print no AFK▶\/AFK⏸\/AFK✘ markers/);
    assert.match(prompts[1], /# AFK run/, "the second session is an ordinary ticket session");
    assert.match(prompts[1], /#186/);
    assert.deepEqual(gh.comments, [{ number: 400, body: "what the repair did" }], "the repair session's outbox note posts to its own issue");
  } finally {
    h.cleanup();
  }
});

test("#606 the repair prompt is the baseline's failing evidence with install lines filtered out, and pins the main-red subject vocabulary", () => {
  const prompt = buildMainRedRepairPrompt({
    issueNumber: 401,
    evidence: [
      "- failing domain: vito/back-end",
      "- failing steps: secrets",
      "- failing tests:",
      "    - vito/back-end — cmd exited 1 (verdict null)",
      "- install lines are filtered out as capability: a step that cannot run here is a host tool gap, never a suite failure to chase",
    ],
    recentCommits: [{ short: "abc1234", subject: "#7: stranded work" }],
  });
  assert.match(prompt, /one repair run per invocation/);
  assert.match(prompt, /issue #401 as this repair's own ticket/);
  assert.match(prompt, /- failing domain: vito\/back-end/);
  assert.match(prompt, /- failing steps: secrets/);
  assert.match(prompt, /- vito\/back-end — cmd exited 1 \(verdict null\)/);
  assert.match(prompt, /install lines are filtered out as capability/);
  assert.match(prompt, /`main-red: <what changed>`/);
  assert.match(prompt, /NEVER a `#<n>:` subject.*borrowed number would silently close a ticket/);
  assert.match(prompt, /\/home\/agent\/outbox\/401\.md/);
  assert.match(prompt, /never comment on or close any issue/);
  assert.match(prompt, /print no AFK▶\/AFK⏸\/AFK✘ markers/);
  assert.match(prompt, /- abc1234 #7: stranded work/, "the recent afk\/staging commits ride the prompt");
  const bare = buildMainRedRepairPrompt({ issueNumber: 402 });
  assert.match(bare, /- \(none\)/, "an empty strand renders as none");
});

test("#606 a repair that does not go green lands nothing: no publish, one refusal comment on its own issue, the night stops", async () => {
  const h = fixture();
  try {
    const before = h.rev("main");
    const gh = fakeGh();
    const prompts = [];
    const run = fakeRun(h, [() => h.commitStaging("main-red: attempt the fix")], prompts);
    const { r, out, err } = await runQ(h, {
      gh,
      suiteGate: redGate,
      run,
      baselineGate: {
        argv: ["sh", "-c", "printf '== suite\\n   FAIL suite\\n   FAIL vito/back-end — cmd exited 1 (verdict null)\\n'; exit 1"],
        timeoutSecs: 5,
        targetSecs: 300,
      },
    });
    assert.equal(r.exitCode, 1);
    assert.equal(r.stopReason, "main-red repair refused (suite) — nothing published; the refusal is on issue #400");
    assert.match(out, /landed 0 · skipped 0 · absorbed 0 · failed 1 · stranded 1 · bug #401 filed · stop: main-red repair refused/);
    assert.equal(h.rev("main"), before, "main is untouched — a refused repair lands nothing");
    assert.equal(prompts.length, 1, "no ticket session starts — the only session is the repair run");
    assert.match(prompts[0], /AFK main-red repair session/);
    assert.doesNotMatch(err, /==> AFK probe:/, "the night stops before the container probe");
    assert.equal(baselineLines(err).length, 1);
    const rec = baselineRecordOf(h);
    assert.equal(rec.verdict, "red-suite");
    assert.deepEqual(rec.failing, { step: "suite", domain: "vito/back-end", install: null, actor: "host" });
    assert.deepEqual(rec.census, { suite: { outcome: "fail", install: null } });
    assert.equal(rec.logs.length, 1, "a red baseline keeps its captured log");
    assert.equal(gh.creates.length, 2, "the repair issue and the exit funnel's merge-blocked bug for the stranded fix");
    assert.equal(gh.creates[0].title, "AFK main is red — vito/back-end");
    assert.deepEqual(gh.creates[0].labels, ["ready-for-agent"]);
    assert.deepEqual(gh.creates[1].labels, ["ready-for-agent"], "the stranded fix is a suite-classified strand (#570's routing)");
    assert.equal(gh.comments.length, 1, "exactly one comment, on the repair issue");
    assert.equal(gh.comments[0].number, 400);
    assert.match(gh.comments[0].body, /The main-red repair did not go green: the boundary refused \(suite\) — nothing was published and main is untouched\./);
    assert.match(gh.comments[0].body, /- baseline: host baseline red-suite at [0-9a-f]{12}/);
    assert.match(gh.comments[0].body, /#606/);
    assert.ok(existsSync(join(h.dir, rec.logs[0])), "the baseline's captured log survives as evidence");
  } finally {
    h.cleanup();
  }
});

test("#601 a host missing a tool is red-capability with the install line — never red-suite — and hands over as ready-for-human", async () => {
  const h = fixture();
  try {
    h.commitStaging("#7: stranded work");
    const gh = fakeGh();
    let ran = false;
    const { r, err } = await runQ(h, {
      gh,
      suiteGate: redGate,
      run: async () => {
        ran = true;
        return { iterations: [] };
      },
      baselineGate: {
        argv: ["sh", "-c", "printf '== secrets\\n   FAIL secrets — the step cannot run here: install gitleaks: brew install gitleaks\\n'; exit 1"],
        timeoutSecs: 5,
        targetSecs: 300,
      },
    });
    assert.equal(r.exitCode, 1);
    assert.equal(r.stopReason, "host baseline red-capability — no ticket session starts until the repair path has run");
    assert.equal(ran, false);
    assert.match(err, /==> AFK baseline: [0-9a-f]{12} · red-capability · \d+s · host · secrets cannot run here: install gitleaks: brew install gitleaks/);
    const rec = baselineRecordOf(h);
    assert.equal(rec.verdict, "red-capability");
    assert.deepEqual(rec.failing, { step: "secrets", domain: null, install: "install gitleaks: brew install gitleaks", actor: "host" });
    assert.deepEqual(rec.census, { secrets: { outcome: "capability", install: "install gitleaks: brew install gitleaks" } });
    const create = gh.creates[0];
    assert.ok(create);
    assert.match(create.title, / — capability$/);
    assert.deepEqual(create.labels, ["ready-for-human"], "a host tool gap is not session-repairable (#570's routing)");
    assert.equal(gh.creates.length, 1, "a red-capability baseline files nothing agent-actionable — no repair issue, no repair run");
  } finally {
    h.cleanup();
  }
});

test("#614 a broken container is red-capability naming the canary step and the container actor — the canary's verdict files no repair issue and never a spent session", async () => {
  const h = fixture();
  try {
    h.commitStaging("#7: stranded work");
    const gh = fakeGh();
    let ran = false;
    const { r, err } = await runQ(h, {
      gh,
      suiteGate: redGate,
      run: async () => {
        ran = true;
        return { iterations: [] };
      },
      baselineGate: {
        argv: [
          "sh",
          "-c",
          "printf '== suite\\n   scope all domains (--all)\\n== canary\\n   FAIL canary — the step cannot run here: install a container environment that can run the suites (rebuild the image: bin/afk.sh) — tmp: mktemp -d under TMPDIR=/var/folders/xx/T failed (rc=1)\\n'; exit 1",
        ],
        timeoutSecs: 5,
        targetSecs: 300,
      },
    });
    assert.equal(r.exitCode, 1);
    assert.equal(r.stopReason, "host baseline red-capability — no ticket session starts until the repair path has run");
    assert.equal(ran, false, "a capability refusal never spends a session");
    assert.match(
      err,
      /==> AFK baseline: [0-9a-f]{12} · red-capability · \d+s · container · canary cannot run here: install a container environment/,
      "the capability line names the container actor and the canary step",
    );
    const rec = baselineRecordOf(h);
    assert.equal(rec.verdict, "red-capability");
    assert.deepEqual(rec.failing, {
      step: "canary",
      domain: null,
      install: "install a container environment that can run the suites (rebuild the image: bin/afk.sh) — tmp: mktemp -d under TMPDIR=/var/folders/xx/T failed (rc=1)",
      actor: "container",
    });
    assert.deepEqual(rec.census, {
      suite: { outcome: "not-run", install: null },
      canary: {
        outcome: "capability",
        install: "install a container environment that can run the suites (rebuild the image: bin/afk.sh) — tmp: mktemp -d under TMPDIR=/var/folders/xx/T failed (rc=1)",
      },
    });
    const create = gh.creates[0];
    assert.ok(create);
    assert.match(create.title, / — capability$/);
    assert.deepEqual(create.labels, ["ready-for-human"], "a broken container is not session-repairable (#570's routing)");
    assert.match(create.body, /container · canary cannot run here: install a container environment/, "the strand bug carries the container actor and the canary step");
    assert.equal(gh.creates.length, 1, "the container case files the same single ready-for-human capability bug — no repair issue, no repair run");
  } finally {
    h.cleanup();
  }
});

test("#601 a killed baseline is unknown, retries once, and a second unknown becomes red-unknown with the retry said out loud", async () => {
  const h = fixture();
  try {
    h.commitStaging("#7: stranded work");
    const gh = fakeGh();
    let ran = false;
    const { r, err } = await runQ(h, {
      gh,
      suiteGate: redGate,
      run: async () => {
        ran = true;
        return { iterations: [] };
      },
      baselineGate: { argv: ["sleep", "3"], timeoutSecs: 1, targetSecs: 300 },
    });
    assert.equal(r.exitCode, 1);
    assert.equal(r.stopReason, "host baseline unknown — treated as red — no ticket session starts until the repair path has run");
    assert.equal(ran, false);
    assert.match(err, /could not produce a verdict \(unknown: killed at the bound\) — retrying once/);
    assert.equal(baselineLines(err).length, 1, "the retry logs progress, the launch still prints exactly one baseline line");
    assert.match(err, /==> AFK baseline: [0-9a-f]{12} · unknown · \d+s · no verdict after one retry/);
    const rec = baselineRecordOf(h);
    assert.equal(rec.verdict, "unknown");
    assert.equal(rec.attempts.length, 2, "unknown retries exactly once");
    assert.deepEqual(rec.failing, null);
    const create = gh.creates[0];
    assert.ok(create);
    assert.deepEqual(create.labels, ["ready-for-human"], "an unknown verdict is not session-repairable");
  } finally {
    h.cleanup();
  }
});

test("#601 an unknown baseline whose retry lands green stands, and the night proceeds", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 186, title: "the work" }] });
    const prompts = [];
    const { r, err } = await runQ(h, {
      gh,
      run: async (args) => {
        prompts.push(args.prompt);
        return { iterations: [{ sessionId: "s1" }] };
      },
      baselineGate: {
        argv: ["sh", "-c", "if [ -f .sandcastle/logs/baseline-flag ]; then exit 0; else mkdir -p .sandcastle/logs && touch .sandcastle/logs/baseline-flag && sleep 3; fi"],
        timeoutSecs: 1,
        targetSecs: 300,
      },
    });
    assert.equal(r.exitCode, 0);
    assert.equal(prompts.length, 1, "a green retry lets the night proceed");
    assert.equal(r.stopReason, "no unblocked, untried ticket");
    assert.equal(baselineLines(err).length, 1);
    assert.match(err, /· green · \d+s$/m);
    const rec = baselineRecordOf(h);
    assert.equal(rec.verdict, "green");
    assert.equal(rec.attempts.length, 2, "the record keeps both attempts");
    assert.deepEqual(rec.logs, [], "the green verdict deletes the captured logs");
  } finally {
    h.cleanup();
  }
});

test("#601 the census parses the mirror's transcript: step verdicts, the capability step, the skip, and the failing domain outside the step set", () => {
  const transcript = [
    "== deps",
    "   PASS deps",
    "== comments",
    "   PASS comments",
    "== secrets",
    "   FAIL secrets — the step cannot run here: install gitleaks: brew install gitleaks",
    "== workflows",
    "   PASS workflows",
    "== health",
    "   SKIP health — repowise is not installed (advisory when missing)",
    "== complexity",
    "   PASS complexity",
    "== suite",
    "   FAIL suite",
    "   FAIL vito/back-end — cmd exited 1 (verdict null)",
    "   contract group: FAIL — 12 cross-domain pins",
  ].join("\n");
  const parsed = parseBaselineOutput(transcript);
  assert.deepEqual(parsed.census, {
    deps: { outcome: "pass", install: null },
    comments: { outcome: "pass", install: null },
    secrets: { outcome: "capability", install: "install gitleaks: brew install gitleaks" },
    workflows: { outcome: "pass", install: null },
    health: { outcome: "skip", install: null },
    complexity: { outcome: "pass", install: null },
    suite: { outcome: "fail", install: null },
  });
  assert.equal(parsed.failing, "vito/back-end", "the failing domain is a FAIL line outside the mirror's step set");
  assert.equal(parsed.contractFailed, true);

  const killed = parseBaselineOutput("== deps\n   PASS deps\n== suite");
  assert.deepEqual(killed.census, { deps: { outcome: "pass", install: null }, suite: { outcome: "not-run", install: null } }, "a step killed mid-run carries header without verdict");
  assert.equal(killed.failing, null);
  assert.equal(killed.contractFailed, false);

  const contractOnly = parseBaselineOutput("== suite\n   FAIL suite\n   contract group: FAIL — 3 cross-domain pins");
  assert.equal(contractOnly.failing, null);
  assert.equal(contractOnly.contractFailed, true);
});

test("#601 over-target baselines are counted, never refused: two consecutive open one issue, the next pair comments it", async () => {
  const h = fixture();
  try {
    const gh = fakeGh();
    const slowGate = { argv: ["sleep", "0.6"], timeoutSecs: 5, targetSecs: 0 };
    await runQ(h, { gh, run: async () => ({ iterations: [] }), baselineGate: slowGate });
    assert.equal(gh.creates.length, 0, "one overrun is only counted");
    let rec = baselineRecordOf(h);
    assert.equal(rec.overTarget, true);
    const streakPath = join(h.dir, ".sandcastle", "host-baseline-overruns.json");
    assert.equal(JSON.parse(readFileSync(streakPath, "utf8")).streak, 1);
    await runQ(h, { gh, run: async () => ({ iterations: [] }), baselineGate: slowGate });
    assert.equal(gh.creates.length, 1, "two consecutive overruns open one issue");
    const create = gh.creates[0];
    assert.equal(create.title, "AFK host baseline exceeds its 5-minute target");
    assert.deepEqual(create.labels, ["ready-for-human"]);
    assert.match(create.body, /<!-- afk:baseline-overrun -->/);
    assert.equal((create.body.match(/^- /gm) ?? []).length, 2, "the issue lists the two overrun records");
    assert.equal(JSON.parse(readFileSync(streakPath, "utf8")).streak, 0, "firing resets the streak");
    await runQ(h, { gh, run: async () => ({ iterations: [] }), baselineGate: slowGate });
    await runQ(h, { gh, run: async () => ({ iterations: [] }), baselineGate: slowGate });
    assert.equal(gh.creates.length, 1, "no second issue while one is open");
    assert.equal(gh.comments.length, 1, "the next pair updates the open issue");
    assert.equal(gh.comments[0].number, create.number);
  } finally {
    h.cleanup();
  }
});

test("#601 a baseline over the target still reports its verdict line, and a fast baseline resets the overrun streak", async () => {
  const h = fixture();
  try {
    const gh = fakeGh();
    await runQ(h, { gh, run: async () => ({ iterations: [] }), baselineGate: { argv: ["sleep", "0.6"], timeoutSecs: 5, targetSecs: 0 } });
    await runQ(h, { gh, run: async () => ({ iterations: [] }), baselineGate: { argv: ["true"], timeoutSecs: 5, targetSecs: 0 } });
    assert.equal(gh.creates.length, 0, "the streak broke — one fast run between overruns is not consecutive");
    const streakPath = join(h.dir, ".sandcastle", "host-baseline-overruns.json");
    assert.equal(JSON.parse(readFileSync(streakPath, "utf8")).streak, 0);
  } finally {
    h.cleanup();
  }
});

test("#601 a misconfigured baseline gate fails closed as red-suite, and a crashed baseline phase stops the night unknown", async () => {
  const h = fixture();
  try {
    const gh = fakeGh();
    let ran = false;
    const { r, err } = await runQ(h, {
      gh,
      run: async () => {
        ran = true;
        return { iterations: [] };
      },
      baselineGate: { argv: [], timeoutSecs: 5, targetSecs: 300 },
    });
    assert.equal(r.exitCode, 1);
    assert.equal(r.stopReason, "host baseline red-suite — no ticket session starts until the repair path has run");
    assert.equal(ran, false);
    assert.equal(gh.creates.length, 0, "a misconfigured baseline gate buys no repair run — there is no failing evidence to work from");
    assert.equal(baselineRecordOf(h).note, "misconfigured baseline gate");
  } finally {
    h.cleanup();
  }

  const h2 = fixture();
  try {
    mkdirSync(join(h2.dir, ".sandcastle", "host-baseline.json"), { recursive: true });
    const { r, err } = await runQ(h2, {
      gh: fakeGh(),
      run: async () => ({ iterations: [] }),
    });
    assert.equal(r.exitCode, 1, "a crashed baseline check is not a green light — the night stops");
    assert.equal(r.stopReason, "host baseline crashed — no ticket session starts");
    assert.match(err, /the host baseline phase crashed \(.*\) — the tree is unchecked, so the night stops rather than writing on it/);
  } finally {
    h2.cleanup();
  }
});

test("#601 the default baseline gate is the whole-tree gate's executor under the same bound", () => {
  const gate = defaultBaselineGate({});
  assert.deepEqual(gate.argv, ["npm", "run", "verify", "--", "--all", "--strict"]);
  assert.equal(gate.timeoutSecs, 600);
  assert.equal(gate.targetSecs, 300);
  const tuned = defaultBaselineGate({ AFK_TEST_TIMEOUT_SECS: "900" });
  assert.equal(tuned.timeoutSecs, 900, "the baseline shares the boundary's AFK_TEST_TIMEOUT_SECS bound");
  const bad = defaultBaselineGate({ AFK_TEST_TIMEOUT_SECS: "gibberish" });
  assert.equal(bad.timeoutSecs, 600, "an unparsable bound falls back to the boundary's default");
});

test("#602 the container probe runs after the green baseline and before the first pick: one line, one artifact with both verdicts and both durations, and the night proceeds", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 186, title: "the work" }] });
    const prompts = [];
    const probeOpts = [];
    const commands = [];
    const probeSandbox = async (opts) => {
      probeOpts.push(opts);
      return greenProbeSandbox(commands)();
    };
    const { r, err } = await runQ(h, {
      gh,
      probeGate: defaultProbeGate({}),
      run: async (args) => {
        prompts.push(args.prompt);
        return { iterations: [{ sessionId: "s1" }] };
      },
      probeSandbox,
    });
    assert.equal(r.exitCode, 0, "a green probe does not stop the night");
    assert.equal(prompts.length, 1, "the ticket session ran after the green probe");
    assert.equal(r.stopReason, "no unblocked, untried ticket");
    const phaseLines = err.match(/^==> AFK (baseline|probe): .*$/gm) ?? [];
    assert.equal(phaseLines.length, 2, "a launch prints exactly one baseline line and exactly one probe line");
    assert.match(err, /^==> AFK probe: [0-9a-f]{12} · green · \d+s$/m);
    assert.deepEqual(commands, ["CI=true npm run verify -- --all --strict 2>&1"], "the default probe gate is the whole-tree gate's executor form inside the container");
    const rec = probeRecordOf(h);
    assert.equal(rec.verdict, "green");
    assert.equal(rec.sha, h.rev("main"), "the record pins the tip the probe judged");
    assert.deepEqual(rec.differential.map((d) => d.bucket), Array(7).fill("pass-both"), "a green container over a green host is pass-both on every step the container ran");
    assert.ok(rec.baseline, "the probe record points at the P0 baseline record it diffed against");
    assert.equal(rec.baseline.verdict, "green");
    assert.ok(Number.isFinite(rec.baseline.durationSecs));
    assert.deepEqual(rec.waivers.consumed, [], "a green probe consumes no waiver");
    assert.deepEqual(rec.waivers.refusals, [], "an absent waiver file is waiver-free, not a refusal");
    assert.deepEqual(rec.failing, []);
    assert.ok(probeOpts[0].branch.startsWith("afk/probe-"), "the probe works a throwaway branch, never main");
    assert.equal(probeOpts[0].baseBranch, h.rev("main"), "the probe container starts from the tip the baseline judged");
    assert.ok(probeOpts[0].hooks, "the probe's sandbox runs the same setup hooks as a ticket session");
    const artifact = probeArtifactOf(h);
    assert.match(artifact, /verdict: `green@container-linux`/);
    assert.match(artifact, /host baseline: `green@host-macos` in \d+s/);
    assert.match(artifact, /container probe: \d+s \(bound \d+s, 1 attempt\)/, "the one artifact carries both durations");
    assert.match(artifact, /\| suite \| not-run \| pass \| pass-both \|/);
    assert.match(artifact, /none — the probe's green is waiver-free/);
  } finally {
    h.cleanup();
  }
});

const redProbeSandbox = () => async () => ({
  exec: async (command, { onLine } = {}) => {
    if (onLine) for (const line of PROBE_RED_OUTPUT.split("\n")) onLine(line);
    return { stdout: "", stderr: "", exitCode: 1 };
  },
  close: async () => ({}),
});

test("#602/#627 a container-only failure is red: the night files the probe-red repair issue, spends its one repair run, and stops when that repair does not go green", async () => {
  const h = fixture();
  try {
    h.commitStaging("#7: stranded work");
    const gh = fakeGh();
    const prompts = [];
    const { r, err } = await runQ(h, {
      gh,
      suiteGate: redGate,
      probeSandbox: redProbeSandbox(),
      run: fakeRun(h, [], prompts),
    });
    assert.equal(r.exitCode, 1, "a repair that does not go green stops the night");
    assert.equal(r.stopReason, "probe-red repair refused (suite) — nothing published; the refusal is on issue #400");
    assert.equal(prompts.length, 1, "exactly one session: the repair run — no ticket session starts");
    assert.match(prompts[0], /AFK probe-red repair session/);
    assert.equal(probeLines(err).length, 1, "no re-probe runs when the repair never landed — the launch prints one probe line");
    assert.match(err, /^==> AFK probe: [0-9a-f]{12} · red · \d+s · failed: suite$/m);
    assert.match(err, /filed repair issue #400 and buying the invocation's one probe-red repair run/);
    const rec = probeRecordOf(h);
    assert.equal(rec.verdict, "red");
    const suite = rec.differential.find((d) => d.step === "suite");
    assert.equal(suite.bucket, "container-only", "a failure present only in the container is classified container-only, never a suite red for tickets");
    assert.deepEqual(rec.failing.map((f) => f.step), ["suite"]);
    const artifact = probeArtifactOf(h);
    assert.match(artifact, /verdict: `red@container-linux`/);
    assert.match(artifact, /\| suite \| not-run \| fail \| container-only \|/);
    assert.match(artifact, /unwaivered failures: suite/);
    const repair = gh.creates[0];
    assert.equal(repair.title, "AFK container probe is red — suite");
    assert.deepEqual(repair.labels, ["ready-for-agent"], "a failing step is session-repairable (#570's routing)");
    assert.match(repair.body, /afk:probe-red/);
    assert.match(repair.body, /- failing steps: suite/);
    assert.match(repair.body, /- differential: `suite` ran not-run on the host and fail in the container — container-only/);
    assert.match(repair.body, /- vito\/back-end — cmd exited 1/, "the parsed failing test rides the issue");
    assert.match(repair.body, /never a `#<n>:` subject/);
    assert.match(repair.body, /\.sandcastle\/container-probe\.json/, "the issue names the record");
    assert.match(repair.body, /\.sandcastle\/outbox\/probe\.md/, "the issue names the outbox artifact");
    assert.equal(gh.comments.length, 1, "the refusal lands once, on the repair issue");
    assert.equal(gh.comments[0].number, 400);
    assert.match(gh.comments[0].body, /The probe-red repair did not go green: the boundary refused \(suite\)/);
    const bug = gh.creates[1];
    assert.ok(bug, "the strand survives the refused repair, and the exit files the merge-blocked bug");
    assert.match(bug.body, /container probe red .*container-only: suite/, "the bug names the failure as container-only");
    assert.match(bug.body, /\.sandcastle\/container-probe\.json/, "the bug names the record");
    assert.match(bug.body, /\.sandcastle\/outbox\/probe\.md/, "the bug names the outbox artifact");
  } finally {
    h.cleanup();
  }
});

test("#627 a probe-red repair that goes green is followed by exactly one re-probe of the repaired tree, and the night proceeds", async () => {
  const h = fixture();
  try {
    const gh = fakeGh();
    const prompts = [];
    const branches = [];
    let probes = 0;
    const probeSandbox = async (opts) => {
      branches.push(opts.branch);
      probes++;
      const red = probes === 1;
      const lines = (red ? PROBE_RED_OUTPUT : PROBE_GREEN_OUTPUT).split("\n");
      return {
        exec: async (command, { onLine } = {}) => {
          if (onLine) for (const line of lines) onLine(line);
          return { stdout: "", stderr: "", exitCode: red ? 1 : 0 };
        },
        close: async () => ({}),
      };
    };
    const run = fakeRun(h, [() => h.commitStaging("probe-red: deflake the rebase preview")], prompts);
    const { r, err } = await runQ(h, { gh, suiteGate: greenGate, probeSandbox, run });
    assert.equal(r.exitCode, 0, err);
    assert.equal(prompts.length, 1, "the repair session ran and no ticket session was needed (the queue is empty)");
    assert.match(prompts[0], /AFK probe-red repair session/);
    assert.match(prompts[0], /`probe-red: <what changed>`/);
    assert.equal(r.summary.landed, 1, "the repair's green landing counts as landed");
    assert.equal(probes, 2, "exactly one re-probe of the repaired tree");
    assert.notEqual(branches[0], branches[1], "the re-probe works a fresh throwaway branch");
    const lines = probeLines(err);
    assert.equal(lines.length, 2, "the launch prints the red probe and the re-probe");
    assert.match(lines[0], /· red · \d+s · failed: suite$/);
    assert.match(lines[1], /· green · \d+s$/);
    assert.match(err, /the probe-red repair landed via the boundary — the container probe runs once more on the repaired tree/);
    assert.equal(probeRecordOf(h).verdict, "green", "the record carries the re-probe's verdict");
    const report = readFileSync(join(h.dir, ".sandcastle", "outbox", "night.md"), "utf8");
    assert.match(report, /- P1 container probe: green in \d+s — after a probe-red repair \(first verdict red: suite; repair issue #400/);
    const subjects = h.git(["log", "--format=%s", "main"]).split("\n");
    assert.equal(subjects[0], "probe-red: deflake the rebase preview", "the repair landed through the boundary like anything else");
    assert.deepEqual(gh.closes, [], "the repair issue is never closed by the landing — its commits carry no #<n>: prefix");
  } finally {
    h.cleanup();
  }
});

test("#627 a repair that does not turn the container green is declared red: the night continues and the failing set is recorded for the boundary", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 7, title: "the ticket the night still works" }] });
    const prompts = [];
    let probes = 0;
    const probeSandbox = async () => {
      probes++;
      const red = probes === 1 || probes === 2;
      const lines = (red ? PROBE_RED_OUTPUT : PROBE_GREEN_OUTPUT).split("\n");
      return {
        exec: async (command, { onLine } = {}) => {
          if (onLine) for (const line of lines) onLine(line);
          return { stdout: "", stderr: "", exitCode: red ? 1 : 0 };
        },
        close: async () => ({}),
      };
    };
    const run = fakeRun(h, [() => h.commitStaging("probe-red: the repair that does not help"), () => h.commitStaging("#7: the ticket now works")], prompts);
    const { r, err } = await runQ(h, { gh, suiteGate: greenGate, probeSandbox, run });
    assert.equal(r.exitCode, 0, `a declared-red night does not stop: ${err}`);
    assert.equal(r.stopReason, "no unblocked, untried ticket");
    assert.equal(prompts.length, 2, "the repair session and then the ticket session — the night continued");
    assert.match(prompts[1], /#7/, "the second prompt is the ticket's");
    assert.match(err, /declared red for this night/);
    assert.match(err, /the container is still red after the repair \(suite\)/);
    assert.equal(probeLines(err).length, 2, "the launch's probe and its one re-probe");
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "known-container-red.json"), "utf8"));
    assert.equal(rec.version, 1);
    assert.deepEqual(rec.steps, ["suite"], "the declared baseline is the failing STEP set, recorded by the launcher");
    assert.deepEqual(rec.tests, ["vito/back-end"], "and the parsed failing tests, so a new one cannot hide behind an already-red step");
    assert.equal(rec.issueNumber, 400);
    assert.match(rec.decision, /a landing is refused if the container's failing set grows/);
    const report = readFileSync(join(h.dir, ".sandcastle", "outbox", "night.md"), "utf8");
    assert.match(report, /DECLARED RED container \(steps: suite, tests: vito\/back-end/);
    assert.equal(r.summary.landed, 2, "the repair landed and so did the ticket — the declared red is not a landing freeze");
    const subjects = h.git(["log", "--format=%s", "main"]).split("\n");
    assert.deepEqual(subjects.slice(0, 2), ["#7: the ticket now works", "probe-red: the repair that does not help"]);
  } finally {
    h.cleanup();
  }
});

test("#627 a capability-red probe files no probe-red repair issue and spends no session — an image gap is not session-repairable", async () => {
  const h = fixture();
  try {
    const gh = fakeGh();
    let ran = false;
    const { r } = await runQ(h, {
      gh,
      suiteGate: redGate,
      probeSandbox: async () => ({
        exec: async (command, { onLine } = {}) => {
          if (onLine) onLine("== canary");
          if (onLine) onLine("   FAIL canary — the step cannot run here: install a container environment that can run the suites (rebuild the image: bin/afk.sh)");
          return { stdout: "", stderr: "", exitCode: 1 };
        },
        close: async () => ({}),
      }),
      run: async () => {
        ran = true;
        return { iterations: [] };
      },
    });
    assert.equal(r.exitCode, 1);
    assert.equal(r.stopReason, "container probe red — no ticket session starts until the repair path has run");
    assert.equal(ran, false, "a capability refusal never spends a session");
    assert.deepEqual(probeRecordOf(h).failing.map((f) => f.outcome), ["capability"]);
    assert.deepEqual(gh.creates, [], "no repair issue and no strand bug — the capability refusal is reported, not queued");
  } finally {
    h.cleanup();
  }
});

test("#602 an unknown probe retries once and a second unknown is treated as red", async () => {
  const h = fixture();
  try {
    h.commitStaging("#7: stranded work");
    const gh = fakeGh();
    let ran = false;
    const branches = [];
    const probeSandbox = async (opts) => {
      branches.push(opts.branch);
      return {
        exec: async () => {
          throw new Error("docker: the exec died");
        },
        close: async () => ({}),
      };
    };
    const { r, err } = await runQ(h, {
      gh,
      suiteGate: redGate,
      probeSandbox,
      run: async () => {
        ran = true;
        return { iterations: [] };
      },
    });
    assert.equal(r.exitCode, 1);
    assert.equal(r.stopReason, "container probe unknown — treated as red — no ticket session starts until the repair path has run");
    assert.equal(ran, false);
    assert.match(err, /could not produce a verdict \(unknown: docker: the exec died\) — retrying once/);
    assert.equal(probeLines(err).length, 1, "the retry logs progress, the launch still prints exactly one probe line");
    assert.match(err, /^==> AFK probe: [0-9a-f]{12} · unknown · \d+s · no verdict after one retry( \(.*\))?$/m);
    const rec = probeRecordOf(h);
    assert.equal(rec.verdict, "unknown");
    assert.equal(rec.attempts.length, 2, "unknown retries exactly once");
    assert.notEqual(branches[0], branches[1], "the retry starts a fresh sandbox on a fresh branch");
    const create = gh.creates[0];
    assert.ok(create);
    assert.deepEqual(create.labels, ["ready-for-human"], "an unknown verdict is not session-repairable");
  } finally {
    h.cleanup();
  }
});

test("#602 an unknown probe whose retry lands green stands, and the night proceeds", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 186, title: "the work" }] });
    const prompts = [];
    const { r, err } = await runQ(h, {
      gh,
      probeGate: {
        argv: ["sh", "-c", "if [ -f .sandcastle/logs/probe-flag ]; then printf '== deps\\n   PASS deps\\n== suite\\n   PASS suite\\ncontract group: PASS — 2 cross-domain pins\\n'; exit 0; else mkdir -p .sandcastle/logs && touch .sandcastle/logs/probe-flag && sleep 3; fi"],
        timeoutSecs: 1,
      },
      probeSandbox: localExecProbeSandbox(h.dir),
      run: async (args) => {
        prompts.push(args.prompt);
        return { iterations: [{ sessionId: "s1" }] };
      },
    });
    assert.equal(r.exitCode, 0, "an unknown whose retry lands green lets the night proceed");
    assert.equal(prompts.length, 1);
    assert.match(err, /· green · \d+s$/m);
    const rec = probeRecordOf(h);
    assert.equal(rec.verdict, "green");
    assert.equal(rec.attempts.length, 2, "the record keeps both attempts");
  } finally {
    h.cleanup();
  }
});

test("#602 green-modulo-waivers: a valid waiver excuses the container-only failure, the report names it, and the night proceeds", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 186, title: "the work" }] });
    const prompts = [];
    writeFileSync(
      join(h.dir, "probe-waivers.json"),
      JSON.stringify({ waivers: [{ step: "workflows", reason: "the image baked before actionlint was pinned — tracked under #612", ticket: 612, expiry: "2099-12-31" }] }, null, 2) + "\n",
    );
    const { r, err } = await runQ(h, {
      gh,
      probeGate: {
        argv: ["sh", "-c", "printf '== workflows\\n   FAIL workflows — the step cannot run here: install actionlint: go install github.com/rhysd/actionlint/cmd/actionlint@latest\\n== suite\\n   PASS suite\\ncontract group: PASS — 2 cross-domain pins\\n'; exit 1"],
        timeoutSecs: 5,
      },
      probeSandbox: localExecProbeSandbox(h.dir),
      run: async (args) => {
        prompts.push(args.prompt);
        return { iterations: [{ sessionId: "s1" }] };
      },
    });
    assert.equal(r.exitCode, 0, "green-modulo-waivers proceeds");
    assert.equal(prompts.length, 1, "the night starts only once every unwaivered step is green");
    assert.match(err, /^==> AFK probe: [0-9a-f]{12} · green-modulo-waivers · \d+s · waived: workflows$/m, "the one line names each consumed waiver");
    const rec = probeRecordOf(h);
    assert.equal(rec.verdict, "green-modulo-waivers");
    assert.deepEqual(rec.waivers.consumed, [{ index: 0, step: "workflows", reason: "the image baked before actionlint was pinned — tracked under #612", ticket: 612, expiry: "2099-12-31", outcome: "capability" }]);
    assert.deepEqual(rec.failing, [], "nothing is unwaivered");
    const artifact = probeArtifactOf(h);
    assert.match(artifact, /verdict: `green-modulo-waivers@container-linux`/);
    assert.match(artifact, /- `workflows` \(capability\) — the image baked before actionlint was pinned — tracked under #612 \(#612, expires 2099-12-31\)/, "the report names the consumed waiver's reason, ticket and expiry");
  } finally {
    h.cleanup();
  }
});

test("#602 an expired waiver is refused at read time and the step's failure counts as red", async () => {
  const h = fixture();
  try {
    h.commitStaging("#7: stranded work");
    const gh = fakeGh();
    const prompts = [];
    writeFileSync(
      join(h.dir, "probe-waivers.json"),
      JSON.stringify({ waivers: [{ step: "suite", reason: "stale", ticket: 600, expiry: "2020-01-01" }] }, null, 2) + "\n",
    );
    const { r, err } = await runQ(h, {
      gh,
      suiteGate: redGate,
      probeSandbox: async () => ({
        exec: async (command, { onLine } = {}) => {
          if (onLine) for (const line of PROBE_RED_OUTPUT.split("\n")) onLine(line);
          return { stdout: "", stderr: "", exitCode: 1 };
        },
        close: async () => ({}),
      }),
      run: fakeRun(h, [], prompts),
    });
    assert.equal(r.exitCode, 1, "an expired waiver is not honored — the failure counts");
    assert.equal(r.stopReason, "probe-red repair refused (suite) — nothing published; the refusal is on issue #400");
    assert.equal(prompts.length, 1, "the refusal spends the one probe-red repair run — never a ticket session");
    assert.match(prompts[0], /AFK probe-red repair session/);
    assert.match(err, /the waiver file refused 1 entry: suite \(expired 2020-01-01 \(today \d{4}-\d{2}-\d{2}\)\) — refused waivers are not honored/);
    const rec = probeRecordOf(h);
    assert.equal(rec.verdict, "red");
    assert.deepEqual(rec.waivers.refusals, [{ index: 0, step: "suite", why: `expired 2020-01-01 (today ${new Date().toISOString().slice(0, 10)})` }]);
    assert.equal(rec.waivers.available, 0, "the refused entry never reaches the waiver pool");
  } finally {
    h.cleanup();
  }
});

test("#602 a waiver missing a required field is refused at read time", () => {
  const missing = parseWaivers(JSON.stringify({ waivers: [{ step: "workflows", reason: "no ticket", expiry: "2099-01-01" }] }));
  assert.deepEqual(missing.waivers, []);
  assert.deepEqual(missing.refusals, [{ index: 0, step: "workflows", why: "missing ticket" }]);

  const malformed = parseWaivers("{ not json");
  assert.deepEqual(malformed.waivers, []);
  assert.match(malformed.refusals[0].why, /not valid JSON/);

  const noArray = parseWaivers(JSON.stringify({ waiver: [] }));
  assert.match(noArray.refusals[0].why, /no waivers\[\] array/);

  const badTicket = parseWaivers(JSON.stringify({ waivers: [{ step: "suite", reason: "r", ticket: "612", expiry: "2099-01-01" }] }));
  assert.match(badTicket.refusals[0].why, /not a positive integer/);

  const good = parseWaivers(JSON.stringify({ waivers: [{ step: "suite", reason: "r", ticket: 612, expiry: "2099-01-01" }] }));
  assert.equal(good.refusals.length, 0);
  assert.equal(good.waivers.length, 1);
});

test("#602 a waiver excusing a host failure is itself a refusal — waivers are container-only", () => {
  const hostCensus = { suite: { outcome: "fail", install: null }, deps: { outcome: "pass", install: null } };
  const { waivers, refusals } = probeHostWaiverRefusals(
    [{ index: 0, step: "suite", reason: "r", ticket: 1, expiry: "2099-01-01" }, { index: 1, step: "deps", reason: "r", ticket: 2, expiry: "2099-01-01" }],
    hostCensus,
  );
  assert.deepEqual(waivers, [{ index: 1, step: "deps", reason: "r", ticket: 2, expiry: "2099-01-01" }], "the host-passing step's waiver stands");
  assert.deepEqual(refusals, [{ index: 0, step: "suite", why: "excuses a host failure (host census: fail) — waivers are container-only" }]);
});

test("#602 the differential classifies the four buckets, and the probe verdict consumes waivers by step", () => {
  const hostCensus = {
    deps: { outcome: "pass", install: null },
    comments: { outcome: "fail", install: null },
    secrets: { outcome: "pass", install: null },
    workflows: { outcome: "pass", install: null },
  };
  const containerCensus = {
    deps: { outcome: "pass", install: null },
    comments: { outcome: "pass", install: null },
    secrets: { outcome: "fail", install: null },
    suite: { outcome: "fail", install: null },
  };
  const diff = probeDifferential(hostCensus, containerCensus);
  assert.deepEqual(
    diff.map((d) => `${d.step}:${d.bucket}`),
    ["comments:host-only", "deps:pass-both", "secrets:container-only", "suite:container-only", "workflows:pass-both"],
    "only-container / only-host / both / passing-both are the four readings; a step neither census covers reads not-run on both sides and passes the differential",
  );

  const allPass = {
    deps: { outcome: "pass", install: null },
    comments: { outcome: "pass", install: null },
    secrets: { outcome: "pass", install: null },
    suite: { outcome: "pass", install: null },
  };
  const green = probeVerdict({ classification: { verdict: "green", kind: null, parsed: { census: allPass } }, waivers: [] });
  assert.equal(green.verdict, "green", "a green classification over an all-pass census stays green");

  const strictRed = probeVerdict({ classification: { verdict: "green", kind: null, parsed: { census: containerCensus } }, waivers: [] });
  assert.equal(strictRed.verdict, "red", "a status-0 classification whose census still records failures is red — the probe's floor is the census, not the exit code");

  const capabilityCensus = {
    deps: { outcome: "pass", install: null },
    comments: { outcome: "pass", install: null },
    secrets: { outcome: "capability", install: "install gitleaks: brew install gitleaks" },
    suite: { outcome: "pass", install: null },
  };
  const waived = probeVerdict({
    classification: { verdict: "red-capability", kind: "capability", step: "secrets", parsed: { census: capabilityCensus } },
    waivers: [{ index: 0, step: "secrets", reason: "r", ticket: 5, expiry: "2099-01-01" }],
  });
  assert.equal(waived.verdict, "green-modulo-waivers", "a waivered capability failure is excused");
  assert.deepEqual(waived.consumed.map((w) => w.step), ["secrets"]);

  const partiallyWaived = probeVerdict({
    classification: { verdict: "red-suite", kind: "suite", parsed: { census: containerCensus } },
    waivers: [{ index: 0, step: "suite", reason: "r", ticket: 5, expiry: "2099-01-01" }],
  });
  assert.equal(partiallyWaived.verdict, "red", "one unwaivered failure is red even with another step waived");
  assert.deepEqual(partiallyWaived.unwaivered.map((f) => f.step), ["secrets"]);
  assert.deepEqual(partiallyWaived.consumed.map((w) => w.step), ["suite"]);

  const unknown = probeVerdict({ classification: { verdict: "unknown", kind: "unknown", note: "killed at the bound", parsed: { census: {} } }, waivers: [] });
  assert.equal(unknown.verdict, "unknown");

  const blank = probeVerdict({ classification: { verdict: "green", kind: null, parsed: { census: {} } }, waivers: [] });
  assert.equal(blank.verdict, "green", "a status-0 run whose census is empty is the caller's classify step's problem, not the verdict's");
});

test("#602 the default probe gate is the whole-tree gate's executor form bounded by AFK_PROBE_TIMEOUT_SECS", () => {
  const gate = defaultProbeGate({});
  assert.deepEqual(gate.argv, ["npm", "run", "verify", "--", "--all", "--strict"]);
  assert.equal(gate.timeoutSecs, 1800, "the container run is bounded slower than the host's 600s default");
  const tuned = defaultProbeGate({ AFK_PROBE_TIMEOUT_SECS: "2400" });
  assert.equal(tuned.timeoutSecs, 2400);
  const bad = defaultProbeGate({ AFK_PROBE_TIMEOUT_SECS: "gibberish" });
  assert.equal(bad.timeoutSecs, 1800, "an unparsable bound falls back");
});

const candidateRecordOf = (h) => JSON.parse(readFileSync(join(h.dir, ".sandcastle", "landing-candidate.json"), "utf8"));

function plantCapture(h, tree) {
  const dir = join(h.dir, ".sandcastle", "logs", "coverage-capture");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${tree}.info`), "");
  writeFileSync(join(dir, `${tree}.json`), JSON.stringify({ tree, tip: tree, head: null, testedAt: "2026-01-01T00:00:00.000Z" }));
}
const candidateArtifactOf = (h) => readFileSync(join(h.dir, ".sandcastle", "outbox", "candidate.md"), "utf8");
const candidateLines = (err) => err.match(/^==> AFK candidate: .*$/gm) ?? [];

const onceRedShapeGate = {
  argv: ["bash", "-c", "if [ -f .sandcastle/logs/shape-flag ]; then exit 0; else mkdir -p .sandcastle/logs && touch .sandcastle/logs/shape-flag && echo 'CRITICAL src/hotspot.mjs:12 fn_ccn CCN 25 (was 20)' >&2; exit 1; fi"],
  timeoutSecs: 5,
};

const censusHostGate = (h) => ({
  gitVersion: "git version 2.39.5",
  bashVersion: "4.4",
  installArgv: [],
  testArgv: ["bash", "-c", `echo executed >> "${h.dir}/.sandcastle/logs/suite-count"; printf '${PROBE_GREEN_OUTPUT.replace(/\n/g, "\\n")}\\n'`],
  timeoutSecs: 5,
});

const routedCensusSandbox = (probeText, candidateText) => async (opts) => ({
  exec: async (command, { onLine } = {}) => {
    const text = opts.branch.startsWith("afk/candidate-") ? candidateText : probeText;
    if (onLine) for (const line of text.split("\n")) onLine(line);
    return { stdout: "", stderr: "", exitCode: text.includes("FAIL") ? 1 : 0 };
  },
  close: async () => ({}),
});

test("#604 candidateDifferential names the domain buckets over the two candidate censuses", () => {
  const d = candidateDifferential(
    { deps: { outcome: "pass" }, suite: { outcome: "fail" }, secrets: { outcome: "capability" }, health: { outcome: "pass" } },
    { deps: { outcome: "pass" }, suite: { outcome: "pass" }, secrets: { outcome: "capability" }, workflows: { outcome: "fail" } },
  );
  assert.deepEqual(d.map((x) => `${x.step}:${x.bucket}`), [
    "deps:pass-both", "health:host-not-run", "secrets:both", "suite:container-only", "workflows:host-only",
  ]);
  assert.deepEqual(candidateDifferential({ deps: { outcome: "pass" } }, null), [
    { step: "deps", container: "pass", host: "not-run", bucket: "host-not-run" },
  ], "a step the host never produced a verdict for is not a failure — it is missing evidence");
  assert.deepEqual(candidateDifferential(null, null), []);
});

test("#604 selectLandingCandidate: the staging tip verbatim when main hasn't moved, a same-tree strand is no candidate, and a conflicting rebase skips with the named why", () => {
  const h = fixture();
  try {
    assert.equal(selectLandingCandidate(h.dir).candidate, null);
    assert.match(selectLandingCandidate(h.dir).why, /afk\/staging does not exist/);

    h.commitStaging("#7: work");
    const direct = selectLandingCandidate(h.dir);
    assert.equal(direct.why, null);
    assert.equal(direct.candidate.rebased, false, "main hasn't moved — the staging tip itself is the candidate");
    assert.equal(direct.candidate.sha, h.rev(BRANCH));
    assert.equal(direct.candidate.tree, h.rev(`${h.rev(BRANCH)}^{tree}`));
    assert.equal(direct.candidate.mainTip, h.rev("main"));
    assert.equal(direct.candidate.mergeBase, h.rev("main"));
    h.git(["checkout", "-q", BRANCH]);
    h.git(["rm", "-q", "f-1.txt"]);
    h.git(["rm", "-q", "--cached", ".gitignore"]);
    h.git(["commit", "-q", "-m", "#7: reverted to main's tree"]);
    h.git(["checkout", "-q", "main"]);
    const sameTree = selectLandingCandidate(h.dir);
    assert.equal(sameTree.candidate, null);
    assert.match(sameTree.why, /same tree — nothing to pre-verify/, "a strand whose tip holds main's tree is nothing to pre-verify");

    h.commitMain("#9: main moved on");
    h.commitFixed(BRANCH, "the strand edits the shared file", "strand\n");
    h.commitFixed("main", "main edits the shared file", "main\n");
    const conflict = selectLandingCandidate(h.dir);
    assert.equal(conflict.candidate, null);
    assert.match(conflict.why, /conflicts/, "a conflicting rebase skips the phase — never a merge fight to force a candidate");
  } finally { h.cleanup(); }
});

test("#604 the landing candidate runs container-first, then the boundary's own whole-tree gate; one candidate line names both verdicts, and the landing reuses the recorded pass", async () => {
  const h = fixture();
  try {
    mkdirSync(join(h.dir, ".sandcastle", "logs"), { recursive: true });
    const stagingTip = h.commitStaging("#7: stranded work");
    const stagingTree = h.rev(`${stagingTip}^{tree}`);
    const mainTip = h.rev("main");
    const gh = fakeGh({ issues: [{ number: 7, title: "the work" }] });
    const sandboxes = [];
    const suiteExecutions = [];
    const { r, err } = await runQ(h, {
      gh,
      shapeGate: onceRedShapeGate,
      suiteGate: censusHostGate(h),
      probeGate: defaultProbeGate({}),
      probeSandbox: async (opts) => {
        sandboxes.push({ branch: opts.branch, baseBranch: opts.baseBranch });
        return routedCensusSandbox(PROBE_GREEN_OUTPUT, PROBE_GREEN_OUTPUT)(opts);
      },
      run: async () => ({ iterations: [{ sessionId: "s1" }] }),
    });
    suiteExecutions.push(...readFileSync(join(h.dir, ".sandcastle", "logs", "suite-count"), "utf8").trim().split("\n"));
    assert.equal(r.exitCode, 0, "a green candidate lets the night proceed");

    assert.equal(candidateLines(err).length, 1, "exactly one candidate line");
    assert.match(err, /^==> AFK candidate: [0-9a-f]{12} · container green · host green · \d+s\+\d+s · diagnostic$/m);

    const candidateCalls = sandboxes.filter((s) => s.branch.startsWith("afk/candidate-"));
    assert.equal(candidateCalls.length, 1, "one candidate container");
    assert.equal(candidateCalls[0].baseBranch, stagingTip, "the candidate container starts from the candidate sha");
    assert.equal(sandboxes.filter((s) => s.branch.startsWith("afk/probe-")).length, 1);

    assert.equal(suiteExecutions.length, 1, `the landing reuses the candidate's recorded pass instead of re-running the whole-tree gate (got ${suiteExecutions.length})`);
    const pass = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "last-suite-pass.json"), "utf8"));
    assert.equal(pass.tip, stagingTip);
    assert.equal(pass.head, mainTip);
    assert.equal(pass.tree, stagingTree, "the recorded pass names the exact tree it tested");
    assert.match(pass.testedAt, /T/);
  } finally { h.cleanup(); }
});

test("#604 the candidate record names the tree, both verdicts and both durations", async () => {
  const h = fixture();
  try {
    mkdirSync(join(h.dir, ".sandcastle", "logs"), { recursive: true });
    const stagingTip = h.commitStaging("#7: stranded work");
    const stagingTree = h.rev(`${stagingTip}^{tree}`);
    const mainTip = h.rev("main");
    const gh = fakeGh({ issues: [{ number: 7, title: "the work" }] });
    await runQ(h, {
      gh,
      shapeGate: onceRedShapeGate,
      suiteGate: censusHostGate(h),
      probeGate: defaultProbeGate({}),
      probeSandbox: routedCensusSandbox(PROBE_GREEN_OUTPUT, PROBE_GREEN_OUTPUT),
      run: async () => ({ iterations: [{ sessionId: "s1" }] }),
    });
    const rec = candidateRecordOf(h);
    assert.equal(rec.mode, "diagnostic", "the candidate run predicts, never authorizes");
    assert.equal(rec.candidate.sha, stagingTip);
    assert.equal(rec.candidate.tree, stagingTree);
    assert.equal(rec.candidate.stagingTip, stagingTip);
    assert.equal(rec.candidate.mainTip, mainTip);
    assert.equal(rec.candidate.rebased, false);
    assert.deepEqual(rec.verdicts, { container: "green", host: "green" });
    assert.ok(Number.isFinite(rec.durations.containerSecs) && rec.durations.containerSecs >= 0, "the record carries the container run's duration");
    assert.ok(Number.isFinite(rec.durations.hostSecs) && rec.durations.hostSecs >= 0, "the record carries the host run's duration");
    assert.equal(rec.budget.used, 2, "one container execution + one host execution");
    assert.equal(rec.budget.cap, CANDIDATE_BUDGET_CAP);
  } finally { h.cleanup(); }
});

test("#604 the candidate record carries the attempts and the artifact names the phases; the strand lands at the absorb session", async () => {
  const h = fixture();
  try {
    mkdirSync(join(h.dir, ".sandcastle", "logs"), { recursive: true });
    h.commitStaging("#7: stranded work");
    const gh = fakeGh({ issues: [{ number: 7, title: "the work" }] });
    const prompts = [];
    await runQ(h, {
      gh,
      shapeGate: onceRedShapeGate,
      suiteGate: censusHostGate(h),
      probeGate: defaultProbeGate({}),
      probeSandbox: routedCensusSandbox(PROBE_GREEN_OUTPUT, PROBE_GREEN_OUTPUT),
      run: async (args) => { prompts.push(args.prompt); return { iterations: [{ sessionId: "s1" }] }; },
    });
    const rec = candidateRecordOf(h);
    assert.deepEqual(rec.failing, []);
    assert.deepEqual(rec.preExisting, []);
    assert.equal(rec.container.attempts.length, 1);
    assert.match(rec.container.attempts[0].log, /candidate/);
    assert.equal(rec.host.reused, false);
    assert.equal(rec.host.census.suite.outcome, "pass");

    const artifact = candidateArtifactOf(h);
    assert.match(artifact, /mode: `diagnostic` — the candidate run predicts, never authorizes/);
    assert.match(artifact, /candidate tree: `[0-9a-f]{40}` — the afk\/staging tip verbatim \(main has not moved: merge base [0-9a-f]+ is main's tip\)/);
    assert.match(artifact, /container run \(system-full @container-linux\): `green` in \d+s — 1 attempt/);
    assert.match(artifact, /host run \(system-full @host-macos\): `green` — fresh run of the boundary's own whole-tree executor in \d+s/);
    assert.match(artifact, /whole-tree executions: 2 of 3 budgeted for the night/);
    assert.match(artifact, /launch baseline: `green@host-macos`/);
    assert.match(artifact, /launch probe: `green@container-linux`/);
    assert.match(artifact, /repair pending at run time: yes/);
    assert.match(artifact, /\| deps \| pass \| pass \| pass-both \|/);
    assert.match(artifact, /\| suite \| pass \| pass \| pass-both \|/);

    assert.equal(prompts.length, 1, "the absorb session runs after the green candidate");
    assert.ok(gh.closes.some((c) => c.number === 7), "the strand lands at the absorb session's boundary and the ticket closes");
  } finally { h.cleanup(); }
});

test("#604 a container-only candidate failure is noted, not a stop: the entry red is declared, the night's sessions start, and only a grown failing set may refuse a landing", async () => {
  const h = fixture();
  try {
    h.commitStaging("#7: regressed work");
    const gh = fakeGh({ issues: [{ number: 7, title: "the work" }] });
    let ran = false;
    const { r, err } = await runQ(h, {
      gh,
      shapeGate: onceRedShapeGate,
      suiteGate: censusHostGate(h),
      probeGate: defaultProbeGate({}),
      probeSandbox: routedCensusSandbox(PROBE_GREEN_OUTPUT, PROBE_RED_OUTPUT),
      run: async () => { ran = true; return { iterations: [] }; },
    });
    assert.equal(r.exitCode, 0, `a noted entry red does not stop the night: ${err}`);
    assert.equal(ran, true, "the entry red is a note, not an entry block — a session starts");

    assert.match(err, /^==> AFK candidate: [0-9a-f]{12} · container red · host not-run · \d+s\+0s · diagnostic · failed: suite \(container-only\)$/m);
    assert.match(err, /the landing candidate is red on the entry tree \(suite \(container-only\)\) — this is noted, not a reason to stop/);
    assert.match(err, /a landing is refused only when the container's failing set grows beyond \{ steps: \[suite\], tests: \[[^\]]*\] \}/);
    const rec = candidateRecordOf(h);
    assert.equal(rec.verdicts.container, "red");
    assert.equal(rec.verdicts.host, "not-run");
    assert.ok(rec.host.why.includes("pre-empts"), "the record says why the host run did not happen");
    assert.equal(rec.budget.used, 1, "the container red costs one execution; the host run is not spent");
    assert.deepEqual(rec.failing, [{ step: "suite", bucket: "container-only", container: "fail", host: "not-run" }]);
    assert.deepEqual(rec.preExisting, []);

    assert.equal(gh.creates.length, 0, "no merge-blocked bug is filed for a red that the night is allowed to work through");
    const declared = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "known-container-red.json"), "utf8"));
    assert.equal(declared.source, "landing candidate", "the record says which phase declared the red");
    assert.deepEqual(declared.steps, ["suite"], "the declared baseline is the candidate tree's failing step set");
    assert.match(declared.decision, /a landing is refused if the container's failing set grows/);

    const artifact = candidateArtifactOf(h);
    assert.match(artifact, /new failures \(absent from the launch baseline and probe\): suite \(container-only\)/);
    assert.match(artifact, /host run \(system-full @host-macos\): `not-run`/);

    const report = readFileSync(join(h.dir, ".sandcastle", "outbox", "night.md"), "utf8");
    assert.match(report, /the entry red is noted, not a stop \(steps: suite, tests: vito\/back-end\)/);
  } finally { h.cleanup(); }
});

test("#604 a host-side candidate failure is red: the boundary's own executor refuses and the night stops before any session", async () => {
  const h = fixture();
  try {
    h.commitStaging("#7: stranded work");
    const gh = fakeGh({ issues: [{ number: 7, title: "the work" }] });
    let ran = false;
    const { r, err } = await runQ(h, {
      gh,
      shapeGate: onceRedShapeGate,
      suiteGate: { gitVersion: "git version 2.39.5", bashVersion: "4.4", installArgv: [], testArgv: ["false"], timeoutSecs: 5 },
      probeGate: defaultProbeGate({}),
      probeSandbox: routedCensusSandbox(PROBE_GREEN_OUTPUT, PROBE_GREEN_OUTPUT),
      run: async () => { ran = true; return { iterations: [] }; },
    });
    assert.equal(r.exitCode, 1);
    assert.equal(r.stopReason, "landing candidate red — no ticket session starts until the repair path has run");
    assert.equal(ran, false);

    assert.match(err, /^==> AFK candidate: [0-9a-f]{12} · container green · host red · \d+s\+\d+s · diagnostic · failed: suite \(host-only\)$/m);
    const rec = candidateRecordOf(h);
    assert.deepEqual(rec.verdicts, { container: "green", host: "red" });
    assert.equal(rec.budget.used, 2);
    assert.equal(rec.host.refusal.kind, "suite", "the host refusal is the boundary's own executor form");
    assert.equal(rec.host.census, null, "a refused host run records no census — the differential reads host not-run");
    assert.deepEqual(rec.failing, [{ step: "suite", bucket: "host-only", container: "not-run", host: "fail" }]);
    const create = gh.creates[0];
    assert.ok(create);
    assert.match(create.body, /landing candidate red/);
  } finally { h.cleanup(); }
});

test("#604 a recorded pass with unchanged keys is reused: the host run costs 0 executions and the record says so", async () => {
  const h = fixture();
  try {
    const stagingTip = h.commitStaging("#7: stranded work");
    const stagingTree = h.rev(`${stagingTip}^{tree}`);
    const mainTip = h.rev("main");
    mkdirSync(join(h.dir, ".sandcastle"), { recursive: true });
    writeFileSync(join(h.dir, ".sandcastle", "last-suite-pass.json"), `${JSON.stringify({ tip: stagingTip, head: mainTip, tree: stagingTree, testedAt: "2026-01-01T00:00:00.000Z" }, null, 2)}\n`);
    plantCapture(h, stagingTree);
    const gh = fakeGh({ issues: [{ number: 7, title: "the work" }] });
    const suiteExecutions = [];
    const { r, err } = await runQ(h, {
      gh,
      shapeGate: onceRedShapeGate,
      suiteGate: censusHostGate(h),
      probeGate: defaultProbeGate({}),
      probeSandbox: routedCensusSandbox(PROBE_GREEN_OUTPUT, PROBE_GREEN_OUTPUT),
      run: async () => ({ iterations: [{ sessionId: "s1" }] }),
    });
    assert.equal(r.exitCode, 0);
    assert.match(err, /^==> AFK candidate: [0-9a-f]{12} · container green · host green · \d+s\+0s · diagnostic · host pass reused$/m);
    const rec = candidateRecordOf(h);
    assert.equal(rec.host.reused, true);
    assert.equal(rec.host.durationSecs, 0);
    assert.equal(rec.host.census.suite.outcome, "pass", "the reuse stands in for a host census over the container's step set");
    assert.equal(rec.budget.used, 1, "the reused pass costs no whole-tree execution");
    assert.deepEqual(rec.failing, []);
    assert.equal(suiteExecutions.length, 0, "the whole-tree gate never ran — both the candidate and the landing reused the recorded pass");
    assert.equal(existsSync(join(h.dir, ".sandcastle", "logs", "suite-count")), false, "the gate's counter file was never created");
    assert.match(candidateArtifactOf(h), /reused, 0 executions/);
  } finally { h.cleanup(); }
});

test("#604 the budget bounds the night at three whole-tree executions: two unknown container attempts still leave the host run, and the explicit container-unverified line stands in place of a green", async () => {
  const h = fixture();
  try {
    h.commitStaging("#7: stranded work");
    const gh = fakeGh({ issues: [{ number: 7, title: "the work" }] });
    const prompts = [];
    const branches = [];
    const { r, err } = await runQ(h, {
      gh,
      shapeGate: onceRedShapeGate,
      suiteGate: censusHostGate(h),
      probeGate: defaultProbeGate({}),
      probeSandbox: async (opts) => {
        branches.push(opts.branch);
        if (opts.branch.startsWith("afk/probe-")) return routedCensusSandbox(PROBE_GREEN_OUTPUT, PROBE_GREEN_OUTPUT)(opts);
        throw new Error("docker: the exec died");
      },
      run: async (args) => { prompts.push(args.prompt); return { iterations: [{ sessionId: "s1" }] }; },
    });
    assert.equal(r.exitCode, 0, "an unknown container does not stop the night — the host's authority stands");
    assert.equal(branches.filter((b) => b.startsWith("afk/candidate-")).length, 2, "the unknown container retried exactly once");
    assert.match(err, /could not produce a verdict \(unknown: the candidate sandbox could not start: docker: the exec died\) — retrying once/);
    assert.match(err, /^==> AFK candidate: [0-9a-f]{12} · container unknown · host green · \d+s\+\d+s · diagnostic · container unverified$/m);
    const rec = candidateRecordOf(h);
    assert.deepEqual(rec.verdicts, { container: "unknown", host: "green" });
    assert.equal(rec.container.attempts.length, 2);
    assert.equal(rec.budget.used, CANDIDATE_BUDGET_CAP, "two container attempts + the host run = the whole night's budget");
    assert.equal(rec.budget.cap, 3);
    assert.deepEqual(rec.budget.skipped, []);
    assert.match(candidateArtifactOf(h), /container unverified — the container run produced no verdict/);
    assert.equal(prompts.length, 1, "the absorb session still runs — the repair owns the strand");
    assert.ok(gh.closes.some((c) => c.number === 7), "the strand still lands on the host's authority");
  } finally { h.cleanup(); }
});

test("#604 no candidate: the phase skips with a named why, the record says so, and the night proceeds", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 186, title: "the work" }] });
    const prompts = [];
    const { r, err } = await runQ(h, {
      gh,
      probeGate: defaultProbeGate({}),
      probeSandbox: routedCensusSandbox(PROBE_GREEN_OUTPUT, PROBE_GREEN_OUTPUT),
      run: async (args) => { prompts.push(args.prompt); return { iterations: [{ sessionId: "s1" }] }; },
    });
    assert.equal(r.exitCode, 0);
    assert.equal(candidateLines(err).length, 0, "a skipped candidate prints no candidate line");
    assert.match(err, /AFK queue: no landing candidate — afk\/staging does not exist; the launch phases already judged the tree the sessions share\./);
    const rec = candidateRecordOf(h);
    assert.equal(rec.skipped.why, "afk/staging does not exist");
    assert.equal(rec.candidate, null);
    assert.equal(rec.mode, "diagnostic");
    assert.ok(rec.baseline && rec.probe, "the skip record still points at the launch phases' records");
    assert.match(candidateArtifactOf(h), /no candidate ran — afk\/staging does not exist/);
    assert.equal(prompts.length, 1, "the ticket session ran");
  } finally { h.cleanup(); }
});

test("#604 main moved: the candidate is staging rebased onto main's frozen tip in a throwaway worktree — the branch never moves", async () => {
  const h = fixture();
  try {
    mkdirSync(join(h.dir, ".sandcastle", "logs"), { recursive: true });
    const stagingTip = h.commitStaging("#7: stranded work");
    const stagingTree = h.rev(`${stagingTip}^{tree}`);
    const mainTip = h.commitMain("#9: main moved on");
    const gh = fakeGh({ issues: [{ number: 7, title: "the work" }] });
    const sandboxes = [];
    const { r, err } = await runQ(h, {
      gh,
      shapeGate: onceRedShapeGate,
      suiteGate: censusHostGate(h),
      probeGate: defaultProbeGate({}),
      probeSandbox: async (opts) => {
        sandboxes.push({ branch: opts.branch, baseBranch: opts.baseBranch });
        return routedCensusSandbox(PROBE_GREEN_OUTPUT, PROBE_GREEN_OUTPUT)(opts);
      },
      run: async () => ({ iterations: [{ sessionId: "s1" }] }),
    });
    assert.equal(r.exitCode, 0);
    const branchAfter = h.rev(BRANCH);
    assert.ok(branchAfter === null || branchAfter === stagingTip, "the candidate rebase never moves afk/staging (the boundary's own landing deletes it after the merge)");
    assert.match(err, /^==> AFK candidate: /m);
    const rec = candidateRecordOf(h);
    assert.equal(rec.candidate.rebased, true);
    assert.equal(rec.candidate.stagingTip, stagingTip);
    assert.equal(rec.candidate.mainTip, mainTip);
    assert.notEqual(rec.candidate.tree, stagingTree, "the candidate tree is the rebased tree, not the staging tip's");
    assert.equal(h.rev(`${rec.candidate.sha}^`), mainTip, "the candidate sits directly on main's frozen tip");
    const candidateCall = sandboxes.find((s) => s.branch.startsWith("afk/candidate-"));
    assert.equal(candidateCall.baseBranch, rec.candidate.sha, "the candidate container runs the rebased tree");
    assert.match(candidateArtifactOf(h), /rebased onto main's tip/);
  } finally { h.cleanup(); }
});

test("#604 a failure the launch phases already own is pre-existing: the candidate records it and the night proceeds", async () => {
  const h = fixture();
  try {
    mkdirSync(join(h.dir, ".sandcastle", "logs"), { recursive: true });
    h.commitStaging("#7: stranded work");
    writeFileSync(join(h.dir, "probe-waivers.json"), `${JSON.stringify({ waivers: [{ step: "suite", reason: "the container cannot run the suite yet", ticket: 999, expiry: "2999-12-31" }] }, null, 2)}\n`);
    const gh = fakeGh({ issues: [{ number: 7, title: "the work" }] });
    const prompts = [];
    const { r, err } = await runQ(h, {
      gh,
      shapeGate: onceRedShapeGate,
      suiteGate: censusHostGate(h),
      probeGate: defaultProbeGate({}),
      probeSandbox: routedCensusSandbox(PROBE_RED_OUTPUT, PROBE_RED_OUTPUT),
      run: async (args) => { prompts.push(args.prompt); return { iterations: [{ sessionId: "s1" }] }; },
    });
    assert.equal(r.exitCode, 0, "a pre-existing failure is never addressed by the candidate loop");
    const rec = candidateRecordOf(h);
    assert.equal(rec.verdicts.container, "green-modulo-waivers", "the same waiver the launch probe consumed covers the candidate's run");
    assert.deepEqual(rec.waivers.consumed.map((w) => w.step), ["suite"]);
    assert.equal(rec.waivers.available, 1);
    assert.deepEqual(rec.waivers.consumed.map((w) => w.step), ["suite"]);
    assert.deepEqual(rec.preExisting, [{ step: "suite", bucket: "container-only" }]);
    assert.deepEqual(rec.failing, []);
    assert.equal(rec.budget.used, 2, "the waived container failure does not pre-empt the host run");
    assert.deepEqual(rec.verdicts, { container: "green-modulo-waivers", host: "green" });
    assert.equal(rec.host.census.suite.outcome, "pass");
    assert.equal(prompts.length, 1);
    assert.match(candidateArtifactOf(h), /pre-existing failures \(already failed in the launch baseline\/probe — the launch's waivers own them; not addressed here\)/);
    assert.match(candidateArtifactOf(h), /`suite` \(container-only\)/);
  } finally { h.cleanup(); }
});
