import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { KEYLESS_SENTINEL } from "../../../credential-proxy/src/proxylifecycle/proxylifecycle.mjs";
import { cpTree } from "../../../harness/lib/cptree.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const LIB = join(ROOT, "bin", "lib", "storebootstrap.sh");

const MODELS = {
  providers: {
    greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", api: "openai-completions", apiKey: "${GREENPT_API_KEY}", models: [{ id: "glm-5.3-flash" }] },
    splash: { baseUrl: "http://host.docker.internal:8001/v1", api: "openai-completions", apiKey: KEYLESS_SENTINEL, models: [{ id: "splash" }] },
  },
};

const KEY_VALUE = "sk-greenpt-fresh-host-secret";
const GH_VALUE = "gho-fresh-host-secret";
const TS_VALUE = "tskey-fresh-host-secret";
const OBS_VALUE = "obs-fresh-host-secret";
const INPUT = [KEY_VALUE, GH_VALUE, TS_VALUE, OBS_VALUE].join("\n") + "\n";
const SECRETS = [KEY_VALUE, GH_VALUE, TS_VALUE, OBS_VALUE];

function fixtureRepo(models = MODELS) {
  const root = mkdtempSync(join(tmpdir(), "sb-repo-"));
  mkdirSync(join(root, ".sandcastle"), { recursive: true });
  mkdirSync(join(root, "bin", "lib"), { recursive: true });
  for (const f of ["forwards.mjs", "proxylifecycle"]) cpTree(join(ROOT, ".sandcastle", f), join(root, ".sandcastle", f), { recursive: true });
  copyFileSync(join(ROOT, "bin", "bootstrap-store.sh"), join(root, "bin", "bootstrap-store.sh"));
  copyFileSync(LIB, join(root, "bin", "lib", "storebootstrap.sh"));
  copyFileSync(join(ROOT, "bin", "lib", "envcheck.sh"), join(root, "bin", "lib", "envcheck.sh"));
  cpTree(join(ROOT, "bin", "lib", "envchecklib"), join(root, "bin", "lib", "envchecklib"), { recursive: true });
  writeFileSync(join(root, ".sandcastle", "models.json"), JSON.stringify(models, null, 2) + "\n");
  return root;
}

function storeDir(root, { loose = false } = {}) {
  const dir = join(root, "store");
  mkdirSync(dir, { recursive: true, mode: loose ? 0o755 : 0o700 });
  return dir;
}

