// #194 — behavioral tests for the bin/init-repo.sh ORCHESTRATOR. The module
// batteries (afkslice, interactiveslice, keygate, launchersphase, clean, …)
// own the phases; this file owns what only the ORCHESTRATOR wires:
//
//   1. flag parsing and the usage contract (argparse.test.mjs pins the #45
//      trailing-value crash; this covers --help, no-args, removed flags,
//      extra positionals);
//   2. refusal ORDERING across the dispatch ladder, which the orchestrator's
//      sequence (and only it) enforces: repo checks → image-tag derivation →
//      --clean dispatch (exits BEFORE the key gate and any daemon probe — an
//      uninstall works without docker or keys) → key gate → docker →
//      --thinking validation;
//   3. single-provisioning guarantees at orchestrator level: a key-gate
//      refusal provisions NOTHING beyond the .env gate artifacts (the §6
//      gate creates the template, then fails closed), and .env is
//      create-once — a passing gate never rewrites it.
//
// Every run is OFFLINE and side-effect-free: the installer is spawned with a
// scrubbed PATH (a symlink dir holding everything EXCEPT docker and — where
// the test needs the proof — npm) and a fake HOME (the key gate reads
// $HOME/.pi/agent/models.json; a fixture there makes the gate pass or fail
// deterministically). The docker refusal is the LADDER TERMINUS here: on a
// PATH without docker, any run that gets past the key gate dies exactly
// there, which is what the ordering tests assert. The both-slices
// provisioning itself is exercised (docker-faked) by the module batteries.
//
// The pinned order is the CURRENT contract, warts included: --thinking is
// validated only after the daemon probes (test 8 pins that; moving it
// earlier is a conscious reorder that must flip this test red-first).

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const INSTALLER = resolve(ROOT, "bin", "init-repo.sh");

// keygatephase's fixture shapes, reused verbatim (proven against pk_parse +
// the credential matchers + the gitleaks gate).
const HOST_MODELS = {
  providers: {
    greenpt: { baseUrl: "https://api.greenpt.invalid/v1", apiKey: "${GREENPT_API_KEY}", models: [{ id: "glm-5.3-flash" }] },
  },
};
const VALID_ENV = "GREENPT_API_KEY=real-key-material-1\nGH_TOKEN=real-token-1\n";

function fakeHome() {
  const home = mkdtempSync(join(tmpdir(), "initbh-home-"));
  mkdirSync(join(home, ".pi", "agent"), { recursive: true });
  writeFileSync(join(home, ".pi", "agent", "models.json"), JSON.stringify(HOST_MODELS, null, 2) + "\n");
  return home;
}

function fixtureRepo({ git = true, env = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "initbh-repo-"));
  if (git) spawnSync("git", ["init", "-q", dir]);
  if (env !== null) {
    mkdirSync(join(dir, ".sandcastle"), { recursive: true });
    writeFileSync(join(dir, ".sandcastle", ".env"), env);
  }
  return dir;
}

// A PATH with every ordinary tool but docker (and, unless asked, npm): the
// installer's ladder terminus becomes the docker refusal, deterministically,
// on this host AND on CI (whose runners have a live daemon we must never
// reach).
const TOOLS = [
  "awk", "basename", "bash", "cat", "chmod", "cmp", "comm", "cp", "cut", "date", "diff", "dirname", "du", "env",
  "expr", "false", "find", "git", "grep", "head", "id", "jq", "ln", "ls", "mkdir", "mktemp", "mv", "node", "npm",
  "printf", "readlink", "rm", "rmdir", "sed", "sh", "sleep", "sort", "stat", "tail", "tee", "test", "touch", "tr",
  "true", "uname", "uniq", "wc", "xargs",
];
function scrubbedPath({ withNpm = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "initbh-path-"));
  for (const tool of TOOLS) {
    if (tool === "npm" && !withNpm) continue;
    for (const base of ["/usr/bin", "/bin", "/usr/local/bin"]) {
      const src = join(base, tool);
      if (existsSync(src)) {
        symlinkSync(src, join(dir, tool));
        break;
      }
    }
  }
  return dir;
}

