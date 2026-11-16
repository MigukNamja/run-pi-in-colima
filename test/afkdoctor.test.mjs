import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { copyProxyFamily } from "./lib/proxymodules.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const DOCTOR_SRC = join(ROOT, "bin", "afk-doctor.sh");
const AFK_SH = join(ROOT, "bin", "afk.sh");
const TUI_SH = join(ROOT, "bin", "tui.sh");
const PROXY_MODELS = JSON.stringify({
  providers: {
    greenpt: { baseUrl: "https://api.greenpt.invalid/v1", apiKey: "no key required", models: [{ id: "glm-test" }] },
  },
});

const TOOLS = ["bash", "sh", "env", "date", "stat", "awk", "sed", "grep", "mktemp", "rm", "mv", "cp", "cat", "sleep", "mkdir", "chmod", "head", "tr", "sort", "node", "uname", "id", "dirname"];

function linkTool(binDir, t) {
  for (const base of ["/opt/homebrew/bin", "/opt/homebrew/opt/node/bin", "/usr/local/bin", "/usr/bin", "/bin"]) {
    const p = join(base, t);
    if (existsSync(p)) {
      symlinkSync(p, join(binDir, t));
      return;
    }
  }
  if (t === "node") symlinkSync(process.execPath, join(binDir, "node"));
}

function stubScript(dir, name, body) {
  const p = join(dir, "stub", name);
  writeFileSync(p, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(p, 0o755);
}

const LAUNCHCTL_STUB = 'if [[ -n "${LAUNCHCTL_LIST_FILE:-}" && -f "$LAUNCHCTL_LIST_FILE" ]]; then cat "$LAUNCHCTL_LIST_FILE"; fi\nexit 0';
const CRONTAB_STUB = 'if [[ "${1:-}" == "-l" && -n "${CRONTAB_FILE:-}" && -f "$CRONTAB_FILE" ]]; then cat "$CRONTAB_FILE"; fi\nexit 0';
const DOCKER_STUB = 'printf \'%s\\n\' "$*" >> "${DOCKER_LOG:-/dev/null}"\ncase "${1:-}" in info|version) exit 0 ;; run) exit 1 ;; esac\nexit 0';

const PROBE_PRELUDE = '[[ -n "${PROBE_LOG:-}" ]] && printf \'x\\n\' >> "$PROBE_LOG"\n';

const PROBE_STUBS = {
  ok: `${PROBE_PRELUDE}exit 0`,
  die: `${PROBE_PRELUDE}printf '%s\\n' "some early noise" >&2\nprintf '%s\\n' "ERROR: alpha refused because X" >&2\nprintf '%s\\n' "second line ZEDMARKER" >&2\nprintf '%s\\n' "third" >&2\nexit 1`,
  msg: `${PROBE_PRELUDE}printf '%s\\n' "$PROBE_MSG" >&2\nexit 1`,
  slow: `${PROBE_PRELUDE}sleep 30 </dev/null >/dev/null 2>&1`,
  signal: `${PROBE_PRELUDE}kill -TERM $$`,
};

function fixtureRepo({ probe = "ok", real = false, mechanisms = ["launchctl", "crontab"] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "afkdoctor-"));
  const fbin = join(dir, "fbin");
  mkdirSync(fbin);
  for (const t of TOOLS) linkTool(fbin, t);
  mkdirSync(join(dir, "stub"));
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(dir, ".sandcastle"));
  mkdirSync(join(dir, "home"));
  if (mechanisms.includes("launchctl")) stubScript(dir, "launchctl", LAUNCHCTL_STUB);
  if (mechanisms.includes("crontab")) stubScript(dir, "crontab", CRONTAB_STUB);
  stubScript(dir, "docker", DOCKER_STUB);
  copyFileSync(DOCTOR_SRC, join(dir, "bin", "afk-doctor.sh"));
  chmodSync(join(dir, "bin", "afk-doctor.sh"), 0o755);
  mkdirSync(join(dir, "bin", "lib", "afkdoctorlib"), { recursive: true });
  for (const part of ["common", "pin", "launchd", "cron", "age", "resolve", "probe", "check", "hook", "wire"]) {
    copyFileSync(join(ROOT, "bin", "lib", "afkdoctorlib", `${part}.sh`), join(dir, "bin", "lib", "afkdoctorlib", `${part}.sh`));
  }
  if (real) {
    mkdirSync(join(dir, "bin", "lib"), { recursive: true });
    for (const m of ["envcheck", "herdrrelease", "imagebuild", "pimirror", "nodedeps", "tsname", "launcherlib", "afksync"]) {
      copyFileSync(join(ROOT, "bin", "lib", `${m}.sh`), join(dir, "bin", "lib", `${m}.sh`));
    }
    for (const lib of ["envchecklib", "pimirrorlib", "imagebuildlib"]) cpSync(join(ROOT, "bin", "lib", lib), join(dir, "bin", "lib", lib), { recursive: true });
    copyFileSync(AFK_SH, join(dir, "bin", "afk.sh"));
    copyFileSync(TUI_SH, join(dir, "bin", "tui.sh"));
    chmodSync(join(dir, "bin", "afk.sh"), 0o755);
    chmodSync(join(dir, "bin", "tui.sh"), 0o755);
    copyProxyFamily(join(dir, ".sandcastle"));
    writeFileSync(join(dir, ".sandcastle", "models.json"), PROXY_MODELS);
    writeFileSync(join(dir, ".sandcastle", ".env"), "GH_TOKEN=\n");
    chmodSync(join(dir, ".sandcastle", ".env"), 0o600);
    const store = join(dir, "home", ".sandcastle-secrets");
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, "providers.json"), JSON.stringify({ version: 1, providers: { greenpt: { upstream: "https://api.greenpt.invalid/v1", port: 18434, apiKeyEnv: "GREENPT_API_KEY" } } }));
    writeFileSync(join(store, "provider-keys.env"), "GREENPT_API_KEY=sk-store-fixture\n");
    chmodSync(join(store, "provider-keys.env"), 0o600);
    writeFileSync(join(store, "forwards.env"), "GH_TOKEN=github_pat_fixture\nTAILSCALE_AUTHKEY=tskey-auth-fixture\n");
    chmodSync(join(store, "forwards.env"), 0o600);
  } else {
    const probeBody = PROBE_STUBS[probe] ?? PROBE_STUBS.ok;
    writeFileSync(join(dir, "bin", "afk.sh"), `#!/usr/bin/env bash\n${probeBody}\n`);
    chmodSync(join(dir, "bin", "afk.sh"), 0o755);
  }
  return dir;
}

function runDoctor(dir, args, extra = {}) {
  return spawnSync("bash", [join(dir, "bin", "afk-doctor.sh"), ...args], {
    encoding: "utf8",
    cwd: dir,
    input: extra.input ?? "",
    timeout: extra.timeout ?? 30000,
    env: {
      HOME: join(dir, "home"),
      PATH: `${join(dir, "stub")}:${join(dir, "fbin")}`,
      LAUNCHCTL_LIST_FILE: join(dir, "launchctl-list.txt"),
      CRONTAB_FILE: join(dir, "crontab.txt"),
      ...extra.env,
    },
  });
}