function runBootstrap(root, { store, input = INPUT, args = [], stubNode } = {}) {
  const env = { ...process.env, RPI_PROXY_STORE_DIR: store };
  let argvLog = null;
  if (stubNode) {
    const dir = mkdtempSync(join(tmpdir(), "sb-node-"));
    writeFileSync(join(dir, "node"), `#!/bin/sh\nprintf '%s\\n' "$@" >> "$SB_ARGV_LOG"\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
    env.PATH = `${dir}:${env.PATH}`;
    argvLog = join(dir, "argv.log");
    env.SB_ARGV_LOG = argvLog;
  }
  const r = spawnSync("bash", [join(root, "bin", "bootstrap-store.sh"), ...args], { encoding: "utf8", input, env });
  return { r, argvLog };
}

function snapshot(paths) {
  return Object.fromEntries(paths.map((p) => [p, readFileSync(p, "utf8")]));
}

test("#359 fresh bootstrap: no store, no .env — the wrapper derives the store, prompts hidden, and the result passes both checks", () => {
  const root = fixtureRepo();
  const store = storeDir(root, { loose: true });
  const modelsPath = join(root, ".sandcastle", "models.json");
  const before = readFileSync(modelsPath, "utf8");
  const { r } = runBootstrap(root, { store });
  assert.equal(r.status, 0, `bootstrap failed: ${r.stderr}`);
  assert.equal((statSync(store).mode & 0o777).toString(8), "700", "the store dir is tightened to 0700");
  for (const f of ["providers.json", "provider-keys.env", "forwards.env"]) {
    assert.equal((statSync(join(store, f)).mode & 0o777).toString(8), "600", `${f} is 0600`);
  }
  const check = spawnSync("node", [join(root, ".sandcastle", "proxylifecycle", "proxylifecycle.mjs"), "check", "--store-dir", store], { encoding: "utf8" });
  assert.equal(check.status, 0, `proxylifecycle check refused the bootstrapped store: ${check.stderr}`);
  const fwd = spawnSync("node", [join(root, ".sandcastle", "proxylifecycle", "proxylifecycle.mjs"), "check-forwards", "--store-dir", store], { encoding: "utf8" });
  assert.equal(fwd.status, 0, `check-forwards refused the bootstrapped store: ${fwd.stderr}`);
  const forwards = readFileSync(join(store, "forwards.env"), "utf8");
  assert.ok(forwards.includes(`GH_TOKEN=${GH_VALUE}`), "GH_TOKEN lands in forwards.env");
  assert.ok(forwards.includes(`TAILSCALE_AUTHKEY=${TS_VALUE}`), "the optional TAILSCALE_AUTHKEY forward is carried");
  assert.ok(forwards.includes(`OBSIDIAN_API_KEY=${OBS_VALUE}`), "the optional OBSIDIAN_API_KEY forward is carried");
  assert.ok(!forwards.includes("GREENPT_API_KEY"), "a provider key name never lands in forwards.env");
  const keys = readFileSync(join(store, "provider-keys.env"), "utf8");
  assert.ok(keys.includes(`GREENPT_API_KEY=${KEY_VALUE}`), "the provider key lands in provider-keys.env");
  assert.ok(!keys.includes(GH_VALUE) && !keys.includes(TS_VALUE), "forward values stay out of provider-keys.env");
  const after = readFileSync(modelsPath, "utf8");
  assert.notEqual(after, before, "models.json is rewritten");
  assert.ok(after.includes("llmproxy"), "models.json now points at the proxy alias");
  assert.ok(after.includes(KEYLESS_SENTINEL), "the keyed provider's apiKey is the sentinel");
  assert.ok(!existsSync(join(root, ".sandcastle", ".env")), "no .env is created");
  assert.match(r.stdout, /next step: bin\/tui\.sh/);
  rmSync(root, { recursive: true, force: true });
});

test("#359 a re-run against a live store is refused before prompting, with no byte changes", () => {
  const root = fixtureRepo();
  const store = storeDir(root);
  const first = runBootstrap(root, { store });
  assert.equal(first.r.status, 0, first.r.stderr);
  const watched = [
    join(store, "providers.json"),
    join(store, "provider-keys.env"),
    join(store, "forwards.env"),
    join(root, ".sandcastle", "models.json"),
  ];
  const before = snapshot(watched);
  const { r } = runBootstrap(root, { store });
  assert.notEqual(r.status, 0, "the re-run must refuse");
  assert.match(r.stderr, /nothing to bootstrap/, "the refusal names the already-live state");
  assert.match(r.stderr, /bin\/tui\.sh/, "the refusal names the next step");
  assert.deepEqual(snapshot(watched), before, "not one byte changed");
  for (const secret of [KEY_VALUE, GH_VALUE]) {
    assert.ok(!r.stdout.includes(secret) && !r.stderr.includes(secret), "no secret value is echoed by the refusal path");
  }
  rmSync(root, { recursive: true, force: true });
});

test("#359 a proxy-shaped models.json with no store refuses and names the restore remedy; --rederive cannot resurrect it either", () => {
  const proxyShaped = JSON.parse(JSON.stringify(MODELS));
  proxyShaped.providers.greenpt.baseUrl = "http://llmproxy:8081/v1";
  proxyShaped.providers.greenpt.apiKey = KEYLESS_SENTINEL;
  const root = fixtureRepo(proxyShaped);
  const store = storeDir(root);
  const { r } = runBootstrap(root, { store });
  assert.notEqual(r.status, 0, "bootstrap must refuse a proxy-shaped models.json when no store exists");
  assert.match(r.stderr, /already proxy-shaped/, "the refusal names the shape problem");
  assert.match(r.stderr, /host pi config \(~\/\.pi\/agent\/models\.json/, "the refusal names the restore source");
  assert.match(r.stderr, /re-paste the upstreams/, "the refusal names the paste remedy");
  assert.match(r.stderr, /never guesses an upstream/, "the refusal closes the guess path");
  assert.ok(!existsSync(join(store, "providers.json")), "no store is created from a proxy-shaped models.json");
  const { r: r2 } = runBootstrap(root, { store, args: ["--rederive"] });
  assert.notEqual(r2.status, 0, "--rederive must refuse a proxy-shaped models.json too");
  assert.match(r2.stderr, /re-paste the upstreams/, "the same remedy applies");
  assert.ok(!existsSync(join(store, "providers.json")), "still no store");
  rmSync(root, { recursive: true, force: true });
});

test("#359 secret values never appear in stdout, stderr, or any node argv — and do land in the store files", () => {
  const root = fixtureRepo();
  const store = storeDir(root);
  const { r, argvLog } = runBootstrap(root, { store, stubNode: true });
  assert.equal(r.status, 0, r.stderr);
  for (const secret of SECRETS) {
    assert.ok(!r.stdout.includes(secret), "a value is absent from stdout");
    assert.ok(!r.stderr.includes(secret), "a value is absent from stderr");
    const argv = readFileSync(argvLog, "utf8");
    assert.ok(!argv.includes(secret), "a value is absent from every node argv");
    assert.ok(argv.includes("--print-required-keys"), "the argv log observed the node calls");
  }
  assert.ok(readFileSync(join(store, "provider-keys.env"), "utf8").includes(KEY_VALUE), "the provider key landed in the store");
  assert.ok(readFileSync(join(store, "forwards.env"), "utf8").includes(GH_VALUE), "the forward landed in the store");
  rmSync(root, { recursive: true, force: true });
});

test("#359 a provider key name offered to forwards.env is refused by the shared allowlist check and nothing is written", () => {
  const root = fixtureRepo();
  const store = storeDir(root);
  const script = [
    "set -euo pipefail",
    `source ${JSON.stringify(LIB)}`,
    "SB_FORWARD_LINES=$'GREENPT_API_KEY=leaked-value\\n'",
    `sb_write_forwards ${JSON.stringify(join(store, "forwards.env"))} ${JSON.stringify(join(root, ".sandcastle", "forwards.mjs"))}`,
    "",
  ].join("\n");
  const r = spawnSync("bash", ["-c", script], { encoding: "utf8", env: { ...process.env } });
  assert.notEqual(r.status, 0, "the forward write must refuse");
  assert.match(r.stderr, /GREENPT_API_KEY/, "the refusal names the offending name");
  assert.match(r.stderr, /forwardable/, "the refusal names the allowlist");
  assert.match(r.stderr, /provider-keys\.env/, "the refusal routes provider keys to provider-keys.env");
  assert.ok(!existsSync(join(store, "forwards.env")), "forwards.env is not written");
  rmSync(root, { recursive: true, force: true });
});

test("#359 EOF before a required value refuses with nothing written; a blank optional line skips cleanly", () => {
  const root = fixtureRepo();
  const store = storeDir(root);
  const { r } = runBootstrap(root, { store, input: `${KEY_VALUE}\n` });
  assert.notEqual(r.status, 0, "EOF before GH_TOKEN must refuse");
  assert.match(r.stderr, /input ended before a required value/, "the refusal names the truncation");
  assert.ok(!existsSync(join(store, "providers.json")), "no store is written");
  rmSync(root, { recursive: true, force: true });
});

test("#359 --rederive deliberately replaces a live store once a pre-proxy models.json is restored", () => {
  const root = fixtureRepo();
  const store = storeDir(root);
  const modelsPath = join(root, ".sandcastle", "models.json");
  const preProxy = readFileSync(modelsPath, "utf8");
  const first = runBootstrap(root, { store });
  assert.equal(first.r.status, 0, first.r.stderr);
  writeFileSync(modelsPath, preProxy);
  const { r } = runBootstrap(root, { store, args: ["--rederive"] });
  assert.equal(r.status, 0, `--rederive failed: ${r.stderr}`);
  const check = spawnSync("node", [join(root, ".sandcastle", "proxylifecycle", "proxylifecycle.mjs"), "check", "--store-dir", store], { encoding: "utf8" });
  assert.equal(check.status, 0, "the re-derived store validates");
  const keys = readFileSync(join(store, "provider-keys.env"), "utf8");
  assert.ok(keys.includes(KEY_VALUE), "the re-derived store holds the freshly prompted key");
  rmSync(root, { recursive: true, force: true });
});

test("#528 sb_write_forwards skips blank lines, keeps a vocabulary-matched forward, and hardens the file and its dir", () => {
  const root = fixtureRepo();
  const store = storeDir(root);
  const script = [
    "set -euo pipefail",
    `source ${JSON.stringify(LIB)}`,
    `SB_FORWARD_LINES=$'\\nGH_TOKEN=${GH_VALUE}\\n\\n'`,
    `sb_write_forwards ${JSON.stringify(join(store, "forwards.env"))} ${JSON.stringify(join(root, ".sandcastle", "forwards.mjs"))}`,
    "",
  ].join("\n");
  const r = spawnSync("bash", ["-c", script], { encoding: "utf8", env: { ...process.env } });
  assert.equal(r.status, 0, `the forward write must pass: ${r.stderr}`);
  const fwd = readFileSync(join(store, "forwards.env"), "utf8");
  assert.equal(fwd, `GH_TOKEN=${GH_VALUE}\n`, "the vocabulary-matched key lands verbatim, blank lines dropped");
  assert.equal((statSync(join(store, "forwards.env")).mode & 0o777).toString(8), "600", "forwards.env is 0600");
  assert.equal((statSync(store).mode & 0o777).toString(8), "700", "the store dir is tightened to 0700");
  rmSync(root, { recursive: true, force: true });
});

test("#528 sb_bootstrap_guards refuses a provision-less repo, naming the first missing artifact", () => {
  const root = mkdtempSync(join(tmpdir(), "sb-guards-"));
  try {
    mkdirSync(join(root, ".sandcastle"), { recursive: true });
    const run = () => spawnSync("bash", ["-c", `source ${JSON.stringify(LIB)}\nsb_bootstrap_guards ${JSON.stringify(root)}`], {
      encoding: "utf8", env: { ...process.env },
    });
    const empty = run();
    assert.notEqual(empty.status, 0, "a repo without models.json must refuse");
    assert.match(empty.stderr, /\.sandcastle\/models\.json not found/, "the refusal names the missing models file");

    writeFileSync(join(root, ".sandcastle", "models.json"), "{}\n");
    const noLifecycle = run();
    assert.notEqual(noLifecycle.status, 0, "a repo without proxylifecycle.mjs must refuse");
    assert.match(noLifecycle.stderr, /proxylifecycle\.mjs not found/, "the refusal names the missing lifecycle module");

    cpTree(join(ROOT, ".sandcastle", "proxylifecycle"), join(root, ".sandcastle", "proxylifecycle"), { recursive: true });
    const noForwards = run();
    assert.notEqual(noForwards.status, 0, "a repo without forwards.mjs must refuse");
    assert.match(noForwards.stderr, /forwards\.mjs not found/, "the refusal names the missing forwards module");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#528 sb_bootstrap_main returns cleanly on --help and refuses through the guards before any prompting", () => {
  const root = fixtureRepo();
  const store = storeDir(root);
  const helpScript = [
    "set -euo pipefail",
    `source ${JSON.stringify(LIB)}`,
    `sb_bootstrap_main ${JSON.stringify(root)} --help`,
    'printf "help-rc=%s\\n" "$?"',
    "",
  ].join("\n");
  const help = spawnSync("bash", ["-c", helpScript], { encoding: "utf8", env: { ...process.env, RPI_PROXY_STORE_DIR: store } });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /^help-rc=0$/m, "--help returns 0 without touching the store");
  assert.ok(!existsSync(join(store, "providers.json")), "--help writes nothing");

  const provisionless = mkdtempSync(join(tmpdir(), "sb-main-"));
  try {
    const guardScript = [
      "set -euo pipefail",
      `source ${JSON.stringify(LIB)}`,
      `sb_bootstrap_main ${JSON.stringify(provisionless)}`,
      "",
    ].join("\n");
    const refused = spawnSync("bash", ["-c", guardScript], {
      encoding: "utf8", env: { ...process.env, RPI_PROXY_STORE_DIR: store },
      input: "should-never-be-read\n",
    });
    assert.notEqual(refused.status, 0, "main refuses before prompting when the repo is not provisioned");
    assert.match(refused.stderr, /models\.json not found/, "the guard refusal names the missing models file");
  } finally {
    rmSync(provisionless, { recursive: true, force: true });
  }
  rmSync(root, { recursive: true, force: true });
});

test("#528 sb_prompt_secret captures one piped line into the named variable (hidden read)", () => {
  const script = [
    "set -euo pipefail",
    `source ${JSON.stringify(LIB)}`,
    `sb_prompt_secret "GreenPT key: " PROMPTED required <<< ${JSON.stringify(KEY_VALUE)}`,
    'printf "got=%s\\n" "$PROMPTED"',
    "",
  ].join("\n");
  const r = spawnSync("bash", ["-c", script], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /got=sk-greenpt-fresh-host-secret\n$/, "the value lands in the caller's variable, never printed as its own output");
  assert.ok(!r.stdout.includes(`${KEY_VALUE}\n${KEY_VALUE}`), "the piped value is read exactly once");
});

test("#528 sb_prompt_secret: a required value refused at EOF names the re-run remedy; an optional empty input breaks the loop", () => {
  const requiredEof = spawnSync("bash", ["-c", [
    "set -euo pipefail",
    `source ${JSON.stringify(LIB)}`,
    'sb_prompt_secret "Key: " OUT required',
    "",
  ].join("\n")], { encoding: "utf8", input: "" });
  assert.equal(requiredEof.status, 1, "EOF before a required value refuses");
  assert.match(requiredEof.stderr, /input ended before a required value was supplied/);

  const optionalEmpty = spawnSync("bash", ["-c", [
    "set -euo pipefail",
    `source ${JSON.stringify(LIB)}`,
    'sb_prompt_secret "Optional: " OUT optional',
    'printf "got=<%s>\\n" "$OUT"',
    "",
  ].join("\n")], { encoding: "utf8", input: "\n" });
  assert.equal(optionalEmpty.status, 0, optionalEmpty.stderr);
  assert.match(optionalEmpty.stdout, /got=<>\n$/, "an optional prompt accepts an empty line and returns");
});
