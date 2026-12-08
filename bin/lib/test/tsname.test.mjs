import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseFlagSets } from "../../../harness/lib/doctrace.mjs";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const TUI = resolve(ROOT, "bin", "tui.sh");
const AFK = resolve(ROOT, "bin", "afk.sh");

const RETIREMENT = "--name is no longer supported — the sandbox has no tailnet node";
const DOCKER_REFUSAL = "docker daemon unreachable — is colima running? (colima start)";

const TAILSCALE_STUB = `#!/usr/bin/env bash
case "\${TS_STUB_MODE:-running}" in
  running) printf '%s\\n' '{"BackendState": "Running"}' ;;
  idle) printf '%s\\n' '{"BackendState": "Idle"}' ;;
  empty) : ;;
  hang) sleep 30 ;;
esac
`;

const stubEnv = () => {
  const dir = mkdtempSync(join(tmpdir(), "tsname-stub-"));
  writeFileSync(join(dir, "docker"), "#!/bin/sh\nexit 1\n");
  writeFileSync(join(dir, "gh"), "#!/bin/sh\nexit 0\n");
  writeFileSync(join(dir, "tailscale"), TAILSCALE_STUB);
  chmodSync(join(dir, "docker"), 0o755);
  chmodSync(join(dir, "gh"), 0o755);
  chmodSync(join(dir, "tailscale"), 0o755);
  return { dir, env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, TS_STUB_MODE: "running" } };
};

