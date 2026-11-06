
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const CHIEF_SH = resolve(ROOT, "bin", "chief.sh");
const CHIEF_FM_PIN = "49dc31b287f6f36b5663ac2b9f73bc45c2ebb3bf";

function makeSandbox(t) {
  const root = mkdtempSync(join(tmpdir(), "chiefsh-"));
  const bin = join(root, "bin"), lib = join(bin, "lib"), sc = join(root, ".sandcastle"), stubs = join(root, "stubs");
  const state = join(sc, "docker-state");
  for (const d of [bin, lib, sc, stubs, state]) mkdirSync(d, { recursive: true });
  cpSync(resolve(ROOT, "bin", "lib", "envcheck.sh"), join(lib, "envcheck.sh"));
  cpSync(resolve(ROOT, "bin", "lib", "seamcontract.sh"), join(lib, "seamcontract.sh"));
  cpSync(resolve(ROOT, "bin", "lib", "imagebuild.sh"), join(lib, "imagebuild.sh"));
  cpSync(resolve(ROOT, "bin", "lib", "pimirror.sh"), join(lib, "pimirror.sh"));
  cpSync(resolve(ROOT, "bin", "lib", "chief-proxy.mjs"), join(lib, "chief-proxy.mjs"));
  cpSync(resolve(ROOT, "bin", "lib", "chief-mandate.mjs"), join(lib, "chief-mandate.mjs"));
  cpSync(resolve(ROOT, "Dockerfile.chief"), join(root, "Dockerfile.chief"));
  const store = join(root, "chief-store");
  mkdirSync(store, { recursive: true });
  writeFileSync(join(store, "forwards.env"), 'TAILSCALE_AUTHKEY="tskey-fixture-reusable-ephemeral"\nHERDR_SOCKET_PATH=/nonexistent/herdr.sock\n');
  chmodSync(join(store, "forwards.env"), 0o600);
  writeFileSync(join(sc, "models.json"), JSON.stringify({
    providers: { greenpt: { apiKey: "${GREENPT_API_KEY}" } },
    "some-model": { provider: "greenpt", api: "openai-completions", id: "m1" },
  }, null, 2));
  writeFileSync(join(stubs, "docker"), `#!/usr/bin/env bash
Faketate() { echo "\${CHIEF_TEST_STATE:-}"; }
STATE="\${CHIEF_TEST_STATE:?}"
mkdir -p "$STATE"
printf '%s\\n' "$*" >>"$STATE/calls.log"
case "$1" in
  info) exit 0 ;;
  container)
    if [ -f "$STATE/inspect-flakes" ]; then exit 1; fi
    if [ "$2" = inspect ]; then
      if [ -f "$STATE/container" ]; then
        if [ -n "\${INSPECT_FMT:-}" ]; then true; fi
        case "$3" in
          -f) case "$4" in
                *State.Running*) if [ -f "$STATE/running" ]; then echo true; else echo false; fi ;;
                *.Image*) echo "sha256:1111111111111111111111111111111111111111111111111111111111111111" ;;
                *) exit 0 ;;
              esac ;;
          *) exit 0 ;;
        esac
      else
        exit 1
      fi
    fi ;;
  run)
    case "$*" in
      *"--entrypoint sh"*)
        exit 0 ;;
    esac
    shift
    printf '%s\\n' "$*" >"$STATE/last-run-args"
    if [ -f "$STATE/run-fails" ]; then rm -f "$STATE/last-run-args"; exit 1; fi
    touch "$STATE/container"
    if [ ! -f "$STATE/die-after-run" ]; then touch "$STATE/running"; fi
    exit 0 ;;
  rm)
    rm -f "$STATE/container" "$STATE/running"
    exit 0 ;;
  image)
    if [ "$2" = inspect ] && [ "$3" = "--format" ]; then
      if [ -f "$STATE/img-pin" ]; then
        cat "$STATE/img-pin"
      else
        echo "${CHIEF_FM_PIN}"
      fi
    fi
    exit 0 ;;
  logs) echo "container-logs-stub"; echo "chief-reconcile failed: reconcile refusal (die-after-run fixture, #307 shape)" ;;
  stop) exit 0 ;;
  exec)
    case "$*" in
      *"rev-parse HEAD"*)
        if [ -f "$STATE/fm-gone" ]; then exit 3; fi
        if [ -f "$STATE/fm-broken" ]; then printf 'fatal: not a git repository\\n' >&2; exit 4; fi
        if [ -f "$STATE/fm-head" ]; then
          cat "$STATE/fm-head"
        else
          echo "${CHIEF_FM_PIN}"
        fi
        if [ -f "$STATE/fm-dirty" ]; then printf ' M tracked.txt\\n'; fi ;;
      *"ts-trial joincheck"*)
        # probe (e): joined unless the test marks the sandbox off-tailnet
        if [ -f "$STATE/ts-off" ]; then printf 'NeedsLogin\tfalse\n'
        elif [ -f "$STATE/ts-offline" ]; then printf 'Running\tfalse\n'
        else printf 'Running\ttrue\n'; fi ;;
      *"/opt/chief-toolchain/manifest"*)
        if [ -f "$STATE/tc-missing" ]; then printf 'MISSING gh-axi\\n'; exit 1; fi
        if [ -f "$STATE/tc-manifest-missing" ]; then printf 'sh: 1: cannot open /opt/chief-toolchain/manifest: No such file\\n' >&2; exit 2; fi
        echo "TOOLCHAIN_OK" ;;
      *) echo "exec-stub $*" ;;
    esac ;;
esac
exit 0
`);
  writeFileSync(join(stubs, "npx"), `#!/usr/bin/env bash
STATE="\${CHIEF_TEST_STATE:?}"
printf '%s\\n' "$*" >>"$STATE/npx-calls.log"
exit 0
`);
  chmodSync(join(stubs, "docker"), 0o755);
  chmodSync(join(stubs, "npx"), 0o755);
  const env = {
    ...process.env,
    PATH: `${stubs}:${process.env.PATH}`,
    CHIEF_ROOT: root,
    CHIEF_TEST_STATE: join(sc, "docker-state"),
    CHIEF_STATE_DIR: join(sc, "chief"),
    CHIEF_LOGS_DIR: join(sc, "logs"),
    CHIEF_BUILD_ARGS: "",
    CHIEF_CENSUS_CMD: "printf census-ok",
    CHIEF_START_LIVENESS_SECS: "0",
    CHIEF_PROXY_STORE_DIR: store,
  };
  const cleanup = () => rmSync(root, { recursive: true, force: true });
  t?.after?.(cleanup);
  return { root, sc, env, state, logs: join(sc, "logs"), chiefDir: join(sc, "chief"), store };
}

