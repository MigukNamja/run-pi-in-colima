// Seam: bin/chief.sh — the Chief launcher (chief-bridge spec §2 D1/D2,
// §5–§6, build ticket #254). The proxy module's byte-level seams live in
// test/chiefproxy.test.mjs; this suite proves the LAUNCHER side offline:
//
//   - start: the key gate runs first (envcheck, ADR-0002), the image
//     build-if-needed (hash = Dockerfile.chief's bytes), a 256-bit chief-
//     scoped token minted per start, the proxy as a real host subprocess,
//     and the docker run assembly — -e pairs derived from models.json's
//     references (ONE owner, #59 shape), the volume, the read-only
//     sessions mount, single-instance by fixed name, --restart no (D1),
//     and NO push-capable credential anywhere (§6: GH_TOKEN structurally
//     unreachable).
//   - status is a heartbeat (§5): container + proxy process + report
//     channel (chiefProbe, unauthorized-but-alive classification) + audit
//     health; partial failures read DEGRADED with the failed probe named;
//     absences read DOWN; exit codes 0/1/2.
//   - stop reaps container + proxy and audits; restart re-keys the token.
//   - the audit log is continuous across BOTH writers (proxy + lifecycle)
//     and chiefAuditVerify still passes over a launcher-driven cycle.
//
// Offline proof: docker/npx are stubs on PATH (a state-dir-backed fake that
// records its argv); the proxy is REAL (loopback bind, no upstream — the
// fail-closed degradation is the proxy suite's proven seam); the census
// command is overridden (CHIEF_CENSUS_CMD) so herdr need not exist. Provider
// key plumbing uses GreenPT (the repo's fixture provider); HERDR_* values in
// the sandbox .env are fixture secrets.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const CHIEF_SH = resolve(ROOT, "bin", "chief.sh");

// The seeded part is the key gate's own inputs: envcheck + imagebuild work
// from the real modules (same gate the other launchers run); only docker/
// npx/herdr are stubbed. The provider fixture matches test/envcheck.test.mjs
// conventions: a .env with the key, models.json referencing it.
function makeSandbox(t) {
  const root = mkdtempSync(join(tmpdir(), "chiefsh-"));
  const bin = join(root, "bin"), lib = join(bin, "lib"), sc = join(root, ".sandcastle"), stubs = join(root, "stubs");
  const state = join(sc, "docker-state");
  for (const d of [bin, lib, sc, stubs, state]) mkdirSync(d, { recursive: true });
  cpSync(resolve(ROOT, "bin", "lib", "envcheck.sh"), join(lib, "envcheck.sh"));
  cpSync(resolve(ROOT, "bin", "lib", "imagebuild.sh"), join(lib, "imagebuild.sh"));
  cpSync(resolve(ROOT, "bin", "lib", "pimirror.sh"), join(lib, "pimirror.sh")); // imagebuild's own dependency
  cpSync(resolve(ROOT, "bin", "lib", "chief-proxy.mjs"), join(lib, "chief-proxy.mjs"));
  cpSync(resolve(ROOT, "Dockerfile.chief"), join(root, "Dockerfile.chief"));
  writeFileSync(join(sc, ".env"), 'GREENPT_API_KEY="sk-fixture-greenpt"\nHERDR_SOCKET_PATH=/nonexistent/herdr.sock\n');
  chmodSync(join(sc, ".env"), 0o600); // the key gate's own precondition
  writeFileSync(join(sc, "models.json"), JSON.stringify({
    providers: { greenpt: { apiKey: "${GREENPT_API_KEY}" } },
    "some-model": { provider: "greenpt", api: "openai-completions", id: "m1" },
  }, null, 2));
  // the fake docker: state-dir-backed, records argv of every call
  writeFileSync(join(stubs, "docker"), `#!/usr/bin/env bash
Faketate() { echo "\${CHIEF_TEST_STATE:-}"; }
STATE="\${CHIEF_TEST_STATE:?}"
mkdir -p "$STATE"
printf '%s\\n' "$*" >>"$STATE/calls.log"
case "$1" in
  info) exit 0 ;;
  container)
    if [ "$2" = inspect ]; then
      if [ -f "$STATE/container" ]; then
        if [ -n "\${INSPECT_FMT:-}" ]; then true; fi
        case "$3" in
          -f) if [ -f "$STATE/running" ]; then echo true; else echo false; fi ;;
          *) exit 0 ;;
        esac
      else
        exit 1
      fi
    fi ;;
  run)
    shift
    printf '%s\\n' "$*" >"$STATE/last-run-args"
    if [ -f "$STATE/run-fails" ]; then rm -f "$STATE/last-run-args"; exit 1; fi
    touch "$STATE/container" "$STATE/running"
    exit 0 ;;
  rm)
    rm -f "$STATE/container" "$STATE/running"
    exit 0 ;;
  image) exit 0 ;;
  logs) echo "container-logs-stub" ;;
  exec) echo "exec-stub $*" ;;
esac
exit 0
`);
  // npx stub: the build "succeeds" without sandcastle
  writeFileSync(join(stubs, "npx"), `#!/usr/bin/env bash
STATE="\${CHIEF_TEST_STATE:?}"
printf '%s\\n' "$*" >>"$STATE/npx-calls.log"
exit 0
`);
  // herdr: absent on purpose — the preflight WARN path (the census is
  // overridden via CHIEF_CENSUS_CMD; the proxy must start regardless)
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
    // census override: the status heartbeat's channel probe classifies
    // unauthorized-but-alive; the census CONTENT check lives inside the
    // authenticated container — the host-side launcher never needs herdr.
    CHIEF_CENSUS_CMD: "printf census-ok",
  };
  const cleanup = () => rmSync(root, { recursive: true, force: true });
  t?.after?.(cleanup);
  return { root, sc, env, state, logs: join(sc, "logs"), chiefDir: join(sc, "chief") };
}

