import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cleanEnv, gateFixture } from "../gatefixture.mjs";

const TAP = (title) => `ok 1 - a\\nnot ok 2 - ${title}\\n1..2\\n# tests 2\\n# pass 1\\n# fail 1\\n# cancelled 0\\n`;
const failing = (title) => `process.stdout.write("${TAP(title)}");\nprocess.exit(1);\n`;
const flaky = (title) => `import { existsSync, writeFileSync } from "node:fs";\nif (existsSync("seen-once")) { process.stdout.write("ok 1 - a\\n1..1\\n# tests 1\\n# pass 1\\n# fail 0\\n# cancelled 0\\n"); process.exit(0); }\nwriteFileSync("seen-once", "1");\n${failing(title)}`;
const BASELINE_VERIFY = `if [ "$1" = --list ]; then echo suite; exit 0; fi
printf 'not ok 2 - old\\n' > "$VERIFY_LOG.host-0.log"
echo 'x'
`;

function git(root, argv) {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...argv], { cwd: root, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

function fixture(suiteGuard) {
  const root = gateFixture({
    prefix: "cezargate-lazy-",
    dirs: ["vito/cezar/lib", ".github/scripts", "tmp", "afk-run/src/afksync", "harness/lib"],
    files: {
      "afk-run/src/afksync/afksync-suitecfg.mjs": 'export const COVERAGE_CAPTURE_GLOBS = ["x.test.mjs"];\n',
      ".github/scripts/suite-guard.mjs": suiteGuard,
      ".github/scripts/suite-log-verdict.sh": "exit 0\n",
      ".github/scripts/verify-local.sh": BASELINE_VERIFY,
      "harness/lib/v8tolcov.mjs": 'import { writeFileSync } from "node:fs";\nwriteFileSync("coverage/js-lcov.info", "TN:\\n");\n',
      "package.json": JSON.stringify({ scripts: { gate: "x", verify: "bash .github/scripts/verify-local.sh" } }),
      ".gitignore": "tmp/\nscratch/\ncoverage/\nseen-once\n",
    },
  });
  git(root, ["init", "-q"]);
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "fork"]);
  writeFileSync(join(root, "tmp/fork.sha"), git(root, ["rev-parse", "HEAD"]) + "\n");
  return root;
}

function capture(root, extra = {}) {
  const busy = join(root, "busy-loadavg");
  writeFileSync(busy, "9.00 9.00 9.00 1/100 1\n");
  const env = { ...cleanEnv({ CEZAR_SLOTS: "1", CEZAR_LOADAVG_FILE: busy, CEZAR_SLOT_MAX_WAIT: "20", CEZAR_SLOT_POLL: "0.1", ...extra }), CEZAR_GATE_TMP: join(root, "scratch"), CEZAR_GATE_TMP_RESOLVED: "" };
  return spawnSync("bash", ["vito/cezar/cezar-gate.sh", "coverage-capture"], { cwd: root, encoding: "utf8", env });
}

test("a green capture never runs the baseline", () => {
  const root = fixture('process.stdout.write("ok 1 - a\\n1..1\\n# tests 1\\n# pass 1\\n# fail 0\\n# cancelled 0\\n");\n');
  const r = capture(root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!existsSync(join(root, "tmp/suite-baseline.txt")));
  assert.ok(!existsSync(join(root, "tmp/lazy-baseline-out.txt")));
});

test("flake policy: a failure that passes on the one confirmation re-run is not blamed on the change and costs no baseline", () => {
  const root = fixture(flaky("sometimes"));
  const r = capture(root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /treated as flaky/);
  assert.ok(!existsSync(join(root, "tmp/lazy-baseline-out.txt")));
});

test("attribution: a failure that repeats and also fails at the fork point is excused, the baseline run lazily at the fork sha", () => {
  const root = fixture(failing("old"));
  const r = capture(root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(readFileSync(join(root, "tmp/suite-baseline.txt"), "utf8"), /not ok 2 - old/);
});

test("attribution: a failure that repeats and is absent at the fork point, including a renamed test, is blamed on the change", () => {
  const root = fixture(failing("renamed old"));
  const r = capture(root);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /new failing tests since the baseline: renamed old/);
  assert.match(readFileSync(join(root, "tmp/suite-baseline.txt"), "utf8"), /not ok 2 - old/);
});

test("the workflow no longer runs the suite baseline up front", () => {
  const yaml = readFileSync("vito/cezar/afk-ticket.yaml", "utf8");
  assert.ok(!/cezar-gate\.sh suite-baseline/.test(yaml));
});

test("one slot: the lazy baseline runs inside the slot its parent gate holds instead of queueing for it", () => {
  const root = fixture(failing("old"));
  const r = capture(root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(readFileSync(join(root, "tmp/lazy-baseline-out.txt"), "utf8"), /running inside the slot held by/);
  assert.doesNotMatch(r.stdout + r.stderr, /gave up after/);
});

test("a starved slot queue exits 75 within CEZAR_SLOT_MAX_WAIT naming the slot dir and the holder", () => {
  const root = fixture(failing("old"));
  const dir = join(root, "held-slots");
  mkdirSync(dir);
  const holder = spawnSync("bash", ["-c", `. vito/cezar/lib/gate-slots.sh; CEZAR_SLOT_DIR="${dir}" slot_acquire >/dev/null; env -u CEZAR_SLOT_HELD bash -c 'CEZAR_SLOT_MAX_WAIT=1 CEZAR_SLOT_DIR="${dir}" bash vito/cezar/cezar-gate.sh coverage-capture; echo rc=$?'`], { cwd: root, encoding: "utf8", env: cleanEnv({ CEZAR_SLOTS: "1", CEZAR_SLOT_POLL: "0.1" }) });
  assert.match(holder.stdout + holder.stderr, /rc=75/);
  assert.match(holder.stdout + holder.stderr, new RegExp(`gave up after 1s.*${dir}`));
});
