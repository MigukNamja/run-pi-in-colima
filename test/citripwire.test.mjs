// Seam: #196 — branch protection on main requires the three check contexts
// (test / secret-scan / workflow-lint), but required status checks gate PR
// merges only, and this repo lands work by direct push (the #188 end-of-run
// sync ff-merges to main). A red main was therefore visible only when a
// human happened to look: the #179→#180 collision landed red and stayed red
// for two days. The tripwire in test.yml opens or updates ONE tracking issue
// ("[CI] main is red") on a failing push to main and closes it on the first
// green one.
//
// Two layers, mirroring the citestjob / suite-log-verdict split:
//   1. shape — the workflow must keep the two trip steps LAST in the job,
//      gated to push-to-main only, continue-on-error, wired to the default
//      token, with issues:write scoped to exactly this workflow; the script
//      must carry the fixed title marker, search before create, exclude PRs
//      from the search, close via PATCH, and never exit non-zero.
//   2. behaviour — the script is EXECUTED against a fake `gh` (the
//      suite-log-verdict precedent: a source-only check would still pass
//      with the decision tree broken): create vs comment vs dedupe vs close,
//      the PR/closed-state decoys in the REST list being ignored, and the
//      never-fails-the-workflow discipline (exit 0 even when gh dies).
//
// Misses: the runner's behaviour (gh present on the runner, the REST calls
// actually succeeding) — that is what the first red main shows in the
// tracker, and what the run link in the issue points back at.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const WORKFLOWS = join(ROOT, ".github", "workflows");
const TEST_YML = join(WORKFLOWS, "test.yml");
const SCRIPT = join(ROOT, ".github", "scripts", "main-red-tripwire.sh");
const REPO = "MigukNamja/run-pi-in-colima";
const MARKER = "[CI] main is red";

const readWorkflows = () =>
  readdirSync(WORKFLOWS).sort().map((name) => ({ name, text: readFileSync(join(WORKFLOWS, name), "utf8") }));

// ---------------------------------------------------------------------------
// Behaviour: the script against a fake `gh`.

// A fake gh that records every invocation (one JSON argv array per line) and
// serves the canned issues fixture for the list call. The jq filter is
// DERIVED from the program the script passes — the title literal is read out
// of it, and the PR guard and state=open filtering are applied only if the
// script asked for them — so a script that drops the guard or the state
// param sees the decoys and the assertions below go red.
const SHIM = `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.TRIPWIRE_RECORD, JSON.stringify(args) + "\\n");
if (process.env.TRIPWIRE_FAIL_GH === "1") {
  process.stderr.write("gh: simulated failure\\n");
  process.exit(1);
}
const jqAt = args.indexOf("--jq");
if (jqAt !== -1) {
  const prog = args[jqAt + 1] ?? "";
  const title = (prog.match(/== "([^"]+)"/) ?? [])[1];
  if (title === undefined) {
    process.stderr.write("fake gh: no title literal in the jq program\\n");
    process.exit(2);
  }
  const pathArg = args.find((a) => /^repos\\//.test(a)) ?? "";
  const openOnly = /[?&]state=open\\b/.test(pathArg);
  const prGuard = prog.includes(".pull_request == null");
  const issues = JSON.parse(fs.readFileSync(process.env.TRIPWIRE_FIXTURE, "utf8"));
  const hits = issues
    .filter((i) => (!openOnly || i.state === "open") && (!prGuard || !i.pull_request) && i.title === title)
    .map((i) => i.number)
    .sort((a, b) => a - b);
  if (hits.length > 0) process.stdout.write(hits.join("\\n") + "\\n");
}
process.exit(0);
`;

// A realistic slice of the REST /issues list: an unrelated issue, a CLOSED
// tracker (history from a previous red stretch), and a pull request wearing
// the tracker title — the list endpoint returns PRs too, and the shared
// number space makes a PR comment/close a real hazard.
const FIXTURE = (openTrackers) =>
  [
    { number: 90, title: "unrelated issue", state: "open" },
    { number: 91, title: MARKER, state: "closed" },
    ...openTrackers,
    { number: 302, title: MARKER, state: "open", pull_request: { url: `https://api.github.com/repos/${REPO}/pulls/302` } },
  ];