function runInstaller(args, { home = null, withNpm = true } = {}) {
  const path = scrubbedPath({ withNpm });
  try {
    const r = spawnSync("bash", [INSTALLER, ...args], {
      encoding: "utf8",
      env: {
        PATH: path,
        HOME: home ?? mkdtempSync(join(tmpdir(), "initbh-empty-")),
        TMPDIR: tmpdir(),
      },
    });
    return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
}

test("#194 --help prints the usage header and exits 0", () => {
  const { status, stdout, stderr } = runInstaller(["--help"]);
  assert.equal(status, 0, `stderr: ${stderr}`);
  for (const marker of ["init-repo.sh", "Options:", "--clean", "--skip-build", "--issue-tracker"]) {
    assert.ok(stdout.includes(marker), `usage must document ${marker}`);
  }
});

test("#194 no arguments prints usage and exits 1", () => {
  const { status, stdout, stderr } = runInstaller([]);
  assert.equal(status, 1, "no repo is a usage failure");
  assert.ok(stdout.includes("Options:"), "usage on stdout");
  assert.ok(!stderr.includes("ERROR:"), "a usage exit is not an error die");
});

test("#194 a nonexistent repo directory is refused by name", () => {
  const { status, stderr } = runInstaller([join(tmpdir(), "initbh-does-not-exist-xyz")]);
  assert.notEqual(status, 0);
  assert.match(stderr, /Repo directory not found/);
});

test("#194 a non-git directory is refused (clone first)", () => {
  const dir = mkdtempSync(join(tmpdir(), "initbh-nogit-"));
  const { status, stderr } = runInstaller([dir]);
  assert.notEqual(status, 0);
  assert.match(stderr, /is not a git repository/);
});

test("#194 a second positional is refused with the unexpected-argument die", () => {
  const repo = fixtureRepo();
  const { status, stderr } = runInstaller([repo, "extra-arg"]);
  assert.notEqual(status, 0);
  assert.match(stderr, /Unexpected argument/);
});

for (const flag of ["--afk", "--gh-cli", "--greenpt-key", "--use-host-key"]) {
  test(`#194 removed flag ${flag} refuses with the removal message`, () => {
    const repo = fixtureRepo();
    const { status, stderr } = runInstaller([repo, flag]);
    assert.notEqual(status, 0);
    assert.match(stderr, /was removed/);
  });
}

test("#194 a fresh repo gets the §6 gate artifacts and NOTHING else (fail-closed provisioning)", () => {
  const repo = fixtureRepo();
  const home = fakeHome();
  try {
    const { status, stderr } = runInstaller([repo], { home });
    assert.notEqual(status, 0, "empty keys must refuse");
    assert.match(stderr, /provider key\(s\) missing or placeholder/, "the refusal is the validation matrix's");
    // the gate artifacts exist: template .env (0600, one line per derived key
    // + GH_TOKEN), the canonical .env.example, the .gitignore lines
    const envPath = join(repo, ".sandcastle", ".env");
    assert.ok(existsSync(envPath), "the template .env must exist");
    assert.equal(statSync(envPath).mode & 0o777, 0o600, ".env must be 0600");
    const envBody = readFileSync(envPath, "utf8");
    assert.match(envBody, /^GREENPT_API_KEY=$/m);
    assert.match(envBody, /^GH_TOKEN=$/m);
    assert.ok(existsSync(join(repo, ".sandcastle", ".env.example")), ".env.example written");
    assert.ok(existsSync(join(repo, ".sandcastle", ".gitignore")), "gate .gitignore written in ENV_DIR");
    // …and nothing else was provisioned (the single-provisioning guarantee:
    // a refusal never half-provisions)
    for (const absent of ["Dockerfile", "Dockerfile.afk", "tui.mts", "main.mts", "SETUP_ISSUE_TRACKER.md"]) {
      assert.ok(!existsSync(join(repo, ".sandcastle", absent)), `nothing else provisioned on refusal (${absent})`);
    }
    assert.ok(!existsSync(join(repo, "bin")), "no launchers on refusal");
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test("#194 with valid keys the gate passes and the run dies at the docker probe — key gate BEFORE docker", () => {
  const repo = fixtureRepo({ env: VALID_ENV });
  const home = fakeHome();
  try {
    const { status, stderr } = runInstaller([repo], { home });
    assert.notEqual(status, 0);
    assert.match(stderr, /docker CLI not found/, "docker is the ladder terminus on a scrubbed PATH");
    assert.ok(!stderr.includes("ERROR: Host pi config"), "the key gate must have PASSED (fixture HOME)");
    // create-once: the gate never rewrites an existing .env (byte-identical)
    assert.equal(readFileSync(join(repo, ".sandcastle", ".env"), "utf8"), VALID_ENV, ".env is create-once");
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test("#194 the same valid run refuses on --thinking only AFTER the daemon probes (pinned order)", () => {
  const repo = fixtureRepo({ env: VALID_ENV });
  const home = fakeHome();
  try {
    const { status, stderr } = runInstaller([repo, "--thinking", "bogus"], { home });
    assert.notEqual(status, 0);
    assert.match(stderr, /docker CLI not found/, "the current contract validates --thinking after the daemon probes");
    assert.ok(!stderr.includes("Invalid --thinking"), "the thinking refusal must NOT have fired first");
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test("#194 --clean uninstalls and exits 0 WITHOUT keys or docker — dispatch before the ladder", () => {
  const repo = fixtureRepo();
  const home = mkdtempSync(join(tmpdir(), "initbh-empty-")); // NO pi config at all
  try {
    // a provisioned-looking fixture: scaffold + launchers + npm scripts
    mkdirSync(join(repo, ".sandcastle"), { recursive: true });
    mkdirSync(join(repo, "bin"), { recursive: true });
    for (const f of [".sandcastle/Dockerfile", ".sandcastle/main.mts", ".sandcastle/tui.mts", ".sandcastle/.env", "bin/afk.sh", "bin/tui.sh"]) {
      writeFileSync(join(repo, f), "# fixture\n");
    }
    writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "x", private: true, scripts: { afk: "bin/afk.sh", sandcastle: "npx tsx .sandcastle/main.mts", keep: "echo" } }, null, 2) + "\n");
    writeFileSync(join(repo, ".gitignore"), "node_modules\n");

    const { status, stderr } = runInstaller([repo, "--clean", "--yes"], { home, withNpm: false });
    assert.equal(status, 0, `--clean must succeed without docker/keys (dispatch runs first); stderr: ${stderr}`);
    assert.ok(!existsSync(join(repo, ".sandcastle")), "scaffold removed");
    assert.ok(!existsSync(join(repo, "bin", "afk.sh")), "afk launcher removed");
    assert.ok(!existsSync(join(repo, "bin", "tui.sh")), "tui launcher removed");
    const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
    assert.equal(pkg.scripts.afk, undefined, "installer-added afk script removed");
    assert.equal(pkg.scripts.sandcastle, undefined, "installer-added sandcastle script removed");
    assert.equal(pkg.scripts.keep, "echo", "user-authored scripts survive");
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test("#194 a basename with no usable tag character is refused BEFORE the key gate creates anything", () => {
  const parent = mkdtempSync(join(tmpdir(), "initbh-tag-"));
  const repo = join(parent, "...");
  mkdirSync(repo);
  spawnSync("git", ["init", "-q", repo]);
  try {
    const { status, stderr } = runInstaller([repo]);
    assert.notEqual(status, 0);
    assert.match(stderr, /cannot derive a docker image tag/, "the derivation refuses an empty sanitization");
    assert.ok(!existsSync(join(repo, ".sandcastle")), "the refusal fires before any provisioning artifact");
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