function theLine(r, label) {
  const lines = r.stdout.split("\n").filter((l) => l.trim() !== "");
  assert.equal(lines.length, 1, `${label}: check prints exactly one stdout line, got ${JSON.stringify(r.stdout)} (stderr: ${r.stderr})`);
  return lines[0];
}

function plistFor(dir, label) {
  const la = join(dir, "home", "Library", "LaunchAgents");
  mkdirSync(la, { recursive: true });
  const p = join(la, `${label}.plist`);
  writeFileSync(p, `<?xml version="1.0"?><plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array><string>${join(dir, "bin", "afk.sh")}</string></array></dict></plist>\n`);
  return p;
}

function launchctlLists(dir, labels) {
  writeFileSync(join(dir, "launchctl-list.txt"), labels.map((l) => `-\t0\t${l}`).join("\n") + (labels.length ? "\n" : ""));
}

function crontabHas(dir, lines) {
  writeFileSync(join(dir, "crontab.txt"), lines.length ? lines.join("\n") + "\n" : "");
}

const PIN = (dir) => join(dir, ".sandcastle", "afk-scheduler.pin");
const CACHE = (dir) => join(dir, ".sandcastle", "logs", "afk-doctor.line");
const ZSHRC = (dir) => join(dir, "home", ".zshrc");
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function presentAt(dir, label = "com.zeta.afk-queue") {
  plistFor(dir, label);
  launchctlLists(dir, [label]);
}

function writePin(dir, content) {
  writeFileSync(PIN(dir), content);
  chmodSync(PIN(dir), 0o600);
}

function seedCache(dir, { line = "AFK queue OK — seeded · preflight passes | last log 1m", age = 0 } = {}) {
  mkdirSync(join(dir, ".sandcastle", "logs"), { recursive: true });
  writeFileSync(CACHE(dir), `state=OK\nts=${Math.floor(Date.now() / 1000) - age}\nline=${line}\n`);
}

function touchLog(dir, name, ageSec) {
  const logs = join(dir, ".sandcastle", "logs");
  mkdirSync(logs, { recursive: true });
  const p = join(logs, name);
  writeFileSync(p, "log line\n");
  const t = new Date((Math.floor(Date.now() / 1000) - ageSec) * 1000);
  utimesSync(p, t, t);
}

test("afk-doctor.sh ships executable and parses as bash 3.2-era bash", () => {
  assert.ok(statSync(DOCTOR_SRC).mode & 0o111, "bin/afk-doctor.sh must be executable");
  const r = spawnSync("bash", ["-n", DOCTOR_SRC], { encoding: "utf8" });
  assert.equal(r.status, 0, `bash -n must pass: ${r.stderr}`);
});

test("check on a machine with no launchctl and no crontab prints one host-only line and exits 2", () => {
  const dir = fixtureRepo({ mechanisms: [] });
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 2, `expected exit 2, got ${r.status}: ${r.stderr}`);
  const line = theLine(r, "host-only");
  assert.match(line, /^AFK doctor: host-only — /);
  assert.match(r.stderr, /^\s*$/, "the host-only guard is quiet on stderr");
  rmSync(dir, { recursive: true, force: true });
});

test("check with nothing wired and nothing discovered prints DOWN with the wire remedy, exit 1, never cached", () => {
  const dir = fixtureRepo({});
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 1, `expected exit 1, got ${r.status}: ${r.stderr}`);
  const line = theLine(r, "down-nothing");
  assert.match(line, /^AFK QUEUE DOWN — no AFK scheduler found \(no launchd plist or crontab line names bin\/afk\.sh\) — enable one \(README AFK mode\), then re-run: bin\/afk-doctor\.sh wire\. \| last log never$/);
  assert.ok(!existsSync(CACHE(dir)), "a DOWN verdict is never cached");
  rmSync(dir, { recursive: true, force: true });
});

test("check names the paused-launchd remedy with the plist path and a literal $(id -u) for the owner to paste", () => {
  const dir = fixtureRepo({});
  plistFor(dir, "com.zeta.afk-queue");
  launchctlLists(dir, []);
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 1, r.stderr);
  const line = theLine(r, "paused-launchd");
  assert.match(line, /^AFK QUEUE DOWN — AFK scheduler not loaded — resume: launchctl bootstrap gui\/\$\(id -u\) .*\/com\.zeta\.afk-queue\.plist \| last log never$/);
  rmSync(dir, { recursive: true, force: true });
});

test("check names the paused-cron remedy with crontab -e", () => {
  const dir = fixtureRepo({});
  crontabHas(dir, [`# 30 2 * * * ${join(dir, "bin", "afk.sh")}`]);
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 1, r.stderr);
  const line = theLine(r, "paused-cron");
  assert.match(line, /^AFK QUEUE DOWN — AFK cron line commented out — resume: crontab -e \| last log never$/);
  rmSync(dir, { recursive: true, force: true });
});

test("check on exactly one loaded launchd scheduler prints the OK line with the unpinned flag and caches it", () => {
  const dir = fixtureRepo({});
  plistFor(dir, "com.zeta.afk-queue");
  launchctlLists(dir, ["com.zeta.afk-queue"]);
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 0, r.stderr);
  const line = theLine(r, "ok-unpinned");
  assert.equal(line, `AFK queue OK — launchd:com.zeta.afk-queue · unpinned — run: bin/afk-doctor.sh wire · preflight passes | last log never`);
  assert.ok(existsSync(CACHE(dir)), "an OK verdict is cached");
  assert.match(readFileSync(CACHE(dir), "utf8"), /^state=OK\nts=\d+\nline=/);
  rmSync(dir, { recursive: true, force: true });
});

test("check on exactly one loaded cron scheduler prints the schedule as the target", () => {
  const dir = fixtureRepo({});
  crontabHas(dir, [`*/5 * * * * ${join(dir, "bin", "afk.sh")} >> /dev/null 2>&1`]);
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 0, r.stderr);
  const line = theLine(r, "ok-cron");
  assert.equal(line, `AFK queue OK — cron:*/5 * * * * · unpinned — run: bin/afk-doctor.sh wire · preflight passes | last log never`);
  rmSync(dir, { recursive: true, force: true });
});

test("check with two loaded schedulers refuses to guess and names both", () => {
  const dir = fixtureRepo({});
  plistFor(dir, "com.alpha.afk");
  plistFor(dir, "com.beta.afk");
  launchctlLists(dir, ["com.alpha.afk", "com.beta.afk"]);
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 1, r.stderr);
  const line = theLine(r, "ambiguous");
  assert.match(line, /^AFK QUEUE DOWN — 2 loaded AFK schedulers \(com\.alpha\.afk, com\.beta\.afk\) — refusing to guess — re-run: bin\/afk-doctor\.sh wire to pin one\. \| last log never$/);
  rmSync(dir, { recursive: true, force: true });
});

