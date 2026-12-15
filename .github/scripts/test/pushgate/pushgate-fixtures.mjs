/**
 * Seam: .github/scripts/test/pushgate/pushgate-fixtures.mjs — the shared fixture for pushgate-hook, pushgate-blocks and pushgate-misc: with no hosted CI (#413, #416, #1197) the push is the repo's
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
import { cpTree } from "../../../../harness/lib/cptree.mjs";
import { copyGateFixtures } from "../gatefixturecarry.mjs";
export const ROOT = join(import.meta.dirname, "..", "..", "..", "..");
export const HOOK = join(ROOT, ".githooks", "pre-push");
export const VERIFY = join(ROOT, ".github", "scripts", "verify-local.sh");
export const BASH = spawnSync("bash", ["-c", "command -v bash"], { encoding: "utf8" }).stdout.trim();

let FIXTURE_NODE_BIN = null;
export function fixtureNodeBin() {
  if (!FIXTURE_NODE_BIN) {
    FIXTURE_NODE_BIN = mkdtempSync(join(tmpdir(), "pushgate-node-"));
    symlinkSync(process.execPath, join(FIXTURE_NODE_BIN, "node"));
    process.on("exit", () => rmSync(FIXTURE_NODE_BIN, { recursive: true, force: true }));
  }
  return FIXTURE_NODE_BIN;
}
const SUITE_BASH_PATHS = ["/opt/homebrew/bin/bash", "/usr/local/bin/bash"];
let FIXTURE_BASH_BIN = null;
function bashAtLeast(bash, major, minor) {
  const r = spawnSync(bash, ["-c", 'printf "%s %s" "${BASH_VERSINFO[0]}" "${BASH_VERSINFO[1]}"'], { encoding: "utf8" });
  const parts = (r.stdout ?? "").trim().split(/\s+/).map(Number);
  return parts.length === 2 && parts.every(Number.isInteger) && (parts[0] > major || (parts[0] === major && parts[1] >= minor));
}
export function fixtureBashBin() {
  if (FIXTURE_BASH_BIN) return FIXTURE_BASH_BIN;
  const candidates = [...SUITE_BASH_PATHS, BASH];
  const pick = candidates.find((c) => c && bashAtLeast(c, 4, 2));
  if (!pick) {
    throw new Error(`the pushgate fixtures need a bash 4.2+ to drive verify-local.sh, and none of ${[...SUITE_BASH_PATHS, "bash on PATH"].join(", ")} is one — install bash 4.2+ (macOS ships 3.2 at /bin/bash; brew install bash)`);
  }
  FIXTURE_BASH_BIN = mkdtempSync(join(tmpdir(), "pushgate-bash-"));
  symlinkSync(realpathSync(pick), join(FIXTURE_BASH_BIN, "bash"));
  process.on("exit", () => rmSync(FIXTURE_BASH_BIN, { recursive: true, force: true }));
  return FIXTURE_BASH_BIN;
}
export const STUB_GITLEAKS = `#!/usr/bin/env bash\nprintf 'gitleaks %s\\n' "$*" >> "$FAKE_CALLS"\nexit "\${FAKE_GITLEAKS_RC:-0}"\n`;
export const STUB_NPM = `#!/usr/bin/env bash\nprintf 'npm %s\\n' "$*" >> "$FAKE_CALLS"\nprintf 'stub complexity\\n'\nexit "\${FAKE_NPM_RC:-0}"\n`;
export const STUB_ZANITY = `#!/usr/bin/env bash\nprintf 'zanity %s\\n' "$*" >> "$FAKE_CALLS"\nprintf '[]'\n`;
export const STUB_SUITE = [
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
export const FIXTURE_MANIFEST = {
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

export const gitIn = (dir) => (words) => {
  const r = spawnSync("git", words, { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${words.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
};

let BASE_TREE = null;
export function baseTree() {
  if (!BASE_TREE) {
    BASE_TREE = mkdtempSync(join(tmpdir(), "pushgate-base-"));
    buildTree(BASE_TREE, {});
    process.on("exit", () => rmSync(BASE_TREE, { recursive: true, force: true }));
  }
  return BASE_TREE;
}

export function buildTree(dir, opts) {
  const g = gitIn(dir);
  g(["init", "-q", "-b", "main"]);
  g(["config", "user.email", "test@example.com"]);
  g(["config", "user.name", "Test"]);
  g(["config", "commit.gpgsign", "false"]);
  g(["config", "core.hooksPath", ".githooks"]);

  cpTree(HOOK, join(dir, ".githooks", "pre-push"));
  chmodSync(join(dir, ".githooks", "pre-push"), 0o755);
  mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
  cpTree(VERIFY, join(dir, ".github", "scripts", "verify-local.sh"));
  copyGateFixtures(ROOT, dir); writeFileSync(join(dir, ".github", "scripts", "doc-scope.json"), JSON.stringify({ paths: ["AGENTS.md"], adrCitations: 1000000 })); writeFileSync(join(dir, "AGENTS.md"), "fixture\n"); appendFileSync(join(dir, ".github", "scripts", "verifylocallib", "steps.sh"), "\nstep_depgraph() { printf '   depgraph stubbed\\n'; }\nstep_twins() { printf '   twins stubbed\\n'; }\n");
  appendFileSync(join(dir, ".github", "scripts", "verifylocallib", "zanity.sh"), "\nstep_zanity() { printf '   zanity stubbed\\n'; }\n");
  writeFileSync(join(dir, "zanity.toml"), '[infer]\nurl = "http://127.0.0.1:1"\n[semantic]\nurl = "http://127.0.0.1:1"\n');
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
  g(["add", "-A"]);
  g(["commit", "-q", "-m", "base"]);
  g(["update-ref", "refs/remotes/origin/main", g(["rev-parse", "HEAD"]).trim()]);
}

export function withRepo(fn, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pushgate-"));
  const bin = mkdtempSync(join(tmpdir(), "pushgate-bin-"));
  const home = mkdtempSync(join(tmpdir(), "pushgate-home-"));
  try {
    const g = gitIn(dir);
    const calls = join(home, "fake-calls");
    const suiteCalls = join(home, "suite-calls");
    for (const [name, body] of [["gitleaks", STUB_GITLEAKS], ["npm", STUB_NPM], ["zanity", STUB_ZANITY]]) { writeFileSync(join(bin, name), body); chmodSync(join(bin, name), 0o755); }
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
      g(["add", "-A"]);
      g(["commit", "-q", "-m", msg]);
      return g(["rev-parse", "HEAD"]).trim();
    } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}

export function pushEnv(repo, extra = {}) {
  const { __PATH__, ...rest } = extra;
  return {
    ...process.env,
    HOME: repo.home,
    PATH: __PATH__ ?? `${repo.bin}:${fixtureNodeBin()}:${fixtureBashBin()}:/usr/bin:/bin`,
    FAKE_CALLS: repo.calls,
    SUITE_CALLS: repo.suiteCalls,
    ...rest,
  };
}

export function push(repo, stdin = "", env = {}) {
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

export function stubPlanner(repo) {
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