function runVerb(sandbox, verb, ...args) {
  return spawnSync("bash", [CHIEF_SH, verb, ...args], {
    env: sandbox.env,
    encoding: "utf8",
    timeout: 30000,
  });
}

function proxyDiag(sandbox) {
  const log = join(sandbox.logs, "chief-proxy.log");
  const body = existsSync(log) ? readFileSync(log, "utf8") : "(no log file)";
  const nodeV = spawnSync("node", ["--version"], { encoding: "utf8" }).stdout?.trim() ?? "?";
  const bashV = spawnSync("bash", ["--version"], { encoding: "utf8" }).stdout?.split("\n")[0]?.trim() ?? "?";
  return `\n--- chief-proxy.log (${body.length} bytes) ---\n${body.slice(-4000)}\n--- node ${nodeV}; ${bashV} ---`;
}

function touch(path) {
  writeFileSync(path, "");
}

function proxyPort(sandbox) {
  const pf = join(sandbox.chiefDir, "proxy.port");
  for (let i = 0; i < 100 && !existsSync(pf); i++) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  return existsSync(pf) ? readFileSync(pf, "utf8").trim() : null;
}

test("chief.sh rpc: a live container is required, then a pipe (never a pty) into the baked driver client (§A1.8 client surface)", (t) => {
  const sb = makeSandbox(t);
  const refused = runVerb(sb, "rpc");
  assert.notEqual(refused.status, 0, "rpc against a non-existent container refuses loudly");
  assert.match(refused.stderr, /does not exist.*start/);
  touch(join(sb.state, "container"));
  touch(join(sb.state, "running"));
  const r = runVerb(sb, "rpc");
  assert.equal(r.status, 0, `rpc failed: ${r.stderr}`);
  const calls = readFileSync(join(sb.state, "calls.log"), "utf8");
  assert.match(calls, /exec -i chief \/usr\/local\/bin\/chief-rpc-driver client/, "the rpc verb bridges host stdin to the baked driver's raw-pipe client");
  assert.doesNotMatch(calls, /exec -i -t|exec -it/, "no pty on the rpc surface — a line discipline in front of strict JSONL is the §A1.2 hazard");
});

test("chief.sh prompt: needs a message, execs without -i (prompt mode reads no stdin), passes the message verbatim (§A1.8)", (t) => {
  const sb = makeSandbox(t);
  touch(join(sb.state, "container"));
  touch(join(sb.state, "running"));
  const usage = runVerb(sb, "prompt");
  assert.notEqual(usage.status, 0, "prompt without a message refuses with usage");
  assert.match(usage.stderr, /usage: bin\/chief.sh prompt MESSAGE/);
  const r = runVerb(sb, "prompt", "Spawn one crew agent", "to echo crew-smoke-ok");
  assert.equal(r.status, 0, `prompt failed: ${r.stderr}`);
  const calls = readFileSync(join(sb.state, "calls.log"), "utf8");
  assert.match(calls, /exec chief \/usr\/local\/bin\/chief-rpc-driver prompt Spawn one crew agent to echo crew-smoke-ok/, "the message rides as driver argv, joined verbatim");
  assert.doesNotMatch(calls, /exec -i chief \/usr\/local\/bin\/chief-rpc-driver prompt/, "no -i on the prompt exec — the verb reads no stdin, so the exec holds no pipe open");
});

test("chief.sh status: the toolchain probe (sixth probe) — a missing/unrunnable manifest tool reads DEGRADED naming it, the live manifest reads UP (#295)", (t) => {
  const sb = makeSandbox(t);
  runVerb(sb, "start");
  writeFileSync(join(sb.state, "tc-missing"), "");
  const degraded = runVerb(sb, "status");
  assert.equal(degraded.status, 1, "a failed toolchain probe is DEGRADED, never a bare up");
  assert.match(degraded.stdout, /chief status: DEGRADED/);
  assert.match(degraded.stdout, / toolchain/, "the failed probe names itself");
  assert.match(degraded.stdout, /gh-axi/, "the probe names the missing TOOL, not just the probe class");
  assert.ok(!/chief status: UP/.test(degraded.stdout));

  rmSync(join(sb.state, "tc-missing"));
  const up = runVerb(sb, "status");
  assert.equal(up.status, 0, `a verifiable manifest reads UP again: ${up.stdout} ${up.stderr}`);
  assert.match(up.stdout, /toolchain verified/);
  runVerb(sb, "stop");
});

test("chief.sh status: an unreadable toolchain manifest reads DEGRADED — an image without the manifest cannot claim a verified toolchain (#295)", (t) => {
  const sb = makeSandbox(t);
  runVerb(sb, "start");
  writeFileSync(join(sb.state, "tc-manifest-missing"), "");
  const degraded = runVerb(sb, "status");
  assert.equal(degraded.status, 1);
  assert.match(degraded.stdout, / toolchain/);
  assert.match(degraded.stdout, /manifest unreadable/, "the reason names the manifest, not a generic probe failure");
  runVerb(sb, "stop");
});

