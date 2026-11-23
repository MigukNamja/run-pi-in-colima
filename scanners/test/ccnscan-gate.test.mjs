/**
 * The census at the gate (#626): --ccn/--lines move the ceiling and --fail
 * refuses only when asked; the human table names every over-ceiling function
 * worst-first and closes with its counts; the shipped tree stays under it;
 * and the wiring — the mirror's `ccn` step, the push gate's GATE_STEPS,
 * test.yml, npm run gate and the gates inventory row — carries the census, so
 * a repo that ships the scanner without a caller fails here, not in a decade
 * of green pushes.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { REPO, ceilings, fixture, run, scanJson } from "./ccnscan-helpers.mjs";

test("the gate vocabulary: --ccn/--lines move the ceiling, and --fail refuses only when asked (#626 wires it)", () => {
  const report = run([fixture("else-if-chain")]);
  assert.equal(report.status, 0, "report-only is the default — the census is evidence until #626 wires it into the gate");
  assert.match(report.stdout, /\(nothing over the ceiling\)/, "grade is CCN 4 and under a ceiling of 10");

  const narrowed = run(["--ccn", "3", fixture("else-if-chain")]);
  assert.match(narrowed.stdout, /grade ccn=4 lines=10/, "--ccn 3 must surface grade, and the row states both numbers");

  const refused = run(["--fail", "--ccn", "3", fixture("else-if-chain")]);
  assert.equal(refused.status, 1, "--fail must exit 1 when a function is over the ceiling");

  const raised = run(["--fail", "--ccn", "4", "--lines", "10", fixture("else-if-chain")]);
  assert.equal(raised.status, 0, "the ceilings are inclusive: a function AT the ceiling is not over it");

  const quiet = run(["--ccn", String(ceilings().ccn), fixture("else-if-chain")]);
  assert.match(quiet.stdout, /\(nothing over the ceiling\)/, "under the ceiling the table says so rather than printing rows");
});

test("the human table names every over-ceiling function worst-first and closes with its counts", () => {
  const r = run([fixture("string-brace")]);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trimEnd().split("\n");
  const c = ceilings();
  assert.ok(lines[0].startsWith(`ccnscan — CCN > ${c.ccn} or > ${c.lines} lines`), "the header states the ceilings it applied");
  assert.match(lines.at(-1), /^files=1 functions=1 ccn-over=0 length-over=0$/, "the summary line carries files, functions and both over-ceiling counts");

  const ordered = run(["--all", fixture("else-if-chain")]).stdout.trimEnd().split("\n").slice(1, -1).map((l) => l.split(" ")[1]);
  assert.deepEqual(ordered, ["grade"], "a one-function fixture still prints exactly one row");
});

test("the shipped tree parses: every tracked first-party source is scanned and #622's named hotspots stay under the ceiling", () => {
  const scan = scanJson(REPO);
  assert.ok(scan.counts.files > 200, `expected the real tree to carry hundreds of sources, scanned ${scan.counts.files}`);
  assert.ok(scan.counts.functions > 3000, `expected thousands of functions, counted ${scan.counts.functions}`);

  const limit = ceilings();
  const over = new Map(
    scan.functions.filter((f) => f.ccn > limit.ccn || f.lines > limit.lines).map((f) => [`${f.path}:${f.name}`, f]),
  );
  for (const fixed of [
    ".github/scripts/domainslib/select.mjs:select",
    ".github/scripts/egresslib/denyplan.mjs:denyPlan",
    "afk-run/test/afkqueue/afkqueue-fakes.mjs:fakeGh",
    "afk-run/test/afkqueue/afkqueue-fakes.mjs:gh",
    "afk-run/test/afkqueue/afkqueue-runq.mjs:runQ",
  ]) {
    assert.ok(!over.has(fixed), `${fixed} was #622's named hotspot and #625/#635 brought it under the ceiling — if it is over again, the carve regressed`);
  }
  assert.ok(
    !scan.functions.some((f) => f.path.startsWith(".sandcastle/")),
    "the rendered twins under .sandcastle/ must never enter the census",
  );
});

test("#653: the wiring — the mirror's step, the hook's step list, test.yml, npm run gate and the gates row all carry the census", () => {
  const verify = readFileSync(resolve(REPO, ".github", "scripts", "verify-local.sh"), "utf8");
  const step = readFileSync(resolve(REPO, ".github", "scripts", "verifylocallib", "steps.sh"), "utf8");
  const hints = readFileSync(resolve(REPO, ".github", "scripts", "verifylocallib", "hints.sh"), "utf8");
  assert.match(
    verify,
    /STEPS=\(deps comments secrets assertions docscope workflows health ccn filelength prefixgroup depgraph reachability complexity suite runpath soft\)/,
    "the census sits with the other whole-tree shape steps, after the ratchet",
  );
  assert.match(verify, /ccn\) step_ccn ;;/, "the dispatch arm exists");
  assert.match(
    step,
    /python3 scanners\/src\/ccnscan\.py \. --fail/,
    "the step scans the whole tree and refuses with --fail — no diff scope, and no npm wrapper to swallow the flag",
  );
  assert.match(hints, /ccn\) printf '%s\\n' "install python3 \(the census is python3 and its standard library only\)"/, "the hint names the missing interpreter");
  const hook = readFileSync(resolve(REPO, ".githooks", "pre-push"), "utf8");
  assert.match(hook, /GATE_STEPS=\(comments secrets assertions docscope ccn filelength depgraph complexity suite runpath soft\)/, "the push gate runs the census for every committer");
  const workflow = readFileSync(resolve(REPO, ".github", "workflows", "test.yml"), "utf8");
  assert.match(workflow, /verify-local\.sh --only ccn --strict/, "test.yml runs the step fail-fast and strictly");
  const pkg = JSON.parse(readFileSync(resolve(REPO, "package.json"), "utf8"));
  assert.match(pkg.scripts.gate, /--only ccn/, "npm run gate is the push gate's command");
  const gates = readFileSync(resolve(REPO, "docs", "architecture", "gates.md"), "utf8");
  assert.match(gates, /^\| `ccn` \|/m, "the gates inventory carries the row that names this suite");
});
