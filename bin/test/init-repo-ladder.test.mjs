import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { MODEL, STOCK_MAIN } from "../../harness/lib/afkslicemain.mjs";
import { spawnBackstopMs } from "../../harness/lib/spawnbackstop.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const INSTALLER = resolve(ROOT, "bin", "init-repo.sh");

const TOOLS = [
  "awk", "basename", "bash", "cat", "chmod", "cmp", "comm", "cp", "cut", "date", "diff", "dirname", "du", "env",
  "expr", "false", "find", "git", "grep", "head", "id", "jq", "ln", "ls", "mkdir", "mktemp", "mv", "node", "paste",
  "printf", "readlink", "rm", "rmdir", "sed", "sh", "sleep", "sha256sum", "shasum", "sort", "stat", "tail", "tee",
  "test", "touch", "tr", "true", "uname", "uniq", "wc", "xargs",
];
const HOST_MODELS = {
  providers: {
    greenpt: { baseUrl: "https://api.greenpt.invalid/v1", apiKey: "${GREENPT_API_KEY}", models: [{ id: MODEL }] },
  },
};
const VALID_ENV = "GREENPT_API_KEY=real-key-material-1\nGH_TOKEN=real-token-1\n";
const STRIP = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");

function stockInitStub() {
  return `#!/usr/bin/env node
const fs = require("fs");
if (process.argv[2] !== "init") process.exit(0);
fs.mkdirSync(".sandcastle", { recursive: true });
fs.writeFileSync(".sandcastle/Dockerfile", "FROM stock\\n");
fs.writeFileSync(".sandcastle/prompt.md", "stock prompt\\n");
fs.writeFileSync(".sandcastle/main.mts", ${JSON.stringify(STOCK_MAIN)});
`;
}

function npmInstallStub(cli) {
  return `case "$1" in
  init) printf '{"name":"fixture","private":true}\\n' > package.json ;;
  pkg) exit 0 ;;
  install)
    mkdir -p node_modules/@ai-hero/sandcastle/dist node_modules/tsx node_modules/zod
    printf '{"name":"@ai-hero/sandcastle","version":"0.19.0"}\\n' > node_modules/@ai-hero/sandcastle/package.json
    printf '{"version":"4.0.0"}\\n' > node_modules/tsx/package.json
    printf '{"version":"4.0.0"}\\n' > node_modules/zod/package.json
    cp ${JSON.stringify(cli)} node_modules/@ai-hero/sandcastle/dist/main.js
    ;;
esac
exit 0`;
}

function dockerDaemonStub(log) {
  return `printf 'docker\\t%s\\t%s\\n' "$0" "$*" >> ${JSON.stringify(log)}
case "$1" in
  info) printf 'x86_64\\n' ;;
  run) if [[ "$2" == "-d" ]]; then printf 'a1b2c3d4e5f6\\n'; fi ;;
  inspect) case "$2" in --format={{.State.ExitCode}}) printf '0\\n' ;; esac ;;
esac
exit 0`;
}