const refuse = (script, env, args, needle) => {
  const binary = script === "tui" ? TUI : AFK;
  const r = spawnSync(binary, args, { cwd: ROOT, encoding: "utf8", env });
  assert.equal(r.status, 1, `args ${JSON.stringify(args)}: expected refusal, got status ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  assert.ok(r.stderr.includes(needle), `args ${JSON.stringify(args)}: stderr misses the refusal\nstderr: ${r.stderr}`);
  assert.ok(!r.stderr.includes(DOCKER_REFUSAL), `args ${JSON.stringify(args)}: refused too late (docker checks ran)`);
};

test("bin/tui.sh --name: the retirement refusal fires before docker checks, in every form (#1332b: no value required)", () => {
  const { env } = stubEnv();
  refuse("tui", env, ["--name", "work"], RETIREMENT);
  refuse("tui", env, ["--name=orch"], RETIREMENT);
  refuse("tui", env, ["--name", "work", "--attach"], RETIREMENT);
  refuse("tui", env, ["--attach", "--name", "work"], RETIREMENT);
  refuse("tui", env, ["--name"], RETIREMENT);
  refuse("tui", env, ["--name", "--attach"], RETIREMENT);
  refuse("tui", env, ["--name", "--"], RETIREMENT);
});

test("bin/tui.sh: -- after the boundary is prompt text — --name there is never parsed", () => {
  const { env } = stubEnv();
  const r = spawnSync(TUI, ["--", "--name", "work"], { cwd: ROOT, encoding: "utf8", env });
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes(DOCKER_REFUSAL), `the run must proceed to the docker checks\nstderr: ${r.stderr}`);
  assert.ok(!r.stderr.includes(RETIREMENT), "the boundary was not honored — --name leaked into the parser");
});

test("bin/afk.sh --name: the same retirement refusal, and the usage header no longer documents --name", () => {
  const { env } = stubEnv();
  refuse("afk", env, ["--name", "work"], RETIREMENT);
  refuse("afk", env, ["--name=w"], RETIREMENT);
  refuse("afk", env, ["--name"], RETIREMENT);
  const help = spawnSync(AFK, ["-h"], { cwd: ROOT, encoding: "utf8", env });
  assert.equal(help.status, 0, help.stderr);
  assert.ok(!help.stdout.includes("--name"), "afk.sh usage still documents the retired --name flag");
});

test("bin/afk.sh --model: the model verdict refuses at the parse boundary, before any docker check", () => {
  const { env } = stubEnv();
  refuse("afk", env, ["--model", "a/b"], "the AFK model must be <provider>/<model-id>:<thinking>");
  refuse("afk", env, ["--model", "a/b:bogus"], "the AFK model must be <provider>/<model-id>:<thinking>");
  refuse("afk", env, ["--model=", "--rebuild"], "the AFK model must be <provider>/<model-id>:<thinking>");
  const r = spawnSync(AFK, ["--model", "greenpt/glm-5.3-flash:high"], { cwd: ROOT, encoding: "utf8", env });
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes(DOCKER_REFUSAL), `a well-formed model must proceed to the docker checks\nstderr: ${r.stderr}`);
});

test("bin/lib/tsname.sh: the module owns the --model verdict the launchers consume — a direct probe settles a well-formed model and defaults when unset", () => {
  const { env } = stubEnv();
  const probe = (script) => spawnSync("bash", ["-c", script], { cwd: ROOT, encoding: "utf8", env });
  const accepts = probe('source bin/lib/tsname.sh; tsname_arg_model "help model" --model a/b:high; tsname_model_verify "help model" exit 3; printf "AFK_MODEL=<%s>" "$AFK_MODEL"');
  assert.equal(accepts.status, 0, accepts.stderr);
  assert.ok(accepts.stdout.includes("AFK_MODEL=<a/b:high>"), accepts.stdout);
  const defaults = probe('source bin/lib/tsname.sh; unset AFK_MODEL; tsname_model_verify "help model" exit 3; printf "AFK_MODEL=<%s>" "$AFK_MODEL"');
  assert.equal(defaults.status, 0, defaults.stderr);
  assert.ok(/AFK_MODEL=<[^ ]+:[a-z]+>/.test(defaults.stdout), defaults.stdout);
});

const extractTailnetState = () => {
  const lines = readFileSync(TUI, "utf8").split("\n");
  const start = lines.indexOf("mac_tailnet_state() {");
  assert.ok(start !== -1, "bin/tui.sh lost mac_tailnet_state() — the Mac tailnet state line is gone");
  const end = lines.indexOf("}", start);
  assert.ok(end > start, "mac_tailnet_state() block is malformed in bin/tui.sh");
  return lines.slice(start, end + 1).join("\n") + "\n";
};

const tailnetStateRun = (fnFile, mode, stubPath) =>
  spawnSync("bash", ["-c", '. "$1" && mac_tailnet_state', "tsstate", fnFile], {
    encoding: "utf8",
    timeout: spawnBackstopMs(),
    env: { ...process.env, TS_STUB_MODE: mode, PATH: `${stubPath}:${process.env.PATH}` },
  });

test("mac_tailnet_state: a Running Mac prints the on-tailnet state line and exits 0", () => {
  const fnFile = join(mkdtempSync(join(tmpdir(), "tsstate-")), "fn.sh");
  writeFileSync(fnFile, extractTailnetState());
  const { dir: stubPath } = stubEnv();
  const r = tailnetStateRun(fnFile, "running", stubPath);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "==> Mac tailnet state: on the tailnet\n");
  assert.equal(r.stderr, "");
});

test("mac_tailnet_state: a non-Running Mac warns on stderr and continues — never a refusal", () => {
  const fnFile = join(mkdtempSync(join(tmpdir(), "tsstate-")), "fn.sh");
  writeFileSync(fnFile, extractTailnetState());
  const { dir: stubPath } = stubEnv();
  const r = tailnetStateRun(fnFile, "idle", stubPath);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "==> Mac tailnet state: off the tailnet (Idle)\n");
  assert.match(r.stderr, /^WARNING: the Mac is off the tailnet/);
});

test("mac_tailnet_state: a silent status call reports cannot-tell (no status output)", () => {
  const fnFile = join(mkdtempSync(join(tmpdir(), "tsstate-")), "fn.sh");
  writeFileSync(fnFile, extractTailnetState());
  const { dir: stubPath } = stubEnv();
  const r = tailnetStateRun(fnFile, "empty", stubPath);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "==> Mac tailnet state: cannot tell (no status output)\n");
});

test("mac_tailnet_state: a hanging status call is killed within the 3s bound and reports cannot-tell", () => {
  const fnFile = join(mkdtempSync(join(tmpdir(), "tsstate-")), "fn.sh");
  writeFileSync(fnFile, extractTailnetState());
  const { dir: stubPath } = stubEnv();
  const t0 = Date.now();
  const r = tailnetStateRun(fnFile, "hang", stubPath);
  const elapsed = Date.now() - t0;
  assert.equal(r.status, 0, `rc=${r.status} stderr: ${r.stderr}`);
  assert.equal(r.stdout, "==> Mac tailnet state: cannot tell (status call did not return within 3s)\n");
  assert.ok(elapsed < 8000, `the status call must be bounded near 3s, took ${elapsed}ms`);
});

test("parseFlagSets: the #242 flag grounding did not hollow the extractor out (negative tests)", () => {
  assert.throws(
    () => parseFlagSets('while [[ $# -gt 0 ]]; do\ncase "$1" in\n  --a) X=1 ;;\n'),
    /not terminated/,
  );
  const parsed = parseFlagSets(
    'while [[ $# -gt 0 ]]; do\ncase "$1" in\n  --rebuild) R=1 ;;\n  --name=*) N=1 ;;\n  --attach) A=1 ;;\n  *) Z=1 ;;\nesac; shift\ndone',
  );
  assert.deepEqual([...parsed.accepted].sort(), ["--attach", "--rebuild"]);
  const initFlags = parseFlagSets(readFileSync(resolve(ROOT, "bin", "init-repo.sh"), "utf8"));
  assert.ok(initFlags.accepted.has("--yes") && initFlags.accepted.has("--model"), "init-repo.sh flag grounding broke");
});