test("the pin is authoritative: a pinned-and-loaded scheduler is OK even with the plist absent", () => {
  const dir = fixtureRepo({});
  launchctlLists(dir, ["com.pinned.afk"]);
  writePin(dir, "AFK_SCHEDULER_KIND=launchd\nAFK_SCHEDULER_LABEL=com.pinned.afk\n");
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 0, r.stderr);
  const line = theLine(r, "pinned-ok");
  assert.equal(line, "AFK queue OK — launchd:com.pinned.afk · preflight passes | last log never");
  rmSync(dir, { recursive: true, force: true });
});

test("a stale launchd pin with a different loaded scheduler degrades to DOWN with discovery named, never a false OK", () => {
  const dir = fixtureRepo({});
  plistFor(dir, "com.old.afk");
  plistFor(dir, "com.new.afk");
  launchctlLists(dir, ["com.new.afk"]);
  writePin(dir, "AFK_SCHEDULER_KIND=launchd\nAFK_SCHEDULER_LABEL=com.old.afk\n");
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 1, r.stderr);
  const line = theLine(r, "stale-pin");
  assert.match(line, /^AFK QUEUE DOWN — pinned com\.old\.afk not loaded; discovery found com\.new\.afk loaded — re-run: bin\/afk-doctor\.sh wire to re-point the pin\. \| last log never$/);
  rmSync(dir, { recursive: true, force: true });
});

test("a stale launchd pin whose plist is still on disk gets the resume command", () => {
  const dir = fixtureRepo({});
  plistFor(dir, "com.old.afk");
  launchctlLists(dir, []);
  writePin(dir, `AFK_SCHEDULER_KIND=launchd\nAFK_SCHEDULER_LABEL=com.old.afk\n`);
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 1, r.stderr);
  const line = theLine(r, "stale-pin-plist");
  assert.match(line, /^AFK QUEUE DOWN — pinned com\.old\.afk not loaded — resume: launchctl bootstrap gui\/\$\(id -u\) .*\/com\.old\.afk\.plist \| last log never$/);
  rmSync(dir, { recursive: true, force: true });
});

test("a stale launchd pin with nothing anywhere gets the re-wire remedy", () => {
  const dir = fixtureRepo({});
  launchctlLists(dir, []);
  writePin(dir, "AFK_SCHEDULER_KIND=launchd\nAFK_SCHEDULER_LABEL=com.old.afk\n");
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 1, r.stderr);
  assert.match(theLine(r, "stale-pin-gone"), /^AFK QUEUE DOWN — pinned com\.old\.afk not loaded — re-run: bin\/afk-doctor\.sh wire to re-point the pin\. \| last log never$/);
  rmSync(dir, { recursive: true, force: true });
});

test("a pinned cron line present verbatim is OK; commented out or replaced degrades with the named remedy", () => {
  const good = fixtureRepo({});
  let schedule = `*/5 * * * * ${join(good, "bin", "afk.sh")}`;
  crontabHas(good, [schedule]);
  writePin(good, `AFK_SCHEDULER_KIND=cron\nAFK_SCHEDULER_CRON_MATCH=${schedule}\n`);
  const ok = runDoctor(good, ["check"]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(theLine(ok, "pinned-cron-ok"), /^AFK queue OK — cron:\*\/5 \* \* \* \* · preflight passes \| last log never$/);

  const paused = fixtureRepo({});
  schedule = `*/5 * * * * ${join(paused, "bin", "afk.sh")}`;
  crontabHas(paused, [`# ${schedule}`]);
  writePin(paused, `AFK_SCHEDULER_KIND=cron\nAFK_SCHEDULER_CRON_MATCH=${schedule}\n`);
  const down1 = runDoctor(paused, ["check"]);
  assert.equal(down1.status, 1, down1.stderr);
  assert.match(theLine(down1, "pinned-cron-paused"), /^AFK QUEUE DOWN — pinned cron line commented out — resume: crontab -e \| last log never$/);

  const replaced = fixtureRepo({});
  schedule = `*/5 * * * * ${join(replaced, "bin", "afk.sh")}`;
  const other = `10 * * * * ${join(replaced, "bin", "afk.sh")}`;
  crontabHas(replaced, [other]);
  writePin(replaced, `AFK_SCHEDULER_KIND=cron\nAFK_SCHEDULER_CRON_MATCH=${schedule}\n`);
  const down2 = runDoctor(replaced, ["check"]);
  assert.equal(down2.status, 1, down2.stderr);
  assert.match(theLine(down2, "pinned-cron-replaced"), new RegExp(`^AFK QUEUE DOWN — pinned cron schedule not present; discovery found: ${escRe(other)} — re-run: bin/afk-doctor\\.sh wire to re-point the pin\\. \\| last log never$`));

  const gone = fixtureRepo({});
  schedule = `*/5 * * * * ${join(gone, "bin", "afk.sh")}`;
  crontabHas(gone, []);
  writePin(gone, `AFK_SCHEDULER_KIND=cron\nAFK_SCHEDULER_CRON_MATCH=${schedule}\n`);
  const down3 = runDoctor(gone, ["check"]);
  assert.equal(down3.status, 1, down3.stderr);
  assert.match(theLine(down3, "pinned-cron-gone"), /^AFK QUEUE DOWN — pinned cron schedule not present — re-run: bin\/afk-doctor\.sh wire to re-point the pin\. \| last log never$/);
  for (const d of [good, paused, replaced, gone]) rmSync(d, { recursive: true, force: true });
});

test("an unparsable pin is DOWN with the reason and the re-wire remedy — never sourced, never a crash", () => {
  const invalidPin = (content, pattern) => {
    const dir = fixtureRepo({});
    writePin(dir, content);
    const r = runDoctor(dir, ["check"]);
    assert.equal(r.status, 1, `${content}: expected exit 1, got ${r.status}: ${r.stderr}`);
    assert.match(theLine(r, "invalid-pin"), pattern);
    rmSync(dir, { recursive: true, force: true });
  };
  invalidPin("AFK_SCHEDULER_KIND=systemd\n", /invalid pin \(pin has unknown AFK_SCHEDULER_KIND 'systemd'\) — re-run: bin\/afk-doctor\.sh wire/);
  invalidPin("AFK_SCHEDULER_KIND=launchd\n", /invalid pin \(pin says launchd but has no AFK_SCHEDULER_LABEL\) — re-run: bin\/afk-doctor\.sh wire/);
  invalidPin("AFK_SCHEDULER_KIND=cron\n", /invalid pin \(pin says cron but has no AFK_SCHEDULER_CRON_MATCH\) — re-run: bin\/afk-doctor\.sh wire/);
  invalidPin("AFK_SCHEDULER_KIND=launchd\nAFK_SCHEDULER_LABEL=x\nNOT_A_KNOWN_KEY=y\n", /invalid pin \(pin file has unknown key 'NOT_A_KNOWN_KEY'\) — re-run: bin\/afk-doctor\.sh wire/);
  invalidPin("just some prose\n", /invalid pin \(pin file has a line that is not KEY=VALUE\) — re-run: bin\/afk-doctor\.sh wire/);
});

test("BLOCKED surfaces the probe's first ERROR line, collapsed and without the pre-ERROR noise", () => {
  const dir = fixtureRepo({ probe: "die" });
  presentAt(dir);
  seedCache(dir, { age: 100000 });
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 1, r.stderr);
  const line = theLine(r, "blocked-die");
  assert.equal(line, "AFK QUEUE BLOCKED — ERROR: alpha refused because X … second line ZEDMARKER … third | last log never");
  assert.ok(!existsSync(CACHE(dir)), "a BLOCKED verdict removes any OK cache");
  rmSync(dir, { recursive: true, force: true });
});