function runVerb(sandbox, verb, ...args) {
  return spawnSync("bash", [CHIEF_SH, verb, ...args], {
    env: sandbox.env,
    encoding: "utf8",
    timeout: 30000,
  });
}

// waits for the proxy log to show its bind line (start polls it too; this
// keeps assertions race-free)
function proxyPort(sandbox) {
  const pf = join(sandbox.chiefDir, "proxy.port");
  for (let i = 0; i < 100 && !existsSync(pf); i++) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  return existsSync(pf) ? readFileSync(pf, "utf8").trim() : null;
}

const runArgs = (sandbox) => (existsSync(join(sandbox.state, "last-run-args")) ? readFileSync(join(sandbox.state, "last-run-args"), "utf8") : "");

test("chief.sh start: key gate first, then token + proxy + docker run assembly (D1/D2, ADR-0002, §6)", (t) => {
  const sb = makeSandbox(t);
  const r = runVerb(sb, "start");
  assert.equal(r.status, 0, `start failed: ${r.stderr}`);

  // the container: named single instance, no auto-restart, the volume, the
  // READ-ONLY sessions mount, models.json read-only into the chief home
  const args = runArgs(sb);
  assert.match(args, /--name chief/, "single instance by docker fixed name (D2)");
  assert.match(args, /--restart no/, "manual-start lifecycle — no auto-restart rung (D1)");
  assert.match(args, /-v chief-home:\/home\/chief/, "FM_HOME lives on the chief-home volume (D2)");
  assert.match(args, /-v [^ ]*\/\.sandcastle\/pi-sessions:\/sandcastle\/pi-sessions:ro/, "sessions mounted READ-ONLY");
  assert.match(args, /models\.json:\/home\/chief\/\.pi\/agent\/models\.json:ro/, "models.json mounts read-only into the chief home");

  // provider keys: derived from models.json's references through the gate —
  // the fixture key arrives; and GH_TOKEN is structurally unreachable (§6)
  assert.match(args, /GREENPT_API_KEY=sk-fixture-greenpt/, "provider key rides the key gate, not host env");
  assert.ok(!/-e GH_TOKEN/.test(args), "no GH_TOKEN -e — a push-capable credential is absent by construction (§6)");

  // the report credential: HERDR_BROKER_TOKEN is the chief token — 64 hex
  // (256-bit, node:crypto), minted per start, never written to disk
  const m = /-e HERDR_BROKER_TOKEN=([0-9a-f]{64})\b/.exec(args);
  assert.ok(m, "HERDR_BROKER_TOKEN is the chief-scoped 64-hex token");
  const tokenOnDisk = [join(sb.chiefDir, "proxy.pid"), join(sb.chiefDir, "proxy.port")]
    .map((f) => (existsSync(f) ? readFileSync(f, "utf8") : ""));
  assert.ok(!tokenOnDisk.some((s) => s.includes(m[1])), "the token never lands in the state files");

  // backend env + the proxy addr the container dials (host loopback IP from
  // the container's view, colima gwpath per §5)
  assert.match(args, /-e FM_BACKEND=herdr/, "FM_BACKEND pinned");
  assert.match(args, /-e HERDR_ENV=1/, "HERDR_ENV set for the fork extension");
  assert.match(args, /-e HERDR_BROKER_ADDR=192\.168\.5\.2:\d+/, "the container dials the proxy at the colima gateway, never herdr.sock");
  assert.ok(!args.includes("HERDR_SOCKET_PATH"), "raw herdr.sock path never reaches the container (§5)");
  const port = proxyPort(sb);
  assert.match(args, new RegExp(`-e HERDR_BROKER_ADDR=192\\.168\\.5\\.2:${port}\\b`), "the baked addr is the live proxy port");

  // the proxy is up as a host subprocess with its state written
  const pid = readFileSync(join(sb.chiefDir, "proxy.pid"), "utf8").trim();
  assert.ok(pid, "proxy pidfile written");
  const probe = spawnSync("kill", ["-0", pid]);
  assert.equal(probe.status, 0, "proxy process alive");

  // the audit log: startup evidence, correct shape (§6/§10). The audit
  // opens with the proxy's own lifecycle.proxy-start (its bind line) — the
  // launcher's ALLOW line follows.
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
  // kill the proxy behind the launcher's back: process-alive probe fails,
  // the container (stub) still runs — DEGRADED, not DOWN (§5 posture)
  const pid = readFileSync(join(sb.chiefDir, "proxy.pid"), "utf8").trim();
  process.kill(Number(pid), "SIGKILL");
  const degraded = runVerb(sb, "status");
  assert.equal(degraded.status, 1, "a partial failure is DEGRADED, never a bare up");
  assert.match(degraded.stdout, /chief status: DEGRADED/);
  assert.match(degraded.stdout, /proxy-process/, "the failed probe names itself");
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

test("chief.sh stop reaps container + proxy and audits; a start over a live instance is refused (no orphaned token)", (t) => {
  const sb = makeSandbox(t);
  runVerb(sb, "start");
  const r = runVerb(sb, "stop");
  assert.equal(r.status, 0, `stop failed: ${r.stderr}`);
  assert.ok(!existsSync(sb.state) || !existsSync(join(sb.state, "container")), "container reaped in the stub");
  assert.ok(!existsSync(join(sb.chiefDir, "proxy.pid")), "proxy pidfile gone");
  assert.ok(!existsSync(join(sb.chiefDir, "proxy.port")), "port file gone");
  const audit = readFileSync(join(sb.logs, "chief-audit.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(audit.some((o) => o.action_class === "lifecycle.stop" && o.decision === "ALLOW"), "the stop is audited too");

  // start over a live container dies loudly (single-instance is docker's fix)
  writeFileSync(join(sb.state, "container"), "");
  const refused = runVerb(sb, "start");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /already exists/);

  // start over a live PROXY is refused too — a second mint would orphan the
  // first token's proxy
  rmSync(join(sb.state, "container"), { force: true });
  mkdirSync(sb.chiefDir, { recursive: true });
  writeFileSync(join(sb.chiefDir, "proxy.pid"), String(process.pid)); // any live pid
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

test("chief.sh: the full cycle keeps the audit continuous across BOTH writers (proxy + lifecycle) — chiefAuditVerify still passes", async (t) => {
  const sb = makeSandbox(t);
  runVerb(sb, "start");
  // a lifecycle line from the launcher... stop writes one; the proxy may
  // have written none yet (no traffic) — the point is the SEQ never breaks
  // between writers, so verify over the launcher-driven cycle end to end.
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