test("chief.sh: the toolchain smoke battery rides IMAGE_SMOKE into the build-if-needed gate — the build hard-fails unless every manifest tool resolves and runs (#295 verify-at-start)", (t) => {
  const src = readFileSync(CHIEF_SH, "utf8");
  assert.match(src, /IMAGE_SMOKE=chief_toolchain_smoke image_ensure/, "the build-if-needed delegates to the chief smoke battery");
  assert.match(src, /chief_toolchain_smoke\(\) \{/, "the battery exists in the launcher's process (image_resolve resolves it by name)");
  assert.match(src, /chief_toolchain_probe\(\) \{/, "the status probe exists");
  const smoke = src.slice(src.indexOf("chief_toolchain_smoke() {"), src.indexOf("chief_build_if_needed() {"));
  assert.match(smoke, /command -v "\$name"/, "every manifest tool must resolve");
  assert.match(smoke, /"\$name" --version/, "and run — command -v alone is not verification");
  assert.match(smoke, /chromium --headless=new --no-sandbox/, "the acceptance is a real headless launch in-container, not merely command -v chromium");
  assert.match(smoke, /chief_die/, "a failed smoke must refuse, loudly");
});

const runArgs = (sandbox) => (existsSync(join(sandbox.state, "last-run-args")) ? readFileSync(join(sandbox.state, "last-run-args"), "utf8") : "");

test("chief.sh start: key gate first, then token + proxy + docker run assembly (D1/D2, ADR-0002, §6)", (t) => {
  const sb = makeSandbox(t);
  const r = runVerb(sb, "start");
  assert.equal(r.status, 0, `start failed: ${r.stderr}`);

  const args = runArgs(sb);
  assert.match(args, /-d --name chief/, "driver shape (§A1.2/A1.8): both `-t` and `-i` dropped — the driver owns pi's stdio via pipes; the §A1.7 fd-guard interim is retired");
  assert.ok(!/\s-t(\s|$)/.test(args) && !/--tty/.test(args), "no tty anywhere in the run args — a pty line-discipline in front of strict JSONL is the A1.2 hazard");
  assert.match(args, /--log-driver json-file/, "pi's protocol stdout lands in the json-file log — the interim event sink (§A1.7)");
  assert.match(args, /--log-opt max-size=10m/, "the protocol stream rotates — an unbounded json-file grows silently");
  assert.match(args, /--log-opt max-file=3/, "rotation bound pinned");
  assert.match(args, /--name chief/, "single instance by docker fixed name (D2)");
  assert.match(args, /--restart no/, "manual-start lifecycle — no auto-restart rung (D1)");
  assert.match(args, /-v chief-home:\/home\/chief/, "FM_HOME lives on the chief-home volume (D2)");
  assert.match(args, /-v [^ ]*\/\.sandcastle\/pi-sessions:\/sandcastle\/pi-sessions:ro/, "sessions mounted READ-ONLY");
  assert.match(args, /models\.json:\/home\/chief\/\.pi\/agent\/models\.json:ro/, "models.json mounts read-only into the chief home");

  assert.ok(!/-e GREENPT_API_KEY/.test(args) && !/-e GH_TOKEN/.test(args), "no provider key or GH_TOKEN -e — #357: the chief container gets credentials only through the per-run sidecar (§6)");

  const m = /-e HERDR_BROKER_TOKEN=([0-9a-f]{64})\b/.exec(args);
  assert.ok(m, "HERDR_BROKER_TOKEN is the chief-scoped 64-hex token");
  const tokenFile = join(sb.chiefDir, "proxy.token");
  assert.ok(existsSync(tokenFile), "the probe credential is persisted for a later status process (#296)");
  assert.equal(readFileSync(tokenFile, "utf8").trim(), m[1], "the persisted credential is the same token the container received");
  assert.equal(statSync(tokenFile).mode & 0o777, 0o600, "the token file is 0600 — a secret at rest holds the store's protection class");
  const tokenOnDisk = [join(sb.chiefDir, "proxy.pid"), join(sb.chiefDir, "proxy.port")]
    .map((f) => (existsSync(f) ? readFileSync(f, "utf8") : ""));
  assert.ok(!tokenOnDisk.some((s) => s.includes(m[1])), "the token never lands in the pid/port state files");

  assert.match(args, /-e FM_BACKEND=herdr/, "FM_BACKEND pinned");
  assert.match(args, /-e HERDR_ENV=1/, "HERDR_ENV set for the fork extension");
  assert.match(args, /-e HERDR_BROKER_ADDR=192\.168\.5\.2:\d+/, "the container dials the proxy at the colima gateway, never herdr.sock");
  assert.ok(!args.includes("HERDR_SOCKET_PATH"), "raw herdr.sock path never reaches the container (§5)");

  assert.match(args, /-e TAILSCALE_AUTHKEY=tskey-fixture-reusable-ephemeral/, "the tailnet key rides the gate into the container (ADR-0015)");

  assert.ok(!args.includes("--hostname"), "no --hostname: pi-tui-capt-<id> stays per-container unique");
  const port = proxyPort(sb);
  assert.match(args, new RegExp(`-e HERDR_BROKER_ADDR=192\\.168\\.5\\.2:${port}\\b`), "the baked addr is the live proxy port");

  const pid = readFileSync(join(sb.chiefDir, "proxy.pid"), "utf8").trim();
  assert.ok(pid, "proxy pidfile written");
  const probe = spawnSync("kill", ["-0", pid]);
  assert.equal(probe.status, 0, "proxy process alive");

  const audit = readFileSync(join(sb.logs, "chief-audit.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const startLine = audit.find((o) => o.action_class === "lifecycle.start");
  assert.ok(startLine, "the start is audited");
  assert.equal(startLine.decision, "ALLOW");
  assert.match(startLine.target, /container:chief/);

  runVerb(sb, "stop");
});

test("chief.sh status: UP on a live instance (heartbeat: container + proxy + channel + audit)", (t) => {
  const sb = makeSandbox(t);
  runVerb(sb, "start");
  const r = runVerb(sb, "status");
  assert.equal(r.status, 0, `status should read UP: ${r.stdout} ${r.stderr}`);
  assert.match(r.stdout, /chief status: UP/, "the heartbeat verdict");
  assert.match(r.stdout, /audit continuous/);
  runVerb(sb, "stop");
});

test("chief.sh status: DOWN when never started (exit 2), DEGRADED when the proxy dies (exit 1, probe named)", (t) => {
  const sb = makeSandbox(t);
  const down = runVerb(sb, "status");
  assert.equal(down.status, 2);
  assert.match(down.stdout, /chief status: DOWN/);
  assert.match(down.stdout, /never started/);

  runVerb(sb, "start");
  const pid = readFileSync(join(sb.chiefDir, "proxy.pid"), "utf8").trim();
  process.kill(Number(pid), "SIGKILL");
  const degraded = runVerb(sb, "status");
  assert.equal(degraded.status, 1, "a partial failure is DEGRADED, never a bare up");
  assert.match(degraded.stdout, /chief status: DEGRADED/);
  assert.match(degraded.stdout, /proxy-process/, "the failed probe names itself");
  runVerb(sb, "stop");
});

test("chief.sh status: the report-channel probe authenticates and fails closed (#296) — missing, unusable or refused credential reads DEGRADED naming report-channel, never UP", (t) => {
  const sb = makeSandbox(t);
  runVerb(sb, "start");
  const tokenFile = join(sb.chiefDir, "proxy.token");
  const goodToken = readFileSync(tokenFile, "utf8").trim();
  assert.match(goodToken, /^[0-9a-f]{64}$/, "fixture: start persisted the 64-hex credential");

  const degraded = (label) => {
    const r = runVerb(sb, "status");
    assert.equal(r.status, 1, `${label}: a partial failure is DEGRADED, never a bare up`);
    assert.match(r.stdout, /chief status: DEGRADED/);
    assert.match(r.stdout, /report-channel/, `${label}: the failed probe names itself`);
    assert.ok(!/UP/.test(r.stdout), `${label}: never a bare UP`);
    return r;
  };

  rmSync(tokenFile);
  degraded("missing credential");

  writeFileSync(tokenFile, "not-a-token\n");
  degraded("unusable credential");

  writeFileSync(tokenFile, "b".repeat(64) + "\n");
  degraded("refused (wrong token — the #296 shape: an unauthorized answer is channel-DEAD)");

  writeFileSync(tokenFile, goodToken + "\n");
  const up = runVerb(sb, "status");
  assert.equal(up.status, 0, `restored credential reads UP again: ${up.stdout} ${up.stderr}`);
  assert.match(up.stdout, /chief status: UP/);
  runVerb(sb, "stop");
});

test("chief.sh status: a stale persisted token after a restart re-key reads DEGRADED (report-channel), a stop leaves no token file", (t) => {
  const sb = makeSandbox(t);
  runVerb(sb, "start");
  writeFileSync(join(sb.chiefDir, "proxy.token"), "c".repeat(64) + "\n");
  const stale = runVerb(sb, "status");
  assert.equal(stale.status, 1);
  assert.match(stale.stdout, /report-channel/);
  runVerb(sb, "stop");
  assert.ok(!existsSync(join(sb.chiefDir, "proxy.token")), "stop reaps the probe credential with the rest of the start-time state");
  runVerb(sb, "start");
  assert.match(readFileSync(join(sb.chiefDir, "proxy.token"), "utf8"), /^[0-9a-f]{64}\n$/, "the next start re-persists a fresh 64-hex credential");
  runVerb(sb, "stop");
});

test("chief.sh status: DEGRADED on a broken audit log (seq discontinuity) — the log is the only evidence, so it is probed", (t) => {
  const sb = makeSandbox(t);
  runVerb(sb, "start");
  const auditPath = join(sb.logs, "chief-audit.log");
  const lines = readFileSync(auditPath, "utf8").trim().split("\n");
  const last = JSON.parse(lines.at(-1));
  writeFileSync(auditPath, [...lines, JSON.stringify({ ...last, seq: last.seq + 6, action_class: "forged" })].join("\n"));
  const r = runVerb(sb, "status");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /audit-log/, "the broken audit names its probe");
  runVerb(sb, "stop");
});

test("chief.sh start: the tailnet key is gate-required fail-closed (ADR-0015) — absent/placeholder refuses before any build (#357: the store's forwards.env is the one source)", (t) => {
  const sb = makeSandbox(t);
  const fwd = join(sb.store, "forwards.env");

  writeFileSync(fwd, 'HERDR_SOCKET_PATH=/nonexistent/herdr.sock\n');
  const absent = runVerb(sb, "start");
  assert.notEqual(absent.status, 0, "a keyless start must refuse — 'always joins' is only honest if keyless cannot happen");
  assert.match(absent.stderr, /TAILSCALE_AUTHKEY/, "the refusal names the key (module-owned wording, store-shaped since #357)");
  assert.ok(!existsSync(join(sb.state, "last-run-args")), "nothing reached docker run");

  writeFileSync(fwd, 'TAILSCALE_AUTHKEY=""\nHERDR_SOCKET_PATH=/nonexistent/herdr.sock\n');
  const empty = runVerb(sb, "start");
  assert.notEqual(empty.status, 0, "an empty value is not a key — presence means a non-empty value (#357: env_forward_supplied)");
  assert.match(empty.stderr, /TAILSCALE_AUTHKEY/);

  writeFileSync(fwd, 'TAILSCALE_AUTHKEY="tskey-fixture-reusable-ephemeral"\nHERDR_SOCKET_PATH=/nonexistent/herdr.sock\n');
  const ok = runVerb(sb, "start");
  assert.equal(ok.status, 0, `start with a real key should pass: ${ok.stderr}`);
  runVerb(sb, "stop");
});

test("chief.sh start with HERDR_SOCKET_PATH absent everywhere refuses loudly (regression #281: set -e × command-substitution status)", (t) => {
  const sb = makeSandbox(t);
  writeFileSync(join(sb.store, "forwards.env"), 'TAILSCALE_AUTHKEY="tskey-fixture-reusable-ephemeral"\n');
  const env = { ...sb.env };
  delete env.HERDR_SOCKET_PATH;
  delete env.CHIEF_SOCKET_PATH;
  const r = spawnSync("bash", [CHIEF_SH, "start"], { env, encoding: "utf8", timeout: 30000 });
  assert.notEqual(r.status, 0, "the start must refuse — an unresolved socket path is fatal");
  assert.match(r.stderr, /herdr socket path unresolved/, "the refusal is the named one at the end of the fallback chain, never a silent set -e exit");
  assert.ok(!existsSync(join(sb.state, "last-run-args")), "nothing reached docker run");
});

test("chief_env_get contract: absent key and vanished .env both yield empty output + status 0 (#281)", (t) => {
  const sb = makeSandbox(t);
  const env = { ...sb.env };
  delete env.HERDR_SOCKET_PATH;
  const script = [
    `source '${CHIEF_SH}' >/dev/null 2>&1`,
    "out=$(chief_env_get ABSENT_KEY); s1=$?",
    `rm -f '${join(sb.store, "forwards.env")}'`,
    "out2=$(chief_env_get TAILSCALE_AUTHKEY); s2=$?",
    'printf "s1=%s out=[%s] s2=%s out2=[%s]" "$s1" "$out" "$s2" "$out2"',
  ].join("\n");
  const r = spawnSync("bash", ["-c", script], { env, encoding: "utf8", timeout: 15000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "s1=0 out=[] s2=0 out2=[]", "absent key ⇒ 0/empty; vanished file ⇒ 0/empty — a bare assignment under set -e survives");
});

test("chief.sh start: an unreadable store forwards.env refuses named (#281 sweep, #357: the store file is the value source)", (t) => {
  const sb = makeSandbox(t);
  const fwd = join(sb.store, "forwards.env");
  writeFileSync(fwd, 'TAILSCALE_AUTHKEY="tskey-fixture-reusable-ephemeral"\n');
  chmodSync(fwd, 0o000);
  try {
    const r = runVerb(sb, "start");
    assert.notEqual(r.status, 0, "an unreadable forwards.env must be fatal at preflight");
    assert.match(r.stderr, /is not 0600 — chmod 600 .*forwards\.env/, "the refusal names the file and the fix");
    assert.ok(!existsSync(join(sb.state, "last-run-args")), "nothing reached docker run");
  } finally {
    chmodSync(fwd, 0o600);
  }
});

test("chief_build_if_needed: an unreadable Dockerfile.chief dies named at hash time, never silently (#281 sweep)", (t) => {
  const sb = makeSandbox(t);
  const script = [
    `source '${CHIEF_SH}' >/dev/null 2>&1`,
    `rm -f '${join(sb.root, "Dockerfile.chief")}'`,
    `chief_build_if_needed >/dev/null`,
  ].join("\n");
  const r = spawnSync("bash", ["-c", script], { env: sb.env, encoding: "utf8", timeout: 15000 });
  assert.notEqual(r.status, 0, "the hash failure must be fatal");
  assert.match(r.stderr, /image hash compute failed/, "the refusal names itself instead of a silent set -e exit");
});

test("chief.sh start with an unparseable models.json still assembles docker run (#357: the chief never parses models.json — the container's pi owns model config)", (t) => {
  const sb = makeSandbox(t);
  writeFileSync(join(sb.sc, "models.json"), "{not json");
  const r = runVerb(sb, "start");
  assert.equal(r.status, 0, `the chief must not gate on models.json shape: ${r.stderr}`);
  assert.match(readFileSync(join(sb.state, "last-run-args"), "utf8"), /models\.json:\/home\/chief\/\.pi\/agent\/models\.json:ro/, "the file still bind-mounts read-only — the container resolves its own config");
  runVerb(sb, "stop");
});

test("chief.sh: the gate is scoped to start-like paths — stop/status/logs work with NO tailnet key (a rotated key never strands a running chief, ADR-0015)", (t) => {
  const sb = makeSandbox(t);
  runVerb(sb, "start");
  writeFileSync(join(sb.store, "forwards.env"), 'HERDR_SOCKET_PATH=/nonexistent/herdr.sock\n');

  const status = runVerb(sb, "status");
  assert.ok(!/TAILSCALE_AUTHKEY/.test(status.stderr), "status never demands the key");
  assert.equal(status.status, 0, `the fixture is healthy — status reads UP, not the gate: ${status.stdout} ${status.stderr}`);

  const stopped = runVerb(sb, "stop");
  assert.equal(stopped.status, 0, `stop must work keyless: ${stopped.stderr}`);
  assert.match(readFileSync(join(sb.state, "calls.log"), "utf8"), /^rm /m, "the container was removed — cleanup never gated");
});

test("chief.sh stop is graceful: docker stop --time precedes the rm (ADR-0013/0015 teardown posture)", (t) => {
  const sb = makeSandbox(t);
  runVerb(sb, "start");
  const stopped = runVerb(sb, "stop");
  assert.equal(stopped.status, 0, `stop failed: ${stopped.stderr}`);
  const calls = readFileSync(join(sb.state, "calls.log"), "utf8").trim().split("\n");
  const stopIdx = calls.findIndex((c) => /^stop /.test(c));
  const rmIdx = calls.findIndex((c) => /^rm /.test(c));
  assert.ok(stopIdx >= 0, "docker stop ran (SIGTERM → chief-hold.sh logs the tailnet node out)");
  assert.match(calls[stopIdx], /--time=15 chief/, "the 15s backstop (≤6s teardown + ≤5s pi kill sit under it)");
  assert.ok(rmIdx > stopIdx, "the rm follows the graceful stop — never a bare rm -f first");
});

test("chief.sh status: probe (e) — an UP-but-off-tailnet container reads DEGRADED with the tailnet probe named (ADR-0015)", (t) => {
  const sb = makeSandbox(t);
  runVerb(sb, "start");
  writeFileSync(join(sb.state, "ts-off"), "");
  const degraded = runVerb(sb, "status");
  assert.equal(degraded.status, 1, "process-alive ≠ channel-alive: joined-ness is probed, not assumed");
  assert.match(degraded.stdout, /chief status: DEGRADED/);
  assert.match(degraded.stdout, / tailnet/, "the failed probe names itself");

  writeFileSync(join(sb.state, "ts-offline"), "");
  rmSync(join(sb.state, "ts-off"));
  const offline = runVerb(sb, "status");
  assert.equal(offline.status, 1, "backend Running but Self.Online false is still off-tailnet in practice");
  assert.match(offline.stdout, / tailnet/);

  rmSync(join(sb.state, "ts-offline"));
  const up = runVerb(sb, "status");
  assert.equal(up.status, 0, `back to UP once joined: ${up.stdout} ${up.stderr}`);
  assert.match(up.stdout, /tailnet joined/);
  runVerb(sb, "stop");
});

test("chief.sh stop reaps container + proxy and audits; a start over a live instance is refused (no orphaned token)", (t) => {
  const sb = makeSandbox(t);
  runVerb(sb, "start");
  const r = runVerb(sb, "stop");
  assert.equal(r.status, 0, `stop failed: ${r.stderr}`);
  assert.ok(!existsSync(sb.state) || !existsSync(join(sb.state, "container")), "container reaped in the stub");
  assert.ok(!existsSync(join(sb.chiefDir, "proxy.pid")), "proxy pidfile gone");
  assert.ok(!existsSync(join(sb.chiefDir, "proxy.port")), "port file gone");
  assert.ok(!existsSync(join(sb.chiefDir, "proxy.token")), "probe token file gone");
  const audit = readFileSync(join(sb.logs, "chief-audit.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(audit.some((o) => o.action_class === "lifecycle.stop" && o.decision === "ALLOW"), "the stop is audited too");

  writeFileSync(join(sb.state, "container"), "");
  const refused = runVerb(sb, "start");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /already exists/);

  rmSync(join(sb.state, "container"), { force: true });
  mkdirSync(sb.chiefDir, { recursive: true });
  writeFileSync(join(sb.chiefDir, "proxy.pid"), String(process.pid));
  const refused2 = runVerb(sb, "start");
  assert.equal(refused2.status, 1);
  assert.match(refused2.stderr, /already running/);
  rmSync(join(sb.chiefDir, "proxy.pid"), { force: true });
});

test("chief.sh restart re-keys the scoped token (fresh 256-bit per start, §5)", (t) => {
  const sb = makeSandbox(t);
  runVerb(sb, "start");
  const t1 = /-e HERDR_BROKER_TOKEN=([0-9a-f]{64})/.exec(runArgs(sb))?.[1];
  runVerb(sb, "stop");
  runVerb(sb, "start");
  const t2 = /-e HERDR_BROKER_TOKEN=([0-9a-f]{64})/.exec(runArgs(sb))?.[1];
  assert.ok(t1 && t2, "both starts minted a token");
  assert.notEqual(t1, t2, "the token is re-keyed per start — restart re-keys (spec §5)");
  runVerb(sb, "stop");
});

test("chief.sh start: liveness is verified before the success banner (#308)", (t) => {
  const sb = makeSandbox(t);
  const r = runVerb(sb, "start");
  assert.equal(r.status, 0, `start failed: ${r.stderr}`);
  const calls = readFileSync(join(sb.state, "calls.log"), "utf8");
  assert.match(calls, /container inspect -f .*State\.Running.* chief/, "docker run is followed by a liveness inspect");
  assert.match(r.stdout, /chief started/, "a verified-alive container still reads the success banner");
  runVerb(sb, "stop");
});

test("chief.sh start: a container that dies within the liveness window reads a start FAILURE — banner never prints, the #307 log line reaches stderr (#308)", (t) => {
  const sb = makeSandbox(t);
  writeFileSync(join(sb.state, "die-after-run"), "");
  const r = runVerb(sb, "start");
  assert.equal(r.status, 1, `the start must fail, not banner: ${r.stdout} ${r.stderr}`);
  assert.ok(!/chief started/.test(r.stdout), "never a success banner for a container that died");
  assert.match(r.stderr, /chief-reconcile failed/, "the #307 shape: the container's own log line lands in start's stderr");
  assert.match(r.stderr, /died within the start liveness window/, "the refusal names the liveness gate");
  assert.ok(!existsSync(join(sb.chiefDir, "proxy.pid")), "the proxy was reaped — no half-started chief");
  assert.ok(!existsSync(join(sb.state, "container")), "the dead container was removed — the next start needs no manual stop");
  const flog = join(sb.logs, "chief-start-failure.log");
  assert.ok(existsSync(flog), "the full container log is preserved for the post-mortem");
  assert.match(readFileSync(flog, "utf8"), /chief-reconcile failed/);
  const audit = readFileSync(join(sb.logs, "chief-audit.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const startLine = audit.find((o) => o.action_class === "lifecycle.start");
  assert.ok(startLine, "the failed start is audited");
  assert.equal(startLine.decision, "DENY", "a dead container is never audited ALLOW");

  rmSync(join(sb.state, "die-after-run"));
  const retry = runVerb(sb, "start");
  assert.equal(retry.status, 0, `a clean re-start after the failure needs no manual stop: ${retry.stderr}`);
  runVerb(sb, "stop");
});

test("chief.sh start: a non-numeric CHIEF_START_LIVENESS_SECS is refused named, before docker run (#308)", (t) => {
  const sb = makeSandbox(t);
  const env = { ...sb.env, CHIEF_START_LIVENESS_SECS: "soon" };
  const r = spawnSync("bash", [CHIEF_SH, "start"], { env, encoding: "utf8", timeout: 30000 });
  assert.notEqual(r.status, 0, "garbage in the liveness knob must not surface as a bare sleep error");
  assert.match(r.stderr, /CHIEF_START_LIVENESS_SECS/, "the refusal names the knob");
  assert.ok(!existsSync(join(sb.state, "last-run-args")), "nothing reached docker run");
});

test("chief.sh start: an inspect that gives no answer fails the start WITHOUT tearing down — a daemon flake must never rm a live chief (#308)", (t) => {
  const sb = makeSandbox(t);
  writeFileSync(join(sb.state, "inspect-flakes"), "");
  const r = runVerb(sb, "start");
  assert.equal(r.status, 1, `the start must fail unconfirmed: ${r.stdout} ${r.stderr}`);
  assert.ok(!/chief started/.test(r.stdout), "no success banner without a confirmed liveness");
  assert.match(r.stderr, /could not confirm liveness/, "the refusal names the unconfirmed gate");
  assert.match(r.stderr, /nothing torn down/);
  assert.ok(existsSync(join(sb.state, "container")), "the container was NOT removed — a flaked inspect must never destroy a possibly-live chief");
  assert.ok(existsSync(join(sb.chiefDir, "proxy.pid")), "the proxy was NOT reaped — a live chief keeps its report channel");
  const audit = readFileSync(join(sb.logs, "chief-audit.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const startLine = audit.find((o) => o.action_class === "lifecycle.start");
  assert.equal(startLine.decision, "DENY", "an unconfirmed start is audited DENY");
  rmSync(join(sb.state, "inspect-flakes"));
  runVerb(sb, "stop");
});

test("chief.sh start: docker run failure reaps the proxy and audits DENY — no half-started chief", (t) => {
  const sb = makeSandbox(t);
  writeFileSync(join(sb.state, "run-fails"), "");
  const r = runVerb(sb, "start");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /docker run failed/);
  assert.ok(!existsSync(join(sb.chiefDir, "proxy.pid")), "the proxy was reaped");
  const audit = readFileSync(join(sb.logs, "chief-audit.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(audit.some((o) => o.action_class === "lifecycle.start" && o.decision === "DENY"), "the failed start is audited as DENY");
});

test("chief.sh update: re-pins the firstmate ref in Dockerfile.chief (tracked, diffable content) and refuses junk refs", (t) => {
  const sb = makeSandbox(t);
  const env = { ...sb.env, CHIEF_DOCKERFILE: join(sb.root, "Dockerfile.chief") };
  const pin = (ref) =>
    spawnSync("bash", ["-c", `source '${CHIEF_SH}' >/dev/null 2>&1; chief_pin_firstmate_ref '${ref}'`], { env, encoding: "utf8", timeout: 15000 });
  const r = pin("fedcba9876543210fedcba9876543210fedcba98");
  assert.equal(r.status, 0, r.stderr);
  const text = readFileSync(join(sb.root, "Dockerfile.chief"), "utf8");
  assert.match(text, /ARG FIRSTMATE_REF="fedcba9876543210fedcba9876543210fedcba98"/, "the pin landed in the tracked file");
  const bad = pin("main; rm -rf /tmp");
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /does not look like a git ref/, "a shell-shaped ref is refused, never interpolated");
});

test("chief.sh start under a bash-3.2-like interpreter (readarray builtin absent) still assembles docker run (regression #289: stock macOS bash)", (t) => {
  const sb = makeSandbox(t);
  const noreadarray = join(sb.sc, "no-readarray.bash");
  writeFileSync(noreadarray, "enable -n readarray 2>/dev/null || true\nenable -n mapfile 2>/dev/null || true\n");
  const env = { ...sb.env, BASH_ENV: noreadarray };
  const probe = spawnSync("bash", ["-c", "type -t readarray"], { env, encoding: "utf8" });
  assert.equal(probe.stdout.trim(), "", "the emulation must actually disable the readarray builtin, or this test is vacuous");
  const r = spawnSync("bash", [CHIEF_SH, "start"], { env, encoding: "utf8", timeout: 30000 });
  try {
    assert.ok(!/readarray: command not found/.test(r.stderr), "no bash-4-only builtin may be load-bearing: stock macOS bash is 3.2");
    assert.equal(r.status, 0, `start failed without the readarray builtin: ${r.stderr}${proxyDiag(sb)}`);
    assert.match(runArgs(sb), /--name chief/, "docker run was assembled without readarray");
  } finally {
    runVerb(sb, "stop");
  }
});

test("chief.sh: the full cycle keeps the audit continuous across BOTH writers (proxy + lifecycle) — chiefAuditVerify still passes", async (t) => {
  const sb = makeSandbox(t);
  runVerb(sb, "start");
  runVerb(sb, "stop");
  runVerb(sb, "start");
  runVerb(sb, "stop");
  const mod = await import("file://" + resolve(ROOT, "bin", "lib", "chief-proxy.mjs"));
  const v = mod.chiefAuditVerify(join(sb.logs, "chief-audit.log"), 1000);
  assert.equal(v.ok, true, `audit continuity broke across writers: ${v.reason}`);
  const lines = readFileSync(join(sb.logs, "chief-audit.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  for (const [i, o] of lines.entries()) {
    if (i > 0) assert.equal(o.seq, lines[i - 1].seq + 1, "seq increments across writers");
    assert.ok(["chief.sh", "chief-proxy"].includes(o.actor), "both writers identify themselves");
  }
});

test("#331: chief.sh and the proxy append concurrently — the audit lock keeps seq unique across both writers, no spurious discontinuity", async (t) => {
  const sb = makeSandbox(t);
  const auditPath = join(sb.logs, "chief-audit.log");
  const proxyModule = resolve(ROOT, "bin", "lib", "chief-proxy.mjs");
  const bashWriter = spawn(
    "bash",
    [
      "-c",
      `source ${JSON.stringify(CHIEF_SH)}; for i in $(seq 1 100); do chief_audit "test.chiefsh" "i:$i" "ALLOW"; done`,
    ],
    { env: sb.env, encoding: "utf8", timeout: 60000 },
  );
  const proxyWriter = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const m = await import(${JSON.stringify(proxyModule)});\nfor (let i = 0; i < 100; i++) m.chiefAuditAppend(${JSON.stringify(auditPath)}, { actor: "chief-proxy", action_class: "test.proxy", target: "-", decision: "DENY", origin: "self" });`,
    ],
    { env: sb.env, encoding: "utf8", timeout: 60000 },
  );
  const bashOut = [];
  const proxyOut = [];
  bashWriter.stdout.on("data", (d) => bashOut.push(d));
  bashWriter.stderr.on("data", (d) => bashOut.push(d));
  proxyWriter.stderr.on("data", (d) => proxyOut.push(d));
  const [bashCode, proxyCode] = await Promise.all([
    new Promise((r) => bashWriter.on("close", (c) => r(c))),
    new Promise((r) => proxyWriter.on("close", (c) => r(c))),
  ]);
  assert.equal(bashCode, 0, `chief.sh writer exited clean: ${bashOut.join("")}`);
  assert.equal(proxyCode, 0, `proxy writer exited clean: ${proxyOut.join("")}`);
  const lines = readFileSync(auditPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, 200, "both writers' 100 appends landed");
  const seqs = lines.map((l) => l.seq).sort((a, b) => a - b);
  assert.deepEqual(seqs, Array.from({ length: 200 }, (_, i) => i + 1), "no duplicate seq across the two writers — a unique 1..200 permutation");
  assert.ok(lines.some((l) => l.actor === "chief.sh") && lines.some((l) => l.actor === "chief-proxy"), "both writers present in the trail");
  const mod = await import("file://" + proxyModule);
  assert.equal(mod.chiefAuditVerify(auditPath, 200).ok, true, "the heartbeat's audit probe reads continuity, not a spurious DEGRADED");
  assert.ok(!existsSync(`${auditPath}.lock`), "no lock file outlives the writers");
});

test("#331 hardening: a non-numeric lock mtime (the GNU stat -f fallback window) never crashes the acquire loop and never steals the lock", (t) => {
  const sb = makeSandbox(t);
  const stubDir = join(sb.root, "statstub");
  mkdirSync(stubDir, { recursive: true });
  const statStub = join(stubDir, "stat");
  writeFileSync(statStub, "#!/usr/bin/env bash\nif [ \"$1\" = \"-c\" ]; then exit 1; fi\nif [ \"$1\" = \"-f\" ]; then\n  printf '  File: \"%s\"\\n  Size: 4096\\tBlocks: 8\\n' \"$3\"\n  exit 0\nfi\nexit 9\n");
  chmodSync(statStub, 0o755);
  const env = { ...sb.env, PATH: `${stubDir}:${sb.env.PATH}`, CHIEF_AUDIT_LOCK_WAIT_SECS: "0" };
  mkdirSync(sb.logs, { recursive: true });
  const lock = join(sb.logs, "chief-audit.log.lock");
  const r = spawnSync(
    "bash",
    ["-c", `source ${JSON.stringify(CHIEF_SH)}; printf '%s\\n' "$$" > ${JSON.stringify(lock)}; if chief_audit_lock_acquire ${JSON.stringify(lock)}; then echo rc=0; else echo rc=$?; fi`],
    { env, encoding: "utf8", timeout: 15000 },
  );
  assert.equal(r.status, 0, `acquire must not crash: ${r.stderr}`);
  assert.ok(!/unbound/.test(r.stderr), `no unbound-variable crash on a multiline mtime: ${r.stderr}`);
  assert.match(r.stdout, /rc=1/, "an unreadable mtime is treated as NOT stale — the lock is not stolen, acquire reports contested");
  assert.ok(existsSync(lock), "the contested lock survives the unknown-mtime window");
});

test("chief.sh status: the ref-drift probe (seventh probe) — a checkout at the image pin reads UP with both refs visible; stale/dirty/unlabeled/unreadable checkouts read DEGRADED naming ref-drift (#304)", (t) => {
  const sb = makeSandbox(t);
  runVerb(sb, "start");
  const up = runVerb(sb, "status");
  assert.equal(up.status, 0, `agreement reads UP: ${up.stdout} ${up.stderr}`);
  assert.match(up.stdout, /toolchain verified, firstmate checkout 49dc31b287f6f36b5663ac2b9f73bc45c2ebb3bf == image pin/, "the UP line names the running checkout ref");

  writeFileSync(join(sb.state, "fm-head"), "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n");
  const stale = runVerb(sb, "status");
  assert.equal(stale.status, 1, "a stale checkout is DEGRADED, never UP");
  assert.match(stale.stdout, /chief status: DEGRADED/);
  assert.match(stale.stdout, /ref-drift/, "the failed probe names itself");
  assert.match(stale.stdout, /aaaaaaa/, "the checkout's own ref is named");
  assert.match(stale.stdout, /49dc31b/, "the image pin is named");
  assert.ok(!/chief status: UP/.test(stale.stdout));

  writeFileSync(join(sb.state, "fm-head"), `${CHIEF_FM_PIN}\n`);
  writeFileSync(join(sb.state, "fm-dirty"), "");
  const dirty = runVerb(sb, "status");
  assert.equal(dirty.status, 1, "uncommitted local work over the pin is DEGRADED, not silent");
  assert.match(dirty.stdout, /ref-drift/);
  assert.match(dirty.stdout, /uncommitted local work/);

  rmSync(join(sb.state, "fm-dirty"));
  writeFileSync(join(sb.state, "img-pin"), "\n");
  const nolabel = runVerb(sb, "status");
  assert.equal(nolabel.status, 1, "an image without the pin LABEL cannot claim ref agreement");
  assert.match(nolabel.stdout, /ref-drift/);
  assert.match(nolabel.stdout, /carries no chief\.firstmate-ref pin/);
  rmSync(join(sb.state, "img-pin"));

  writeFileSync(join(sb.state, "fm-broken"), "");
  const broken = runVerb(sb, "status");
  assert.equal(broken.status, 1, "an unreadable checkout is DEGRADED, never assumed fine");
  assert.match(broken.stdout, /ref-drift/);
  rmSync(join(sb.state, "fm-broken"));

  writeFileSync(join(sb.state, "fm-gone"), "");
  const gone = runVerb(sb, "status");
  assert.equal(gone.status, 1, "a vanished checkout is DEGRADED, never assumed fine");
  assert.match(gone.stdout, /ref-drift/);
  rmSync(join(sb.state, "fm-gone"));

  const healed = runVerb(sb, "status");
  assert.equal(healed.status, 0, `a repaired checkout reads UP again: ${healed.stdout} ${healed.stderr}`);
  runVerb(sb, "stop");
});

test("chief.sh: CHIEF_CONTAINER and CHIEF_VOLUME are env-overridable — a scratch stack never touches the live names (#304)", (t) => {
  const sb = makeSandbox(t);
  const env = { ...sb.env, CHIEF_CONTAINER: "chief-scratch", CHIEF_VOLUME: "chief-scratch-home" };
  const r = spawnSync("bash", [CHIEF_SH, "start"], { env, encoding: "utf8", timeout: 30000 });
  assert.equal(r.status, 0, `${r.stderr}${proxyDiag(sb)}`);
  assert.match(runArgs(sb), /--name chief-scratch/, "the container name follows the override");
  assert.match(runArgs(sb), /-v chief-scratch-home:\/home\/chief/, "the volume name follows the override");
  assert.match(readFileSync(join(sb.logs, "chief-audit.log"), "utf8"), /container:chief-scratch/, "the audit names the overridden container");
  const stop = spawnSync("bash", [CHIEF_SH, "stop"], { env, encoding: "utf8", timeout: 30000 });
  assert.equal(stop.status, 0, stop.stderr);
  assert.match(readFileSync(join(sb.state, "calls.log"), "utf8"), /^stop --time=\d+ chief-scratch$/m, "teardown targets the overridden container");
});

test("chief.sh: --force-reseed rides docker run for start and update; unknown start/update flags are refused (#304)", (t) => {
  const sb = makeSandbox(t);
  const bad = runVerb(sb, "start", "--bogus");
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /unknown start argument/);
  assert.ok(!existsSync(join(sb.state, "last-run-args")), "a refused flag never reaches docker run");

  runVerb(sb, "start");
  assert.ok(!/-e CHIEF_FORCE_RESEED=1/.test(runArgs(sb)), "the default start leaves the override unset");
  runVerb(sb, "stop");

  runVerb(sb, "start", "--force-reseed");
  assert.match(runArgs(sb), /-e CHIEF_FORCE_RESEED=1/, `the forced start sets the override env the image's reconcile reads: ${runArgs(sb)}${proxyDiag(sb)}`);
  runVerb(sb, "stop");

  const r = runVerb(sb, "update", "--force-reseed", "fedcba9876543210fedcba9876543210fedcba98");
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(join(sb.root, "Dockerfile.chief"), "utf8"), /ARG FIRSTMATE_REF="fedcba9876543210fedcba9876543210fedcba98"/, "the re-pin landed");
  assert.match(runArgs(sb), /-e CHIEF_FORCE_RESEED=1/, "the forced update threads the override through the restart");
  runVerb(sb, "stop");

  const only = runVerb(sb, "update", "--force-reseed");
  assert.equal(only.status, 0, only.stderr);
  runVerb(sb, "stop");

  const junk = runVerb(sb, "update", "--wat");
  assert.equal(junk.status, 1);
  assert.match(junk.stderr, /unknown update argument/);
});