test("BLOCKED details are truncated at 200 chars with an ellipsis", () => {
  const dir = fixtureRepo({ probe: "msg" });
  presentAt(dir);
  const msg = "ERROR: " + "a".repeat(150) + "NEEDLE_IN" + "b".repeat(100) + "NEEDLE_OUT";
  const r = runDoctor(dir, ["check"], { env: { PROBE_MSG: msg } });
  assert.equal(r.status, 1, r.stderr);
  const line = theLine(r, "blocked-trunc");
  assert.ok(line.includes("NEEDLE_IN"), "the head of the ERROR line survives");
  assert.ok(!line.includes("NEEDLE_OUT"), "the tail beyond 200 chars is cut");
  assert.ok(line.includes("…"), "the truncation is marked with an ellipsis");
  assert.ok(line.length <= 260, `the whole line stays bounded, got ${line.length}`);
  rmSync(dir, { recursive: true, force: true });
});

test("the colorized launcher ERROR prefix is handled: ANSI escapes are stripped before the detail is served", () => {
  const dir = fixtureRepo({ probe: "msg" });
  presentAt(dir);
  const msg = "\u001b[31mERROR:\u001b[0m the daemon refused — repair it";
  const r = runDoctor(dir, ["check"], { env: { PROBE_MSG: msg } });
  assert.equal(r.status, 1, r.stderr);
  const line = theLine(r, "blocked-ansi");
  assert.equal(line, "AFK QUEUE BLOCKED — ERROR: the daemon refused — repair it | last log never");
  rmSync(dir, { recursive: true, force: true });
});

test("a probe that dies without an ERROR line is BLOCKED with the rc, never DOWN, never silent", () => {
  const dir = fixtureRepo({ probe: "signal" });
  presentAt(dir);
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 1, r.stderr);
  assert.match(theLine(r, "blocked-signal"), /^AFK QUEUE BLOCKED — preflight probe failed \(rc 143, no ERROR line\) \| last log never$/);
  rmSync(dir, { recursive: true, force: true });
});

test("a hanging probe is BLOCKED by the watchdog, not a pass — and the doctor still returns", () => {
  const dir = fixtureRepo({ probe: "slow" });
  presentAt(dir);
  const t0 = Date.now();
  const r = runDoctor(dir, ["check"], { env: { AFK_DOCTOR_PROBE_TIMEOUT: "1" }, timeout: 15000 });
  const took = Date.now() - t0;
  assert.equal(r.status, 1, r.stderr);
  assert.match(theLine(r, "blocked-timeout"), /^AFK QUEUE BLOCKED — preflight probe timed out \(1s — AFK_DOCTOR_PROBE_TIMEOUT\) — preflight did not return in time — re-run: bin\/afk-doctor\.sh check once the host settles\. \| last log never$/);
  assert.ok(took < 10000, `the watchdog must return the doctor promptly, took ${took}ms`);
  rmSync(dir, { recursive: true, force: true });
});

test("a missing or non-executable probe is BLOCKED with the init-repo remedy, before any state is touched", () => {
  const missing = fixtureRepo({});
  launchctlLists(missing, ["com.zeta.afk-queue"]);
  plistFor(missing, "com.zeta.afk-queue");
  rmSync(join(missing, "bin", "afk.sh"));
  const r1 = runDoctor(missing, ["check"]);
  assert.equal(r1.status, 1, r1.stderr);
  assert.match(theLine(r1, "blocked-missing"), /^AFK QUEUE BLOCKED — probe unavailable: bin\/afk\.sh missing — run bin\/init-repo\.sh to provision the launchers\. \| last log never$/);

  const inert = fixtureRepo({});
  launchctlLists(inert, ["com.zeta.afk-queue"]);
  plistFor(inert, "com.zeta.afk-queue");
  chmodSync(join(inert, "bin", "afk.sh"), 0o644);
  const r2 = runDoctor(inert, ["check"]);
  assert.equal(r2.status, 1, r2.stderr);
  assert.match(theLine(r2, "blocked-notexec"), /^AFK QUEUE BLOCKED — probe unavailable: bin\/afk\.sh is not executable — run bin\/init-repo\.sh to provision the launchers\. \| last log never$/);
  rmSync(missing, { recursive: true, force: true });
  rmSync(inert, { recursive: true, force: true });
});

test("the OK cache is served verbatim within the TTL and never re-probes; DOWN and BLOCKED are always re-evaluated", () => {
  const served = fixtureRepo({});
  seedCache(served, { line: "AFK queue OK — launchd:cached · preflight passes | last log 2m" });
  const r1 = runDoctor(served, ["check"]);
  assert.equal(r1.status, 0, r1.stderr);
  assert.equal(r1.stdout, "AFK queue OK — launchd:cached · preflight passes | last log 2m\n", "the cache is served byte-for-byte");

  const counting = fixtureRepo({});
  const plog = join(counting, "probe-count.txt");
  launchctlLists(counting, ["com.zeta.afk-queue"]);
  plistFor(counting, "com.zeta.afk-queue");
  const first = runDoctor(counting, ["check"], { env: { PROBE_LOG: plog } });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(readFileSync(plog, "utf8").split("\n").filter((l) => l === "x").length, 1);
  crontabHas(counting, []);
  rmSync(join(counting, "home", "Library", "LaunchAgents", "com.zeta.afk-queue.plist"));
  launchctlLists(counting, []);
  const second = runDoctor(counting, ["check"], { env: { PROBE_LOG: plog } });
  assert.equal(second.status, 0, "a fresh OK cache is served even though re-evaluation would find nothing");
  assert.equal(readFileSync(plog, "utf8").split("\n").filter((l) => l === "x").length, 1, "the served run never re-probes");

  const expired = fixtureRepo({});
  const plog2 = join(expired, "probe-count.txt");
  launchctlLists(expired, ["com.zeta.afk-queue"]);
  plistFor(expired, "com.zeta.afk-queue");
  seedCache(expired, { age: 100000 });
  const r3 = runDoctor(expired, ["check"], { env: { PROBE_LOG: plog2 } });
  assert.equal(r3.status, 0, r3.stderr);
  assert.match(theLine(r3, "expired"), /unpinned/);
  assert.ok(existsSync(plog2), "an expired cache re-evaluates (and re-probes)");

  const zeroTtl = fixtureRepo({});
  const plog3 = join(zeroTtl, "probe-count.txt");
  launchctlLists(zeroTtl, ["com.zeta.afk-queue"]);
  plistFor(zeroTtl, "com.zeta.afk-queue");
  seedCache(zeroTtl, { age: 0 });
  const r4 = runDoctor(zeroTtl, ["check"], { env: { PROBE_LOG: plog3, AFK_DOCTOR_TTL_SECONDS: "0" } });
  assert.equal(r4.status, 0, r4.stderr);
  assert.ok(existsSync(plog3), "TTL 0 forces re-evaluation every run");

  const malformed = fixtureRepo({});
  launchctlLists(malformed, ["com.zeta.afk-queue"]);
  plistFor(malformed, "com.zeta.afk-queue");
  seedCache(malformed, { line: "" });
  writeFileSync(CACHE(malformed), "state=DOWN\nts=999\nline=\n");
  const plog4 = join(malformed, "probe-count.txt");
  const r5 = runDoctor(malformed, ["check"], { env: { PROBE_LOG: plog4 } });
  assert.equal(r5.status, 0, r5.stderr);
  assert.ok(existsSync(plog4), "a malformed cache line is re-evaluated, never served");

  for (const d of [served, counting, expired, zeroTtl, malformed]) rmSync(d, { recursive: true, force: true });
});

