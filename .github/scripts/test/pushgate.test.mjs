/**
 * Seam: with no hosted CI (#413, #416, #1197) the push is the repo's
 * enforcement boundary. .githooks/pre-push delegates to
 * .github/scripts/verify-local.sh --strict for the comment gate, the secret
 * scan, the complexity baseline and the change-scoped suite, for every
 * committer, and blocks on any of them refusing — including when a tool is
 * simply missing, since no runner will pick the check up afterwards. The
 * suite's scoped-vs-whole-tree choice is the planner's one-line answer
 * (.github/scripts/domains.mjs plan --fallback-all): exactly
 * `scoped` on exit 0 narrows the run to the touched domains, and anything
 * else — a non-zero exit, a malformed answer, a spawn failure, a merge base
 * that will not resolve — runs the whole tree, never a skip.
 * These tests drive the hook as git does, through stdin, over a throwaway
 * repo with stub tools and a fixture manifest, so the assertions are about
 * which steps run, in which order, what the planner selects, and what a
 * human is told when one refuses. The fixture's PATH is sanitised to the
 * stub bin plus a fixture dir that symlinks the node running the test
 * (#463): the comment step invokes bare node, so the interpreter under test
 * must be the one the gate finds, without dragging in the node binary's own
 * directory or /usr/local/bin — either would leak a system-installed
 * gitleaks (image-baked since #497) into the missing-tool simulations.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cpTree } from "../../../harness/lib/cptree.mjs";
const ROOT = join(import.meta.dirname, "..", "..", "..");
const HOOK = join(ROOT, ".githooks", "pre-push");
const VERIFY = join(ROOT, ".github", "scripts", "verify-local.sh");
const BASH = spawnSync("bash", ["-c", "command -v bash"], { encoding: "utf8" }).stdout.trim();

let FIXTURE_NODE_BIN = null;
function fixtureNodeBin() {
  if (!FIXTURE_NODE_BIN) {
    FIXTURE_NODE_BIN = mkdtempSync(join(tmpdir(), "pushgate-node-"));
    symlinkSync(process.execPath, join(FIXTURE_NODE_BIN, "node"));
  }
  return FIXTURE_NODE_BIN;
}
const STUB_GITLEAKS = `#!/usr/bin/env bash\nprintf 'gitleaks %s\\n' "$*" >> "$FAKE_CALLS"\nexit "\${FAKE_GITLEAKS_RC:-0}"\n`;
const STUB_NPM = `#!/usr/bin/env bash\nprintf 'npm %s\\n' "$*" >> "$FAKE_CALLS"\nprintf 'stub complexity\\n'\nexit "\${FAKE_NPM_RC:-0}"\n`;
const STUB_SUITE = [
  "#!/usr/bin/env bash",
  'name="$1"',
  'flagdir="$2"',
  'printf \'%s\\n\' "$name" >> "$SUITE_CALLS"',
  'if [ -f "$flagdir/.suite-fail" ]; then',
  '  printf \'not ok 1 - %s fixture suite refused\\n\' "$name"',
  '  printf \'# tests 1\\n\'',
  '  printf \'# fail 1\\n\'',
  "  exit 1",
  "fi",
  'printf \'ok 1 - %s fixture suite ran\\n\' "$name"',
  "printf '# tests 1\\n'",
  "printf '# pass 1\\n'",
  "printf '# fail 0\\n'",
  "",
].join("\n");
const DOMAIN_SCRIPTS = ["domains.mjs", "suite-guard.mjs", "suite-heartbeat.mjs", "suite-log-verdict.sh", "deps-satisfied.mjs", "egress-deny.mjs", "assertions-gate.mjs", "docscopegate.mjs", "assertions-vetted.json", "assertions-allowlist.json"];
const FIXTURE_MANIFEST = {
  version: 1,
  globalTriggers: ["domains.json", "package.json", ".githooks/", ".github/"],
  exempt: [],
  contractSuites: [{ path: "test/contract-pin.test.mjs", because: "the fixture's cross-domain pin" }],
  domains: [
    {
      name: "app",
      purpose: "the fixture's first domain",
      paths: ["app.mjs", "src/"],
      suite: [{ command: "bash .github/scripts/suite-stub.sh app src", tap: true, bite: false, rootGlobs: [] }],
      requires: [],
    },
    {
      name: "tool",
      purpose: "the fixture's second domain",
      paths: ["tool/"],
      suite: [{ command: "bash .github/scripts/suite-stub.sh tool tool", tap: true, bite: false, rootGlobs: [] }],
      requires: [],
    },
    {
      name: "host",
      purpose: "the fixture's test-harness domain",
      paths: ["test/", "harness/"],
      suite: [{ command: "bash .github/scripts/suite-stub.sh host test", tap: true, bite: false, rootGlobs: [] }],
      requires: [],
    },
  ],
};

const gitIn = (dir) => (...args) => {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
};

let BASE_TREE = null;
function baseTree() {
  if (!BASE_TREE) {
    BASE_TREE = mkdtempSync(join(tmpdir(), "pushgate-base-"));
    buildTree(BASE_TREE, {});
    process.on("exit", () => rmSync(BASE_TREE, { recursive: true, force: true }));
  }
  return BASE_TREE;
}

function buildTree(dir, opts) {
  const g = gitIn(dir);
  g("init", "-q", "-b", "main");
  g("config", "user.email", "test@example.com");
  g("config", "user.name", "Test");
  g("config", "commit.gpgsign", "false");
  g("config", "core.hooksPath", ".githooks");

  cpTree(HOOK, join(dir, ".githooks", "pre-push"));
  chmodSync(join(dir, ".githooks", "pre-push"), 0o755);
  mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
  cpTree(VERIFY, join(dir, ".github", "scripts", "verify-local.sh"));
  for (const script of DOMAIN_SCRIPTS) cpTree(join(ROOT, ".github", "scripts", script), join(dir, ".github", "scripts", script)); writeFileSync(join(dir, ".github", "scripts", "doc-scope.json"), JSON.stringify({ paths: [], adrCitations: 1000000 }));
  cpTree(join(ROOT, ".github", "scripts", "assertionslib"), join(dir, ".github", "scripts", "assertionslib"), { recursive: true });
  cpTree(join(ROOT, ".github", "scripts", "domainslib"), join(dir, ".github", "scripts", "domainslib"), { recursive: true });
  cpTree(join(ROOT, ".github", "scripts", "egresslib"), join(dir, ".github", "scripts", "egresslib"), { recursive: true });
  cpTree(join(ROOT, ".github", "scripts", "verifylocallib"), join(dir, ".github", "scripts", "verifylocallib"), { recursive: true }); cpTree(join(ROOT, ".github", "scripts", "suite-tmpdir.mjs"), join(dir, ".github", "scripts", "suite-tmpdir.mjs")); appendFileSync(join(dir, ".github", "scripts", "verifylocallib", "steps.sh"), "\nstep_runpath() { printf '   runpath stubbed\\n'; }\nstep_depgraph() { printf '   depgraph stubbed\\n'; }\n");
  writeFileSync(join(dir, ".github", "scripts", "suite-stub.sh"), STUB_SUITE);
  chmodSync(join(dir, ".github", "scripts", "suite-stub.sh"), 0o755);
  mkdirSync(join(dir, "harness", "lib"), { recursive: true }); mkdirSync(join(dir, "test"), { recursive: true });
  cpTree(join(ROOT, "harness", "lib", "netguard.cjs"), join(dir, "harness", "lib", "netguard.cjs"));
  cpTree(join(ROOT, "scanners", "src", "ccnscan.py"), join(dir, "scanners", "src", "ccnscan.py"));
  for (const name of readdirSync(join(ROOT, "scanners", "src", "ccnscanlib")).filter((n) => n.endsWith(".py")))
    cpTree(join(ROOT, "scanners", "src", "ccnscanlib", name), join(dir, "scanners", "src", "ccnscanlib", name));
  writeFileSync(join(dir, "test", "contract-pin.test.mjs"), 'import { test } from "node:test";\ntest("contract pin", () => {});\n');
  mkdirSync(join(dir, "comment-gate", "src", "nocomments"), { recursive: true });
  cpTree(join(ROOT, "comment-gate", "src", "nocomments.mjs"), join(dir, "comment-gate", "src", "nocomments.mjs"));
  cpTree(join(ROOT, "comment-gate", "src", "nocomments"), join(dir, "comment-gate", "src", "nocomments"), { recursive: true });
  writeFileSync(join(dir, "domains.json"), `${JSON.stringify(opts.manifest ?? FIXTURE_MANIFEST, null, 2)}\n`);

  writeFileSync(join(dir, "app.mjs"), "export const BASE = 1;\n");
  const seeded = spawnSync("python3", [join(ROOT, "scanners", "src", "ccnscan.py"), dir, "--rebaseline", "--reset", "--grew-because", "the fixture's first baseline"], { encoding: "utf8" });
  assert.equal(seeded.status, 0, `the fixture tree's ratchet baseline: ${seeded.stderr}`);
  const seededFunctions = spawnSync("python3", [join(ROOT, "scanners", "src", "ccnscan.py"), dir, "--rebaseline-functions", "--reset", "--grew-because", "the fixture's first function ratchet"], { encoding: "utf8" });
  assert.equal(seededFunctions.status, 0, `the fixture tree's function ratchet: ${seededFunctions.stderr}`);
  g("add", "-A");
  g("commit", "-q", "-m", "base");
  g("update-ref", "refs/remotes/origin/main", g("rev-parse", "HEAD").trim());
}

function withRepo(fn, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pushgate-"));
  const bin = mkdtempSync(join(tmpdir(), "pushgate-bin-"));
  const home = mkdtempSync(join(tmpdir(), "pushgate-home-"));
  const calls = join(home, "fake-calls");
  const suiteCalls = join(home, "suite-calls");
  const g = gitIn(dir);
  try {
    for (const [name, body] of [["gitleaks", STUB_GITLEAKS], ["npm", STUB_NPM]]) { writeFileSync(join(bin, name), body); chmodSync(join(bin, name), 0o755); }
    if (opts.manifest) buildTree(dir, opts);
    else cpTree(baseTree(), dir, { recursive: true });
    return fn({ dir, bin, home, calls, suiteCalls, g, commit: (msg, files) => {
      const shq = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
      const writes = Object.entries(files)
        .map(([path, body]) => `mkdir -p ${shq(join(dir, path, ".."))} && printf '%s' ${shq(body)} > ${shq(join(dir, path))}`)
        .join(" && ");
      if (writes) {
        const w = spawnSync("bash", ["-c", writes], { encoding: "utf8" });
        assert.equal(w.status, 0, w.stderr);
      }
      g("add", "-A");
      g("commit", "-q", "-m", msg);
      return g("rev-parse", "HEAD").trim();
    } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}

function pushEnv(repo, extra = {}) {
  const { __PATH__, ...rest } = extra;
  return {
    ...process.env,
    HOME: repo.home,
    PATH: __PATH__ ?? `${repo.bin}:${fixtureNodeBin()}:/usr/bin:/bin`,
    FAKE_CALLS: repo.calls,
    SUITE_CALLS: repo.suiteCalls,
    RPI_TEST_EGRESS: "1",
    ...rest,
  };
}

function push(repo, stdin = "", env = {}) {
  const r = spawnSync(BASH, [join(repo.dir, ".githooks", "pre-push")], {
    cwd: repo.dir,
    encoding: "utf8",
    input: stdin,
    env: pushEnv(repo, env),
  });
  const out = `${r.stdout || ""}${r.stderr || ""}`;
  const readOrEmpty = (f) => { try { return readFileSync(f, "utf8"); } catch { return ""; } };
  return { status: r.status, out, calls: readOrEmpty(repo.calls), suiteCalls: readOrEmpty(repo.suiteCalls) };
}

function stubPlanner(repo) {
  const scripts = join(repo.dir, ".github", "scripts");
  renameSync(join(scripts, "domains.mjs"), join(scripts, "domains.real.mjs"));
  writeFileSync(
    join(scripts, "domains.mjs"),
    [
      "#!/usr/bin/env node",
      'import { spawnSync } from "node:child_process";',
      'import { fileURLToPath } from "node:url";',
      'if (process.argv[2] === "plan" && process.argv.includes("--fallback-all")) {',
      '  process.stdout.write(process.env.FAKE_PLAN_OUT ?? "");',
      '  process.exit(Number(process.env.FAKE_PLAN_RC ?? 0));',
      "}",
      'const real = fileURLToPath(new URL("./domains.real.mjs", import.meta.url));',
      'const r = spawnSync(process.execPath, [real, ...process.argv.slice(2)], { stdio: "inherit" });',
      "process.exit(r.status ?? 1);",
      "",
    ].join("\n"),
  );
  const seeded = spawnSync("python3", [join(ROOT, "scanners", "src", "ccnscan.py"), repo.dir, "--rebaseline"], { encoding: "utf8" });
  assert.equal(seeded.status, 0, `the stubbed tree's ratchet baseline: ${seeded.stderr}`);
  const seededFunctions = spawnSync("python3", [join(ROOT, "scanners", "src", "ccnscan.py"), repo.dir, "--rebaseline-functions", "--reset", "--grew-because", "the stubbed tree's first function ratchet"], { encoding: "utf8" });
  assert.equal(seededFunctions.status, 0, `the stubbed tree's function ratchet: ${seededFunctions.stderr}`);
}

test("#416: a clean push runs the comment gate, the secret scan, the assertion floor, complexity and the scoped suite, then lets the push through", () => {
  withRepo((repo) => {
    repo.commit("a clean change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const r = push(repo);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /pre-push: gating origin\/main\.\.HEAD \(1 commit\(s\)\) — comments secrets assertions docscope ccn filelength depgraph complexity suite runpath soft/);
    assert.match(r.out, /PASS comments/);
    assert.match(r.out, /PASS secrets/);
    assert.match(r.out, /PASS assertions/);
    assert.match(r.out, /PASS filelength/);
    assert.match(r.out, /PASS complexity/);
    assert.match(r.out, /PASS suite/);
    assert.match(r.calls, /gitleaks git --redact --log-opts [0-9a-f]{40}\.\.HEAD \./, "the scan covers exactly the pushed range");
    assert.match(r.calls, /npm run --silent complexity/, "the baseline gate runs");
    assert.match(r.out, /repowise-gate: skipped/, "the shape ratchet stays advisory about environment");
  });
});

test("#644: a one-domain diff stays scoped — the real planner answers scoped, the untouched domain's suite never runs", () => {
  withRepo((repo) => {
    repo.commit("a tool change", { "tool/x.mjs": "export const T = 1;\n" });
    const r = push(repo);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /pre-push: suite scoped — the planner scoped the suite to the touched domains/);
    assert.match(r.out, /PASS suite/);
    assert.match(r.out, /plan: domains: plan --fallback-all — no global trigger and no harness path is touched/, "the planner's reason is forwarded");
    assert.match(r.suiteCalls, /tool/, "the touched domain's suite ran");
    assert.doesNotMatch(r.suiteCalls, /app|host/, "an untouched domain's suite must not run at push");
  });
});

test("#644: a failing domain in a scoped run blocks the push and names the domain, its log and the re-run command", () => {
  withRepo((repo) => {
    repo.commit("break the app suite", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n", "src/.suite-fail": "1\n" });
    const r = push(repo);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /pre-push: suite scoped — the planner scoped the suite to the touched domains/);
    assert.match(r.out, /FAIL app — bash \.github\/scripts\/suite-stub\.sh app src exited 1/, "the refusing domain is named");
    assert.match(r.out, /log {2}\S+/, "the TAP log path is named");
    assert.match(r.out, /npm run verify -- --strict --only comments --only secrets --only assertions --only docscope --only ccn --only filelength --only depgraph --only complexity --only suite/, "the re-run command is the one the hook ran");
    assert.match(r.out, /A suite failure is a refusal, full stop/, "the refusal separates a red test from a planning escalation");
    assert.doesNotMatch(r.out, /--no-verify/, "no bypass is suggested");
  });
});

test("#644: a plan that cannot answer — an unowned path — runs the whole tree, and a red whole-tree run still blocks", () => {
  withRepo((repo) => {
    repo.commit("an unowned file and a broken tool suite", { "mystery.txt": "x\n", "tool/.suite-fail": "1\n" });
    const r = push(repo);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /plan: domains: no domain owns mystery\.txt/, "the planner's reason is forwarded");
    assert.match(r.out, /pre-push: suite --all — the planner could not answer/);
    assert.match(r.suiteCalls, /tool/, "--all runs the untouched domain too");
    assert.match(r.out, /FAIL tool/, "a red run blocks no matter how it was selected");
    assert.match(r.out, /The suite ran the whole tree \(--all — the planner could not answer\) and still refused: the failure is real\./);
  });
});

test("#644: a zero-exit planner answer that is not exactly the token runs the whole tree — empty, extra line, unknown token", () => {
  for (const [name, stdout] of [["empty", ""], ["an extra line", "scoped\nextra\n"], ["an unknown token", "maybe\n"]]) {
    withRepo((repo) => {
      stubPlanner(repo);
      repo.commit("a scoped change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
      const r = push(repo, "", { FAKE_PLAN_OUT: stdout, FAKE_PLAN_RC: "0" });
      assert.equal(r.status, 0, `${name}: ${r.out}`);
      assert.match(r.out, /pre-push: suite --all/, `${name}: a malformed answer must select the whole tree`);
      assert.match(r.suiteCalls, /tool/, `${name}: the whole tree ran, untouched domain included`);
    });
  }
});

test("#644: every escalation trigger selects the whole tree — a global trigger, the suite's own harness, a missing merge base", () => {
  withRepo((repo) => {
    repo.commit("a global trigger", { "package.json": "{}\n" });
    const r = push(repo);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /pre-push: suite --all — the planner escalated to the whole tree/);
    assert.match(r.suiteCalls, /tool/, "the untouched domain ran under --all");
  });
  withRepo((repo) => {
    repo.commit("a harness touch", { "harness/lib/probe.cjs": "x\n" });
    const r = push(repo);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /pre-push: suite --all — the planner escalated to the whole tree/);
    assert.match(r.suiteCalls, /tool/, "the untouched domain ran under --all");
  });
  withRepo((repo) => {
    repo.commit("a scoped change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const orphan = spawnSync("git", ["commit-tree", repo.g("rev-parse", "HEAD^{tree}").trim(), "-m", "orphan root"], {
      cwd: repo.dir,
      encoding: "utf8",
    });
    assert.equal(orphan.status, 0, orphan.stderr);
    repo.g("update-ref", "refs/remotes/origin/main", orphan.stdout.trim());
    const r = push(repo);
    assert.match(r.out, /pre-push: suite --all — no merge base with origin\/main resolves — the whole tree runs/);
    assert.match(r.suiteCalls, /tool/, "the whole tree ran despite the unresolvable base");
    assert.equal(r.status, 1, r.out, "the comment gate cannot resolve the range either — the push refuses fail-closed");
  });
});

test("#650: the hook never takes an outer run's VERIFY_LOG as its log base — an inherited path truncated the host domain's live TAP mid-run", () => {
  withRepo((repo) => {
    const scratch = mkdtempSync(join(tmpdir(), "pushgate-outer-"));
    const log = join(scratch, "verify-local.log");
    const outer = "SENTINEL OUTER TAP BODY\n# tests 1\n# pass 1\n";
    writeFileSync(`${log}.host-0.log`, outer);
    repo.commit("a global trigger", { "package.json": "{}\n" });
    const r = push(repo, "", { VERIFY_LOG: log });
    assert.equal(r.status, 0, r.out);
    assert.match(r.suiteCalls, /host/, "the whole tree ran, the host fixture suite included");
    assert.equal(readFileSync(`${log}.host-0.log`, "utf8"), outer, "the outer run's per-domain log survives the hook's run byte for byte");
    assert.deepEqual(readdirSync(scratch), ["verify-local.log.host-0.log"], "the hook's run writes no log beside the outer run's");
    rmSync(scratch, { recursive: true, force: true });
  });
});

test("#644: a missing node blocks as a FAIL naming the install line — a did-not-run gate outcome is a failure", () => {
  withRepo((repo) => {
    repo.commit("a change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const r = push(repo, "", { __PATH__: `${repo.bin}:/usr/bin:/bin` });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /pre-push: suite --all — the planner could not answer/, "a spawn failure selects the whole tree");
    assert.match(r.out, /FAIL suite — the step cannot run here: install node \(the suite's runtime\) and bash 4\.2\+/);
    assert.ok(!/SKIP suite/.test(r.out), "the strict run never turns a missing runtime into a skip");
  });
});

test("#644: a bash older than 4.2 blocks the suite as a FAIL naming the install line", () => {
  withRepo((repo) => {
    repo.commit("a change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const oldbash = join(repo.bin, "bash3");
    writeFileSync(oldbash, "#!/usr/bin/env bash\nprintf '3.2'\n");
    chmodSync(oldbash, 0o755);
    const r = push(repo, "", { VERIFY_SUITE_BASH: oldbash });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL suite — the step cannot run here: install node \(the suite's runtime\) and bash 4\.2\+/);
    assert.match(r.out, /install bash 4\.2\+: brew install bash \(macOS ships 3\.2 at \/bin\/bash; the tracer needs BASH_XTRACEFD\)/);
    assert.ok(!/SKIP suite/.test(r.out));
  });
});

test("#644: a missing declared dependency blocks with the hint and the one-time --only deps repair", () => {
  const manifest = structuredClone(FIXTURE_MANIFEST);
  manifest.domains.find((d) => d.name === "tool").requires = [{ path: "tool/node_modules", hint: "echo provisioning-hint" }];
  withRepo((repo) => {
    repo.commit("touch the tool", { "tool/x.mjs": "export const T = 1;\n" });
    const r = push(repo);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL tool — tool\/node_modules is missing \(echo provisioning-hint\)/, "the missing path and its hint are named");
    assert.match(r.out, /bash \.github\/scripts\/verify-local\.sh --only deps/, "the one-time provisioning command is named");
    assert.match(r.out, /then push again — provisioning is a one-time act on a machine, not a per-push gate\./);
  }, { manifest });
});

test("#644, #653, #657: package.json's gate script, the hook's re-run line and GATE_STEPS agree on the eleven-step push command", () => {
  const src = readFileSync(HOOK, "utf8");
  const steps = src.match(/GATE_STEPS=\(([^)]*)\)/)[1].trim().split(/\s+/);
  assert.deepEqual(steps, ["comments", "secrets", "assertions", "docscope", "ccn", "filelength", "depgraph", "complexity", "suite", "runpath", "soft"], "the hook's step list is the eleven-step push command");
  assert.ok(!steps.includes("deps"), "deps stays out of the push gate: provisioning is a one-time act, not a per-push gate");
  const gate = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts.gate;
  const flags = (s) => s.match(/--only [a-z]+/g) ?? [];
  assert.deepEqual(flags(gate).map((f) => f.slice("--only ".length)), steps, "npm run gate is the push gate's exact command");
  assert.match(src, /RERUN="npm run verify -- --strict"/, "the hook seeds the re-run command it hands a blocked pusher");
  assert.match(
    src,
    /for step in "\$\{GATE_STEPS\[@\]\}"; do\n  RERUN="\$RERUN --only \$step"\ndone/,
    "the re-run command is derived from GATE_STEPS — a step list that grows must grow the re-run line with it",
  );
  assert.match(src, /echo "    \$RERUN"/, "the blocked pusher is shown the command the hook ran");
  assert.match(src, /VERIFY_BASE=/, "the hook pins one merge base for every step that reads a base");
});

test("#463: the pre-push env resolves node to the same binary the test runs under", () => {
  withRepo((repo) => {
    const r = spawnSync(BASH, ["-c", "command -v node"], {
      cwd: repo.dir,
      encoding: "utf8",
      env: pushEnv(repo),
    });
    assert.equal(r.status, 0, `node must resolve on the gate's PATH, got: ${r.stderr}`);
    assert.equal(
      realpathSync(r.stdout.trim()),
      realpathSync(process.execPath),
      "the comment gate must run the interpreter driving this test, not a host fallback",
    );
  });
});

test("#416: a banned comment on a pushed commit blocks the push and names the fix", () => {
  withRepo((repo) => {
    repo.commit("a comment", { "app.mjs": "export const BASE = 1;\n// banned comment\n" });
    const r = push(repo);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL comments/);
    assert.match(r.out, /pre-push: push blocked — one of: comments secrets assertions docscope ccn filelength depgraph complexity suite runpath soft refused these commits/);
    assert.match(r.out, /npm run verify -- --strict --only comments/, "the human is handed the same command the hook ran");
  });
});

test("#416: a secret finding blocks the push, and the allowlist route is named instead of a bypass", () => {
  withRepo((repo) => {
    repo.commit("a change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const r = push(repo, "", { FAKE_GITLEAKS_RC: "1" });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL secrets/);
    assert.match(r.out, /scoped\s+\[\[allowlists\]\] entry in \.gitleaks\.toml, never a bypass/);
  });
});

test("#416: a complexity regression blocks the push", () => {
  withRepo((repo) => {
    repo.commit("a change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const r = push(repo, "", { FAKE_NPM_RC: "1" });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL complexity/);
    assert.match(r.out, /--rebaseline is deliberate/);
  });
});

test("#416: a missing gitleaks blocks the push — with no runner there is no second chance", () => {
  withRepo((repo) => {
    rmSync(join(repo.bin, "gitleaks"));
    repo.commit("a change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const r = push(repo);
    assert.equal(r.status, 1, r.out, "a tool-less machine must not push unverified");
    assert.match(r.out, /FAIL secrets — the step cannot run here: install gitleaks/);
    assert.ok(!/SKIP secrets/.test(r.out), "a strict run never skips a gate it was asked for");
  });
});

test("#416: pushes with nothing to verify stay out of the way", () => {
  withRepo((repo) => {
    const clean = push(repo);
    assert.equal(clean.status, 0, clean.out);
    assert.match(clean.out, /pre-push: skipped — no commits ahead of origin\/main/);

    const head = repo.commit("a change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const other = push(repo, `refs/heads/other ${"0".repeat(40)} refs/heads/other ${head}\n`);
    assert.equal(other.status, 0, other.out);
    assert.match(other.out, /pre-push: skipped — the pushed ref is not HEAD \(branch delete or tag push\)/);
  });
});

test("#416: the hook is executable, delegating, and carries no bypass switch", () => {
  const src = readFileSync(HOOK, "utf8");
  assert.ok(src.startsWith("#!/usr/bin/env bash"));
  assert.match(src, /verify-local\.sh"/, "the hook delegates to the local mirror, not a copy of its commands");
  assert.match(src, /--strict "\$\{ONLY\[@\]\}"/, "the mirror runs strict: a missing tool fails instead of skipping");
  assert.ok(!/SKIP_GATE|REPOWISE_GATE|--no-verify|skip.*force/i.test(src.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n")),
    "no environment switch may turn the floor off");
  assert.match(src, /git push --no-verify/, "the one real bypass is documented in the hook itself");
});

test("#835: the soft block is the hook's last output on a blocked push and on a clean one, and never changes the verdict", () => {
  const manyLines = Array.from({ length: 210 }, (_, i) => `export const v${i} = ${i};`).join("\n") + "\n";
  withRepo((repo) => {
    repo.commit("a new long file", { "src/long.mjs": manyLines });
    const clean = push(repo);
    assert.equal(clean.status, 0, clean.out);
    assert.match(clean.out.trimEnd().split("\n").pop(), /^soft-limit: 1 unacknowledged, 0 acknowledged$/);
    assert.ok(clean.out.lastIndexOf("soft-limit: 1 unacknowledged, 0 acknowledged") > clean.out.lastIndexOf("repowise-gate"), "the block follows every other line");
  });
  withRepo((repo) => {
    repo.commit("a new long file", { "src/long.mjs": manyLines });
    const blocked = push(repo, "", { FAKE_GITLEAKS_RC: "1" });
    assert.equal(blocked.status, 1, blocked.out);
    assert.ok(blocked.out.lastIndexOf("soft-limit: 1 unacknowledged, 0 acknowledged") > blocked.out.lastIndexOf("push blocked"), "the block follows the refusal text");
    assert.match(blocked.out.trimEnd().split("\n").pop(), /^soft-limit: 1 unacknowledged, 0 acknowledged$/);
  });
});