function buildJail() {
  const base = mkdtempSync(join(tmpdir(), "initladder-"));
  const bin = join(base, "bin");
  const log = join(base, "calls.log");
  const tmp = join(base, "tmp");
  const xdg = join(base, "xdg");
  const home = join(base, "home");
  const repo = join(base, "repo");
  for (const dir of [bin, tmp, xdg, home, repo]) mkdirSync(dir, { recursive: true });
  for (const tool of TOOLS) {
    for (const base_dir of ["/usr/bin", "/bin", "/usr/local/bin", "/opt/homebrew/bin"]) {
      const src = join(base_dir, tool);
      if (existsSync(src)) {
        symlinkSync(src, join(bin, tool));
        break;
      }
    }
  }
  const stub = (name, body) => {
    const p = join(bin, name);
    writeFileSync(p, `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(p, 0o755);
  };
  const cli = join(bin, "stock-sandcastle-cli-standin.mjs");
  writeFileSync(cli, stockInitStub());
  chmodSync(cli, 0o755);
  stub("docker", dockerDaemonStub(log));
  stub("npm", npmInstallStub(cli));
  stub("npx", `printf 'npx\\t%s\\t%s\\n' "$0" "$*" >> ${JSON.stringify(log)}\nexit 0`);
  stub("gh", `printf 'gh\\t%s\\t%s\\n' "$0" "$*" >> ${JSON.stringify(log)}\nexit 0`);
  mkdirSync(join(home, ".pi", "agent"), { recursive: true });
  writeFileSync(join(home, ".pi", "agent", "models.json"), JSON.stringify(HOST_MODELS, null, 2) + "\n");
  spawnSync("git", ["init", "-q", repo]);
  mkdirSync(join(repo, ".sandcastle"), { recursive: true });
  writeFileSync(join(repo, ".sandcastle", ".env"), VALID_ENV);
  return { base, bin, log, tmp, xdg, home, repo };
}

function installLadder(jail) {
  const r = spawnSync("bash", [INSTALLER, jail.repo, "--model", MODEL], {
    encoding: "utf8",
    input: "",
    timeout: spawnBackstopMs(),
    env: {
      PATH: jail.bin,
      HOME: jail.home,
      TMPDIR: jail.tmp,
      XDG_CACHE_HOME: join(jail.xdg, "cache"),
      XDG_CONFIG_HOME: join(jail.xdg, "config"),
      XDG_DATA_HOME: join(jail.xdg, "data"),
      XDG_STATE_HOME: join(jail.xdg, "state"),
      XDG_RUNTIME_DIR: jail.xdg,
    },
  });
  return {
    status: r.status,
    signal: r.signal,
    stdout: STRIP(r.stdout ?? ""),
    stderr: STRIP(r.stderr ?? ""),
    calls: existsSync(jail.log) ? readFileSync(jail.log, "utf8").split("\n").filter(Boolean) : [],
  };
}

const jail = buildJail();
const hostGitconfig = join(process.env.HOME ?? "/", ".gitconfig");
const hostGitconfigBefore = existsSync(hostGitconfig) ? readFileSync(hostGitconfig, "utf8") : null;
const hostArtifacts = () => readdirSync(tmpdir()).filter((n) => /^(afk-init|init-pi-list)\./.test(n)).sort();
const hostTmpBefore = hostArtifacts();
const installerSource = readFileSync(INSTALLER, "utf8");
const run = installLadder(jail);
const dockerCalls = run.calls.filter((c) => c.startsWith("docker\t"));

after(() => rmSync(jail.base, { recursive: true, force: true }));

test("the ladder runs end to end past the docker probe — exit 0, stdin closed, done banner is the last word", () => {
  assert.equal(run.status, 0, `installer must finish under the stubs (signal ${run.signal ?? "none"}):\n${run.stderr}`);
  assert.ok(run.stdout.includes("Sandbox ready — ONE provisioning, TWO launchers"), "the done banner must print");
});

test("command -v docker inside the installer resolves to the harness stub, never the host daemon", () => {
  assert.ok(dockerCalls.length > 0, `the docker stub must have been invoked at all:\n${run.stderr}`);
  for (const call of dockerCalls) {
    assert.equal(call.split("\t")[1], join(jail.bin, "docker"),
      "every docker invocation must be the stub in the fake bin — a host docker or colima path means the real daemon was reached");
  }
  assert.ok(dockerCalls.some((c) => /\tinfo$/.test(c)), "the daemon probe must run through the stub");
});

test("the observable side effects land in order: repo deps, AFK stock init, models file, scaffold, launchers, image build", () => {
  const order = [
    "Ensuring npm package.json + devDependencies",
    "AFK slice: stock init",
    "models.json: first copy-all run",
    "created .dockerignore (repo-root build context",
    "Building image sandcastle:repo-afk (dockerfile",
    "Writing .sandcastle/tui.mts",
    "Writing bin/tui.sh (launcher)",
    "Writing bin/afk.sh (launcher)",
    "Building image sandcastle:repo (dockerfile",
    "Sandbox ready",
  ];
  const at = order.map((marker) => {
    const i = run.stdout.indexOf(marker);
    assert.ok(i > -1, `the installer never reached "${marker}" — stdout:\n${run.stdout}\nstderr:\n${run.stderr}`);
    return i;
  });
  assert.deepEqual(at, [...at].sort((a, b) => a - b), `the info lines must appear in ladder order: ${JSON.stringify(order)}`);
});

test("the phases past the docker probe really provisioned the repo", () => {
  const expected = [".sandcastle/models.json", ".sandcastle/Dockerfile.afk", ".sandcastle/tui.mts",
    ".sandcastle/.dockerignore", ".sandcastle/SETUP_ISSUE_TRACKER.md", "bin/tui.sh", "bin/afk.sh", "package.json"];
  for (const rel of expected) {
    assert.ok(existsSync(join(jail.repo, rel)), `the repo must hold ${rel} after a full run`);
  }
  assert.ok(existsSync(join(jail.repo, "tmp")), "ensure_human_tmp provisions the ephemeral shared location");
  assert.match(readFileSync(join(jail.repo, ".gitignore"), "utf8"), /^tmp$/m, ".gitignore ignores tmp/");
});

test("no write escapes the jailed HOME, TMPDIR, XDG dirs and target repo", () => {
  const escaped = readdirSync(tmpdir()).filter((n) => /^(afk-init|init-pi-list)\./.test(n));
  assert.deepEqual(escaped, [], `mktemp artifacts landed in the host TMPDIR instead of the jail: ${escaped.join(", ")}`);
  assert.deepEqual(hostArtifacts(), hostTmpBefore, "the host TMPDIR must be untouched by the run");
  const jailLeaks = readdirSync(jail.tmp).filter((n) => /^(afk-init|init-pi-list)\./.test(n));
  assert.deepEqual(jailLeaks, [], `the installer left its own mktemp scratch in the TMPDIR it was given (${jailLeaks.join(", ")}) — a success-path leak pollutes whatever TMPDIR the caller supplies, which is how #2226's compatroundtrip run leaked afk-init.* into the host tmpdir`);

  const hardcoded = installerSource.split("\n").filter((l) => l.includes("/tmp") && !l.includes("${TMPDIR:-/tmp}"));
  assert.deepEqual(
    hardcoded,
    [],
    "every /tmp spelling in the installer must sit inside a ${TMPDIR:-/tmp} fallback, or a phase writes the host tmpdir whatever TMPDIR the harness jails it to",
  );
  assert.ok(existsSync(jail.tmp), "TMPDIR must point at a real jail directory the run could write into");
  assert.match(installerSource, /mktemp -d "\$\{TMPDIR:-\/tmp\}\/afk-init\.XXXXXX"/, "the run's scratch dir must come from TMPDIR, not a host default");
  const gitconfig = existsSync(hostGitconfig) ? readFileSync(hostGitconfig, "utf8") : null;
  assert.equal(gitconfig, hostGitconfigBefore, "git config --global must write the jailed HOME, not the host one");
});