test("last log is the newest afk*.log mtime, humanized (<1m, m, h, d), and never when there are no logs", () => {
  const lastLogAge = (age, want) => {
    const dir = fixtureRepo({});
    launchctlLists(dir, ["com.zeta.afk-queue"]);
    plistFor(dir, "com.zeta.afk-queue");
    touchLog(dir, "afk.log", age);
    const r = runDoctor(dir, ["check"]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(theLine(r, `age-${want}`).endsWith(` | last log ${want}`), `expected last log ${want}, got: ${r.stdout}`);
    rmSync(dir, { recursive: true, force: true });
  };
  lastLogAge(45, "<1m");
  lastLogAge(300, "5m");
  lastLogAge(10830, "3h");
  lastLogAge(26 * 86400, "26d");
  const newestWins = fixtureRepo({});
  launchctlLists(newestWins, ["com.zeta.afk-queue"]);
  plistFor(newestWins, "com.zeta.afk-queue");
  touchLog(newestWins, "afk.log", 26 * 86400);
  touchLog(newestWins, "afk-20260101T000000Z.log", 300);
  const r = runDoctor(newestWins, ["check"]);
  assert.ok(theLine(r, "newest").endsWith(" | last log 5m"), "the newest mtime wins regardless of filename");
  rmSync(newestWins, { recursive: true, force: true });
});

test("wire pins the single discovered scheduler (0600), offers the hook, and prints the runbook", () => {
  const dir = fixtureRepo({});
  const plistPath = plistFor(dir, "com.zeta.afk-queue");
  launchctlLists(dir, ["com.zeta.afk-queue"]);
  const r = runDoctor(dir, ["wire"], { input: "y\ny\n" });
  assert.equal(r.status, 0, r.stderr);
  const pin = readFileSync(PIN(dir), "utf8");
  assert.match(pin, /^AFK_SCHEDULER_KIND=launchd\n/);
  assert.match(pin, /^AFK_SCHEDULER_LABEL=com\.zeta\.afk-queue$/m);
  assert.match(pin, new RegExp(`^AFK_SCHEDULER_PLIST=${escRe(plistPath)}\n`, "m"));
  assert.equal(statSync(PIN(dir)).mode & 0o777, 0o600, "the pin is owner-only");
  const zshrc = readFileSync(ZSHRC(dir), "utf8");
  assert.match(zshrc, /^# afk-doctor #355 — BEGIN \(managed by bin\/afk-doctor\.sh wire; wire --unwire removes this block\)$/m);
  assert.match(zshrc, /^afk_doctor_prompt\(\) \{ .*\/bin\/afk-doctor\.sh check \}$/m);
  assert.match(zshrc, /^precmd_functions\+=\(afk_doctor_prompt\)$/m);
  assert.match(zshrc, /^# afk-doctor #355 — END$/m);
  assert.match(r.stdout, /evidence runbook — paste one comment per step on ticket #355:/);
  assert.match(r.stdout, /ZZPROBE_CANARY/);
  rmSync(dir, { recursive: true, force: true });
});

test("wire is idempotent: a current pin short-circuits and the hook block never duplicates", () => {
  const dir = fixtureRepo({});
  plistFor(dir, "com.zeta.afk-queue");
  launchctlLists(dir, ["com.zeta.afk-queue"]);
  const r1 = runDoctor(dir, ["wire"], { input: "y\ny\n" });
  assert.equal(r1.status, 0, r1.stderr);
  const r2 = runDoctor(dir, ["wire"], { input: "y\n" });
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(r2.stdout, /pin already current \(launchd\) — nothing to wire — re-run bin\/afk-doctor\.sh check to print the line\./);
  const zshrc = readFileSync(ZSHRC(dir), "utf8");
  assert.equal((zshrc.match(/# afk-doctor #355 — BEGIN/g) ?? []).length, 1, "no duplicate hook block");
  rmSync(dir, { recursive: true, force: true });
});

test("wire backs up an existing zshrc before appending and --unwire restores it", () => {
  const dir = fixtureRepo({});
  plistFor(dir, "com.zeta.afk-queue");
  launchctlLists(dir, ["com.zeta.afk-queue"]);
  writeFileSync(ZSHRC(dir), "export FOO=1\n");
  const r = runDoctor(dir, ["wire"], { input: "y\ny\n" });
  assert.equal(r.status, 0, r.stderr);
  const bak = join(dir, "home", ".zshrc.afk-doctor.bak");
  assert.ok(existsSync(bak), "the backup exists");
  assert.equal(readFileSync(bak, "utf8"), "export FOO=1\n", "the backup is the pre-wire content");
  const u = runDoctor(dir, ["wire", "--unwire"]);
  assert.equal(u.status, 0, u.stderr);
  const zshrc = readFileSync(ZSHRC(dir), "utf8");
  assert.equal(zshrc, "export FOO=1\n", "unwire removes exactly the block");
  assert.ok(!zshrc.includes("afk-doctor #355"));
  assert.ok(existsSync(bak), "the backup is kept after unwire");
  assert.match(u.stdout, /prompt hook removed — the zshrc is back to its pre-wire content \(backup kept\) — open a fresh terminal for it to take effect\./);
  rmSync(dir, { recursive: true, force: true });
});

test("wire refuses nothing-to-wire, declines cleanly, survives EOF without hanging, and supports multi-candidate choice", () => {
  const none = fixtureRepo({});
  const r0 = runDoctor(none, ["wire"], { input: "" });
  assert.equal(r0.status, 2, r0.stderr);
  assert.match(r0.stderr, /ERROR: nothing to wire — no launchd plist or crontab line names bin\/afk\.sh — enable the scheduler first \(README AFK mode\), then re-run: bin\/afk-doctor\.sh wire\./);
  rmSync(none, { recursive: true, force: true });

  const decline = fixtureRepo({});
  plistFor(decline, "com.zeta.afk-queue");
  launchctlLists(decline, ["com.zeta.afk-queue"]);
  const r1 = runDoctor(decline, ["wire"], { input: "n\n" });
  assert.equal(r1.status, 0, r1.stderr);
  assert.ok(!existsSync(PIN(decline)), "a declined wire writes nothing");
  assert.match(r1.stdout, /aborted — nothing was written — re-run: bin\/afk-doctor\.sh wire when ready\./);
  rmSync(decline, { recursive: true, force: true });

  const eof = fixtureRepo({});
  plistFor(eof, "com.zeta.afk-queue");
  const r2 = runDoctor(eof, ["wire"], { input: "" });
  assert.equal(r2.status, 2, r2.stderr);
  assert.match(r2.stderr, /ERROR: wire is interactive — run it in a terminal: bin\/afk-doctor\.sh wire\./);
  rmSync(eof, { recursive: true, force: true });

  const skipHook = fixtureRepo({});
  plistFor(skipHook, "com.zeta.afk-queue");
  launchctlLists(skipHook, ["com.zeta.afk-queue"]);
  const r3 = runDoctor(skipHook, ["wire"], { input: "y\nn\n" });
  assert.equal(r3.status, 0, r3.stderr);
  assert.ok(existsSync(PIN(skipHook)), "the pin is written even when the hook is declined");
  assert.ok(!existsSync(ZSHRC(skipHook)), "a declined hook leaves no zshrc behind");
  assert.match(r3.stdout, /prompt hook skipped — re-run: bin\/afk-doctor\.sh wire to add it later\./);
  rmSync(skipHook, { recursive: true, force: true });

  const two = fixtureRepo({});
  plistFor(two, "com.alpha.afk");
  plistFor(two, "com.beta.afk");
  launchctlLists(two, ["com.alpha.afk", "com.beta.afk"]);
  const r4 = runDoctor(two, ["wire"], { input: "2\ny\ny\n" });
  assert.equal(r4.status, 0, r4.stderr);
  assert.match(readFileSync(PIN(two), "utf8"), /^AFK_SCHEDULER_LABEL=com\.beta\.afk$/m);
  const r5 = runDoctor(two, ["wire", "--unwire"]);
  assert.equal(r5.status, 0, r5.stderr);
  writePin(two, "AFK_SCHEDULER_KIND=launchd\nAFK_SCHEDULER_LABEL=com.old.afk\n");
  const r6 = runDoctor(two, ["wire"], { input: "9\n" });
  assert.equal(r6.status, 2, r6.stderr);
  assert.match(r6.stderr, /ERROR: pick 1-2 — re-run: bin\/afk-doctor\.sh wire\./);
  rmSync(two, { recursive: true, force: true });
});

test("wire lists every candidate with its state and writes the right kind for each valid pick 1..n", () => {
  const dir = fixtureRepo({});
  const alphaPlist = plistFor(dir, "com.alpha.afk");
  plistFor(dir, "com.beta.afk");
  launchctlLists(dir, ["com.alpha.afk", "com.beta.afk"]);
  const schedule = `*/9 4 * * * ${join(dir, "bin", "afk.sh")} >> /dev/null 2>&1`;
  crontabHas(dir, [schedule]);
  const r1 = runDoctor(dir, ["wire"], { input: "1\ny\ny\n" });
  assert.equal(r1.status, 0, r1.stderr);
  assert.match(r1.stdout, /^1\) launchd com\.alpha\.afk \(loaded\)$/m);
  assert.match(r1.stdout, /^2\) launchd com\.beta\.afk \(loaded\)$/m);
  assert.match(r1.stdout, new RegExp(`^3\\) cron ${escRe(schedule)} \\(loaded\\)$`, "m"));
  assert.match(r1.stdout, /^wire which one\? \[1-3\]$/m);
  let pin = readFileSync(PIN(dir), "utf8");
  assert.match(pin, /^AFK_SCHEDULER_KIND=launchd$/m);
  assert.match(pin, /^AFK_SCHEDULER_LABEL=com\.alpha\.afk$/m);
  assert.match(pin, new RegExp(`^AFK_SCHEDULER_PLIST=${escRe(alphaPlist)}$`, "m"));
  rmSync(PIN(dir));
  const r2 = runDoctor(dir, ["wire"], { input: "2\ny\n" });
  assert.equal(r2.status, 0, r2.stderr);
  pin = readFileSync(PIN(dir), "utf8");
  assert.match(pin, /^AFK_SCHEDULER_LABEL=com\.beta\.afk$/m);
  rmSync(PIN(dir));
  const r3 = runDoctor(dir, ["wire"], { input: "3\ny\n" });
  assert.equal(r3.status, 0, r3.stderr);
  pin = readFileSync(PIN(dir), "utf8");
  assert.match(pin, /^AFK_SCHEDULER_KIND=cron$/m);
  assert.match(pin, new RegExp(`^AFK_SCHEDULER_CRON_MATCH=${escRe(schedule)}$`, "m"));
  assert.ok(!pin.includes("AFK_SCHEDULER_LABEL"), "a cron pin carries no label");
  assert.ok(!pin.includes("AFK_SCHEDULER_PLIST"), "a cron pin carries no plist");
  rmSync(PIN(dir));
  const bad = runDoctor(dir, ["wire"], { input: "abc\ny\n" });
  assert.equal(bad.status, 2, bad.stderr);
  assert.match(bad.stderr, /ERROR: pick 1-3 — re-run: bin\/afk-doctor\.sh wire\./);
  assert.ok(!existsSync(PIN(dir)), "a refused pick writes nothing");
  const oob = runDoctor(dir, ["wire"], { input: "9\n" });
  assert.equal(oob.status, 2, oob.stderr);
  assert.match(oob.stderr, /ERROR: pick 1-3 — re-run: bin\/afk-doctor\.sh wire\./);
  assert.ok(!existsSync(PIN(dir)), "an out-of-range pick writes nothing");
  const gone = runDoctor(dir, ["wire"], { input: "" });
  assert.equal(gone.status, 2, gone.stderr);
  assert.match(gone.stderr, /ERROR: wire is interactive — run it in a terminal: bin\/afk-doctor\.sh wire\./);
  assert.ok(!existsSync(PIN(dir)), "an EOF pick writes nothing");
  rmSync(dir, { recursive: true, force: true });
});

test("the confirm prompt accepts Y, yes and YES like y; n aborts without writing", () => {
  const accepts = (answer) => {
    const dir = fixtureRepo({});
    plistFor(dir, "com.zeta.afk-queue");
    launchctlLists(dir, ["com.zeta.afk-queue"]);
    const r = runDoctor(dir, ["wire"], { input: `${answer}\nn\n` });
    assert.equal(r.status, 0, `${answer}: ${r.stderr}`);
    assert.match(readFileSync(PIN(dir), "utf8"), /^AFK_SCHEDULER_KIND=launchd$/m);
    assert.ok(!existsSync(ZSHRC(dir)), `${answer}: the hook was declined`);
    rmSync(dir, { recursive: true, force: true });
  };
  accepts("Y");
  accepts("yes");
  accepts("YES");
  const decline = fixtureRepo({});
  plistFor(decline, "com.zeta.afk-queue");
  launchctlLists(decline, ["com.zeta.afk-queue"]);
  const r = runDoctor(decline, ["wire"], { input: "n\n" });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!existsSync(PIN(decline)), "n writes nothing");
  assert.match(r.stdout, /aborted — nothing was written — re-run: bin\/afk-doctor\.sh wire when ready\./);
  rmSync(decline, { recursive: true, force: true });
});

test("exactly one candidate is auto-selected without a selection prompt; a promptless re-run says pin already current", () => {
  const dir = fixtureRepo({});
  plistFor(dir, "com.zeta.afk-queue");
  launchctlLists(dir, ["com.zeta.afk-queue"]);
  const r1 = runDoctor(dir, ["wire"], { input: "y\n" });
  assert.equal(r1.status, 0, r1.stderr);
  assert.match(r1.stdout, /discovered exactly one AFK scheduler:/);
  assert.match(readFileSync(PIN(dir), "utf8"), /^AFK_SCHEDULER_LABEL=com\.zeta\.afk-queue$/m);
  assert.match(r1.stdout, /prompt hook skipped — re-run: bin\/afk-doctor\.sh wire to add it later\./);
  const r2 = runDoctor(dir, ["wire"], { input: "" });
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(r2.stdout, /pin already current \(launchd\) — nothing to wire — re-run bin\/afk-doctor\.sh check to print the line\./);
  rmSync(dir, { recursive: true, force: true });
});

test("the hook prompt with the marker already present leaves it as is, without prompting, and never duplicates", () => {
  const dir = fixtureRepo({});
  plistFor(dir, "com.zeta.afk-queue");
  launchctlLists(dir, ["com.zeta.afk-queue"]);
  const r1 = runDoctor(dir, ["wire"], { input: "y\ny\n" });
  assert.equal(r1.status, 0, r1.stderr);
  rmSync(PIN(dir));
  const r2 = runDoctor(dir, ["wire"], { input: "y\n" });
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(r2.stdout, /prompt hook already present — leaving it as is\./);
  assert.ok(!r2.stdout.includes("Add the zsh prompt hook now?"), "no hook prompt is asked when the marker is present");
  const zshrc = readFileSync(ZSHRC(dir), "utf8");
  assert.equal((zshrc.match(/# afk-doctor #355 — BEGIN/g) ?? []).length, 1, "the block is never duplicated");
  assert.ok(existsSync(PIN(dir)), "the re-wire still writes the pin");
  rmSync(dir, { recursive: true, force: true });
});

test("wire pins a cron line verbatim as the match fragment", () => {
  const dir = fixtureRepo({});
  const schedule = `*/7 3-5 * * * ${join(dir, "bin", "afk.sh")}`;
  crontabHas(dir, [schedule]);
  const r = runDoctor(dir, ["wire"], { input: "y\ny\n" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(PIN(dir), "utf8"), new RegExp(`^AFK_SCHEDULER_CRON_MATCH=${escRe(schedule)}$`, "m"));
  rmSync(dir, { recursive: true, force: true });
});

test("wire --unwire with nothing wired is a calm no-op; wire rejects unknown arguments", () => {
  const dir = fixtureRepo({});
  const r = runDoctor(dir, ["wire", "--unwire"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /no afk-doctor hook block in the zshrc — nothing to remove — re-run: bin\/afk-doctor\.sh wire to add one\./);
  const r2 = runDoctor(dir, ["wire", "bogus"]);
  assert.equal(r2.status, 2, r2.stderr);
  assert.match(r2.stderr, /ERROR: wire takes no argument other than --unwire — re-run bin\/afk-doctor\.sh wire\./);
  rmSync(dir, { recursive: true, force: true });
});

function runLauncher(dir, launcher, args, extra = {}) {
  return spawnSync("bash", [join(dir, "bin", launcher), ...args], {
    encoding: "utf8",
    cwd: dir,
    timeout: extra.timeout ?? 30000,
    env: {
      HOME: join(dir, "home"),
      PATH: `${join(dir, "stub")}:${join(dir, "fbin")}`,
      DOCKER_LOG: join(dir, "docker-log.txt"),
      RPI_PROXY_STORE_DIR: join(dir, "home", ".sandcastle-secrets"),
      ...extra.env,
    },
  });
}

function firstError(r) {
  return r.stderr.split("\n").find((l) => l.includes("ERROR:")) ?? "";
}

test("the real AFK launcher's --preflight runs its own preflight, prints the OK line, and exits 0 before any side effect", () => {
  const dir = fixtureRepo({ real: true });
  const hashFile = join(dir, ".sandcastle", ".image-build-hash-afk");
  const hashBefore = existsSync(hashFile) ? readFileSync(hashFile, "utf8") : null;
  const r = runLauncher(dir, "afk.sh", ["--preflight"]);
  assert.equal(r.status, 0, `expected exit 0, got ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  assert.equal(r.stdout.trimEnd().split("\n").pop(), "AFK preflight: OK", "the last stdout line is the probe's OK line");
  const dockerCalls = readFileSync(join(dir, "docker-log.txt"), "utf8").trim().split("\n");
  for (const call of dockerCalls) {
    assert.equal(call, "info", `the probe touches docker only for info, got: ${call}`);
  }
  if (hashBefore === null) {
    assert.ok(!existsSync(hashFile), "no image hash file was created");
  } else {
    assert.equal(readFileSync(hashFile, "utf8"), hashBefore, "no image hash was touched");
  }
  assert.ok(!existsSync(join(dir, ".sandcastle", "afk.lock")), "no afklock was taken");
  assert.ok(!existsSync(join(dir, ".sandcastle", "logs")), "no run log was opened");
  assert.ok(!existsSync(join(dir, ".sandcastle", ".pi-state-afk")), "no pi-state was written");
  rmSync(dir, { recursive: true, force: true });
});

test("the real TUI launcher's --preflight adds the tailscale credential gate and prints its own OK line", () => {
  const dir = fixtureRepo({ real: true });
  const r = runLauncher(dir, "tui.sh", ["--preflight"]);
  assert.equal(r.status, 0, `expected exit 0, got ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  assert.equal(r.stdout.trimEnd().split("\n").pop(), "TUI preflight: OK", "the last stdout line is the probe's OK line");
  rmSync(dir, { recursive: true, force: true });
});

test("the TUI probe refuses when the tailscale credential is missing from the store forwards", () => {
  const dir = fixtureRepo({ real: true });
  writeFileSync(join(dir, "home", ".sandcastle-secrets", "forwards.env"), "GH_TOKEN=github_pat_fixture\n");
  chmodSync(join(dir, "home", ".sandcastle-secrets", "forwards.env"), 0o600);
  const r = runLauncher(dir, "tui.sh", ["--preflight"]);
  assert.notEqual(r.status, 0, "the TUI probe must fail without TAILSCALE_AUTHKEY");
  assert.match(firstError(r), /TAILSCALE_AUTHKEY/);
  assert.ok(!r.stdout.includes("TUI preflight: OK"), "no OK line is printed on refusal");
  rmSync(dir, { recursive: true, force: true });
});

test("the AFK probe's refusal is byte-identical to a direct launcher_preflight in the same fixture", () => {
  const dir = fixtureRepo({ real: true });
  const drifted = join(dir, ".sandcastle", ".env");
  writeFileSync(drifted, "GH_TOKEN=\nZZPROBE_CANARY=dummy\n");
  chmodSync(drifted, 0o600);
  const viaLauncher = runLauncher(dir, "afk.sh", ["--preflight"]);
  const direct = spawnSync(
    "bash",
    ["-c", 'source bin/lib/launcherlib.sh && FORWARD_EXCLUDE="TAILSCALE_AUTHKEY" && launcher_preflight GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY'],
    {
      encoding: "utf8",
      cwd: dir,
      env: {
        HOME: join(dir, "home"),
        PATH: `${join(dir, "stub")}:${join(dir, "fbin")}`,
        RPI_PROXY_STORE_DIR: join(dir, "home", ".sandcastle-secrets"),
      },
    },
  );
  assert.notEqual(viaLauncher.status, 0, "the drifted fixture must refuse");
  assert.notEqual(direct.status, 0, "the direct preflight must refuse too");
  assert.match(firstError(viaLauncher), /ZZPROBE_CANARY/);
  assert.equal(
    firstError(viaLauncher).replace(/\u001b\[[0-9;]*m/g, ""),
    firstError(direct).replace(/\u001b\[[0-9;]*m/g, ""),
    "the probe dies through the launcher's own preflight — same first ERROR line",
  );
  rmSync(dir, { recursive: true, force: true });
});

test("--preflight combines with nothing: --rebuild, --name, positionals, and --attach each refuse with the contract line", () => {
  const refusesCombo = (launcher, args) => {
    const dir = fixtureRepo({ real: true });
    const r = runLauncher(dir, launcher, args);
    const label = `${launcher} ${args.join(" ")}`;
    assert.notEqual(r.status, 0, `${label} must refuse`);
    assert.ok(!r.stdout.includes("preflight: OK"), `${label} must not print the OK line`);
    assert.match(
      r.stderr,
      /combines with nothing — re-run \.\/bin\/(afk|tui)\.sh --preflight alone; --(name|attach) and --(rebuild|attach) belong to a real launch\./,
      `${label} names the probe's contract`,
    );
    rmSync(dir, { recursive: true, force: true });
  };
  refusesCombo("afk.sh", ["--preflight", "--rebuild"]);
  refusesCombo("afk.sh", ["--preflight", "--name", "w"]);
  refusesCombo("afk.sh", ["--preflight", "extra"]);
  refusesCombo("afk.sh", ["--rebuild", "--preflight"]);
  refusesCombo("afk.sh", ["--preflight", "--name=w"]);
  refusesCombo("tui.sh", ["--preflight", "--attach"]);
  refusesCombo("tui.sh", ["--preflight", "extra"]);
});

test("help stays help: --preflight --help and -h render the usage header, never the probe; tui --preflight --help refuses", () => {
  const dir = fixtureRepo({ real: true });
  const r1 = runLauncher(dir, "afk.sh", ["--preflight", "--help"]);
  assert.equal(r1.status, 0, r1.stderr);
  assert.match(r1.stdout, /afk\.sh — one command to kick off an AFK \(headless\) sandcastle run\./);
  assert.ok(!r1.stdout.includes("preflight: OK"));
  const r2 = runLauncher(dir, "afk.sh", ["-h"]);
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(r2.stdout, /--rebuild/);
  const r3 = runLauncher(dir, "tui.sh", ["--preflight", "--help"]);
  assert.notEqual(r3.status, 0, "the TUI launcher has no help arm — --help rides as a positional and the probe refuses");
  assert.match(r3.stderr, /combines with nothing/);
  assert.ok(!r3.stdout.includes("TUI preflight: OK"));
  rmSync(dir, { recursive: true, force: true });
});

test("the doctor wraps the real launchers: an OK probe fixture goes all the way to the OK line through check", () => {
  const dir = fixtureRepo({ real: true });
  launchctlLists(dir, ["com.zeta.afk-queue"]);
  plistFor(dir, "com.zeta.afk-queue");
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 0, `the doctor over the real launcher stack: ${r.stderr}`);
  assert.match(theLine(r, "doctor-real"), /^AFK queue OK — launchd:com\.zeta\.afk-queue · unpinned — run: bin\/afk-doctor\.sh wire · preflight passes \| last log never$/);
  rmSync(dir, { recursive: true, force: true });
});

const E2E_SKIP = (() => {
  if (process.env.AFK_DOCTOR_E2E !== "1") {
    return "skip: opt-in only — set AFK_DOCTOR_E2E=1 on a scheduler host (the offline suites above cover the state machine; see test/e2e/host-wizard.sh for the manual pattern)";
  }
  const missing = [];
  try {
    execSync("command -v launchctl", { stdio: "ignore" });
  } catch {
    missing.push("launchctl");
  }
  try {
    execSync("command -v docker", { stdio: "ignore" });
  } catch {
    missing.push("docker");
  }
  if (missing.length) {
    return `skip: ${missing.join(" and ")} unavailable — the E2E stanza needs a real scheduler host with a running docker (colima)`;
  }
  return "";
})();

(E2E_SKIP ? test("the opt-in E2E stanza skips with a named reason and exit 0", { skip: E2E_SKIP }, () => {}) : test("the opt-in E2E stanza runs the real doctor against the real repo and honors the one-line contract", () => {
  const r = spawnSync("bash", [DOCTOR_SRC, "check"], {
    encoding: "utf8",
    cwd: ROOT,
    timeout: 60000,
    env: { ...process.env, AFK_DOCTOR_E2E: undefined },
  });
  const lines = r.stdout.split("\n").filter((l) => l.trim() !== "");
  assert.equal(lines.length, 1, `the live doctor prints exactly one line, got: ${JSON.stringify(r.stdout)}`);
  assert.ok([0, 1].includes(r.status), `live check exits 0 or 1 (2 would mean this is not a scheduler host), got ${r.status}: ${lines[0]}`);
  assert.match(lines[0], /^(AFK queue OK|AFK QUEUE (DOWN|BLOCKED)) — /);
}));