const fields = (argv) => {
  const out = {};
  for (let i = 0; i < argv.length - 1; i++) {
    if (argv[i] === "-f") {
      const kv = argv[i + 1];
      out[kv.slice(0, kv.indexOf("="))] = kv.slice(kv.indexOf("=") + 1);
    }
  }
  return out;
};
const methodOf = (argv) => argv[argv.indexOf("--method") + 1];
const CREATE_PATH = `repos/${REPO}/issues`;
// Every search call has no --method; every write does.
const writes = (calls) => calls.filter((c) => c.includes("--method"));
const pathOf = (argv) => argv.find((a) => /^repos\//.test(a));

function runTripwire(mode, { openTrackers = [], failGh = false, drop = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "tripwire-"));
  try {
    const bin = join(dir, "bin");
    mkdirSync(bin, { recursive: true });
    const record = join(dir, "calls.jsonl");
    const fixture = join(dir, "issues.json");
    writeFileSync(fixture, JSON.stringify(FIXTURE(openTrackers)));
    writeFileSync(join(bin, "gh"), SHIM, { mode: 0o755 });
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      TRIPWIRE_RECORD: record,
      TRIPWIRE_FIXTURE: fixture,
      TRIPWIRE_FAIL_GH: failGh ? "1" : "0",
      GITHUB_REPOSITORY: REPO,
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_RUN_ID: "424242",
      GITHUB_SHA: "0123456789abcdef0123456789abcdef01234567",
      GH_TOKEN: "the-default-github-token",
      FAILING_JOB: "npm-test",
    };
    for (const [k, v] of Object.entries(drop)) env[k] = v;
    const r = spawnSync("bash", [SCRIPT, mode], { encoding: "utf8", env });
    const calls = existsSync(record)
      ? readFileSync(record, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
      : [];
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("trip with no open tracker creates it, carrying the run link, failing job, and head sha", () => {
  const r = runTripwire("trip");
  assert.equal(r.status, 0, `the tripwire must never fail the workflow: ${r.stderr}`);
  assert.equal(r.calls.length, 2, `search then create: ${JSON.stringify(r.calls)}`);
  assert.ok(r.calls[0].includes("--jq"), "the search comes first");
  const w = writes(r.calls);
  assert.equal(w.length, 1, `exactly one write (the create): ${JSON.stringify(w)}`);
  const c = w[0];
  assert.equal(methodOf(c), "POST");
  assert.equal(pathOf(c), CREATE_PATH, `the create must hit the issues endpoint: ${JSON.stringify(c)}`);
  const f = fields(c);
  assert.equal(f.title, MARKER, "the fixed title marker is the search key — it must be exact");
  assert.match(f.body, /actions\/runs\/424242/, "the body must carry the run link");
  assert.match(f.body, /npm-test/, "the body must carry the failing job");
  assert.match(f.body, /0123456789abcdef/, "the body must carry the head sha");
});

test("trip with one open tracker comments on it — no create, no close", () => {
  const r = runTripwire("trip", { openTrackers: [{ number: 301, title: MARKER, state: "open" }] });
  assert.equal(r.status, 0);
  const w = writes(r.calls);
  assert.equal(w.length, 1, `search-before-create: the existing tracker is reused, not duplicated: ${JSON.stringify(w)}`);
  const c = w[0];
  assert.equal(methodOf(c), "POST");
  assert.equal(pathOf(c), `repos/${REPO}/issues/301/comments`, `the update is a comment on the tracker: ${JSON.stringify(c)}`);
  assert.match(fields(c).body, /Still red/);
  assert.match(fields(c).body, /actions\/runs\/424242/, "the comment carries this run's link");
  assert.ok(!r.calls.some((call) => call.some((a) => a === CREATE_PATH)), "never a second create");
  assert.ok(!r.calls.some((call) => methodOf(call) === "PATCH"), "a still-red run never closes the tracker");
});

test("trip with two open trackers repairs the invariant: oldest stays canonical, duplicate is closed", () => {
  // Fixture order is newest-first (the REST list's order): 305 is newer.
  const r = runTripwire("trip", {
    openTrackers: [
      { number: 305, title: MARKER, state: "open" },
      { number: 301, title: MARKER, state: "open" },
    ],
  });
  assert.equal(r.status, 0);
  const w = writes(r.calls);
  const byTarget = (n) => w.find((c) => pathOf(c)?.includes(`/issues/${n}`));
  assert.ok(byTarget(301) && byTarget(305), `both trackers are touched: ${JSON.stringify(w)}`);
  assert.match(fields(byTarget(301)).body, /Still red/, "the oldest tracker (lowest number) stays canonical and gets the run comment");
  assert.match(fields(byTarget(305)).body, /Duplicate/, "the newer tracker is named a duplicate");
  const close = w.find((c) => methodOf(c) === "PATCH");
  assert.ok(close, "the duplicate is closed");
  assert.equal(pathOf(close), `repos/${REPO}/issues/305`, "the newer duplicate is the one closed");
  assert.equal(fields(close).state, "closed");
  assert.ok(!r.calls.some((c) => c.some((a) => a === CREATE_PATH)), "never a third tracker");
});

test("recover with an open tracker comments 'green again' and closes it", () => {
  const r = runTripwire("recover", { openTrackers: [{ number: 301, title: MARKER, state: "open" }] });
  assert.equal(r.status, 0);
  const w = writes(r.calls);
  assert.equal(w.length, 2, `comment then close: ${JSON.stringify(w)}`);
  const [comment, close] = w;
  assert.equal(pathOf(comment), `repos/${REPO}/issues/301/comments`);
  assert.match(fields(comment).body, /green again/);
  assert.match(fields(comment).body, /actions\/runs\/424242/, "the closing comment names the run that recovered");
  assert.equal(methodOf(close), "PATCH");
  assert.equal(pathOf(close), `repos/${REPO}/issues/301`);
  assert.equal(fields(close).state, "closed");
});

test("recover with no open tracker is a silent no-op (every green push runs this)", () => {
  const r = runTripwire("recover");
  assert.equal(r.status, 0);
  assert.equal(writes(r.calls).length, 0, `search-only, no writes: ${JSON.stringify(r.calls)} — a green push must not touch the tracker`);
});

test("a failing gh never fails the workflow: exit 0, and a failed search refuses to create", () => {
  const trip = runTripwire("trip", { failGh: true });
  assert.equal(trip.status, 0, "the trip path must swallow the failure");
  assert.equal(writes(trip.calls).length, 0, "only the search ran — creating blind is how duplicates happen");
  const recover = runTripwire("recover", { failGh: true });
  assert.equal(recover.status, 0, "the recover path must swallow the failure too");
  assert.equal(writes(recover.calls).length, 0);
});

test("missing GITHUB_REPOSITORY or a bad mode does nothing and still exits 0", () => {
  for (const [mode, drop] of [["trip", { GITHUB_REPOSITORY: "" }], ["recover", { GITHUB_REPOSITORY: "" }], ["", {}], ["nonsense", {}]]) {
    const r = runTripwire(mode, { drop });
    assert.equal(r.status, 0, `mode=${JSON.stringify(mode)} must not fail the workflow`);
    assert.equal(r.calls.length, 0, `mode=${JSON.stringify(mode)} must not touch the tracker`);
  }
});

// ---------------------------------------------------------------------------
// Shape: the workflow's steps and the script's contract.

// The steps live at six-space indent under the job's `steps:`; a block runs
// from one `- name:` line to the next.
const steps = (() => {
  const lines = readFileSync(TEST_YML, "utf8").split("\n");
  const starts = lines.map((l, i) => (l.startsWith("      - name:") ? i : -1)).filter((i) => i >= 0);
  return starts.map((s, k) => lines.slice(s, starts[k + 1] ?? lines.length).join("\n"));
})();

test("test.yml grants issues:write to the default token — and no other workflow escalates", () => {
  const yml = readFileSync(TEST_YML, "utf8");
  assert.match(
    yml,
    /permissions:\s*\n\s*contents: read\s*\n\s*issues: write/,
    "the tripwire needs issues:write on the default token (#196) — no PAT, no new secrets",
  );
  for (const { name, text } of readWorkflows()) {
    if (name === "test.yml") continue;
    // #260: the push-straggler check closes landed-but-open issues — the same
    // default-token escalation as the tripwire, scoped to its own workflow.
    if (name === "straggler-close.yml") {
      assert.match(text, /issues:\s*write/, "the straggler workflow carries the same scoped escalation");
      continue;
    }
    assert.doesNotMatch(text, /issues:\s*write/, `${name} must stay read-only — the escalation is scoped to the tripwire's workflow alone`);
  }
});

test("two tripwire steps, gated push-to-main-only, continue-on-error, wired to the default token", () => {
  const trip = steps.find((s) => s.includes("main-red-tripwire.sh trip"));
  const recover = steps.find((s) => s.includes("main-red-tripwire.sh recover"));
  assert.ok(trip, "test.yml must have the trip step (open or update the tracker)");
  assert.ok(recover, "test.yml must have the recover step (comment and close on the first green push — an if:failure() step alone cannot close)");
  const guard = "github.event_name == 'push' && github.ref == 'refs/heads/main'";
  // Scope is push-to-main ONLY (#196): PRs and other branches must not touch
  // the tracker, in either direction.
  assert.match(trip, new RegExp(`if: failure\\(\\) && ${guard.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.match(recover, new RegExp(`if: success\\(\\) && ${guard.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  for (const [name, step] of [["trip", trip], ["recover", recover]]) {
    assert.match(step, /continue-on-error: true/, `the ${name} step must never fail the workflow further`);
    assert.match(step, /GH_TOKEN: \$\{\{ github\.token \}\}/, `the ${name} step must use the default token`);
  }
  assert.match(trip, /FAILING_JOB: \$\{\{ github\.job \}\}/, "the tracker must name the failing job");
  // The script call must resolve — a renamed script with a stale workflow
  // reference would ship a tripwire that only ever logs "bash: no such file".
  const called = trip.match(/run: bash (\S+) trip/)?.[1];
  assert.ok(called && existsSync(resolve(ROOT, called)), `the trip step's script must exist: ${called}`);
});

test("the trip steps are the LAST two steps of the job — they observe the run's outcome", () => {
  const tripAt = steps.findIndex((s) => s.includes("main-red-tripwire.sh trip"));
  const recoverAt = steps.findIndex((s) => s.includes("main-red-tripwire.sh recover"));
  const verdictAt = steps.findIndex((s) => s.includes("suite-log-verdict.sh"));
  assert.ok(tripAt > -1 && recoverAt > -1);
  assert.ok(tripAt > verdictAt && recoverAt > verdictAt, "the tripwire must come after the verdict step");
  assert.equal(recoverAt, steps.length - 1, "recover must be the job's last step");
  assert.equal(tripAt, steps.length - 2, "trip must come just before recover");
});

test("the tracker title is the fixed marker from #196, and the script never exits non-zero", () => {
  const src = readFileSync(SCRIPT, "utf8");
  assert.match(src, /TRACKER_TITLE='\[CI\] main is red'/, "the marker is the search key — a renamed title orphans the tracker");
  assert.doesNotMatch(src, /exit [1-9]/, "every exit must be 0 — the tripwire must never fail the workflow further");
  assert.doesNotMatch(src, /set -e\b/, "no set -e: a mid-flow failure must be logged and swallowed, not abort");
});

test("search-before-create: the REST list precedes the create, PRs excluded, recovery closes via PATCH", () => {
  const src = readFileSync(SCRIPT, "utf8");
  const listAt = src.indexOf("repos/$REPO/issues?state=open");
  assert.ok(listAt > -1, "the search must hit the REST issues list — the search API's index lags and could double-create");
  assert.match(src, /\.pull_request == null/, "the list returns PRs too — they must be excluded (shared number space)");
  const createAt = src.indexOf('--method POST "repos/$REPO/issues"');
  assert.ok(createAt > listAt, "the search must precede the create");
  assert.match(src, /refusing to create/, "a failed search must refuse to create — creating blind is how duplicates happen");
  assert.match(src, /--method PATCH "repos\/\$REPO\/issues\/\$1" -f state=closed/, "recovery closes via PATCH state=closed");
});

test("the tripwire cannot loop: no workflow listens to issue events", () => {
  for (const { name, text } of readWorkflows()) {
    assert.doesNotMatch(text, /^[\t ]*issues:\s*$/m, `${name} must not trigger on issue events — an issue-creating workflow listening to issues would loop (#196)`);
  }
});
