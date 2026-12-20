import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ROOT, launchScript, makeLauncherSandbox, npxLog, rmFixtureSync } from "./launcherfixture.mjs";

const TUI_SH = resolve(ROOT, "bin", "tui.sh");
const AFK_SH = resolve(ROOT, "bin", "afk.sh");
const sandbox = () => makeLauncherSandbox({ prefix: "launcherexit", dockerRunFails: true });
const stripComments = (src) => src.replace(/^[ \t]*#.*$/gm, "");

test("#597 tui: the launcher promotes an advisor pick before the runner starts — host config written, staged, pick consumed", () => {
  const dir = sandbox();
  try {
    const pickBody = `${JSON.stringify(
      {
        advisor: "tensorx/moonshotai/kimi-k3.1-pro",
        advisorEffort: "high",
        executor: "greenpt/deepseek-v4.1-flash-1017",
        executorEffort: "medium",
        advisorFallbackModel: "greenpt/glm-5.3",
      },
      null,
      2,
    )}\n`;
    writeFileSync(join(dir, ".sandcastle", "advisor.pick.json"), pickBody);
    const r = launchScript(dir, "tui.sh", { NPX_EXIT: "7" });
    assert.equal(r.status, 7, `the promotion must not disturb the runner passthrough: ${r.stderr}`);
    assert.equal(readFileSync(join(dir, "home", ".pi", "agent", "advisor.json"), "utf8"), pickBody, "the pick replaces the host config");
    assert.equal(readFileSync(join(dir, ".sandcastle", "advisor.json"), "utf8"), pickBody, "the staged copy is what this launch's container mounts");
    assert.ok(!existsSync(join(dir, ".sandcastle", "advisor.pick.json")), "the promoted pick is consumed");
    assert.deepEqual(npxLog(dir), ["--yes tsx .sandcastle/tui.mts"], "the promotion precedes the runner, and the runner still runs once");
  } finally {
    rmFixtureSync(dir);
  }
});

test("#597 tui: a secret-shaped advisor pick is refused — warning, pick removed, host config and staged file stay known-good", () => {
  const dir = sandbox();
  try {
    const hostPath = join(dir, "home", ".pi", "agent", "advisor.json");
    const before = `${JSON.stringify({ advisor: "greenpt/kimi-k3" }, null, 2)}\n`;
    writeFileSync(hostPath, before);
    writeFileSync(join(dir, ".sandcastle", "advisor.pick.json"), `${JSON.stringify({ advisor: "greenpt/kimi-k3", apiKey: "sk-0123456789abcdef" }, null, 2)}\n`);
    const r = launchScript(dir, "tui.sh", { NPX_EXIT: "7" });
    assert.equal(r.status, 7, `a refused pick warns and launches, it does not abort: ${r.stderr}`);
    assert.match(r.stderr, /advisor\.pick\.json looks like it contains a secret/);
    assert.ok(!existsSync(join(dir, ".sandcastle", "advisor.pick.json")), "the refused pick is removed");
    assert.equal(readFileSync(hostPath, "utf8"), before, "the host config must be untouched by a refused pick");
    assert.equal(readFileSync(join(dir, ".sandcastle", "advisor.json"), "utf8"), before, "the staged file falls back to the known-good host config");
  } finally {
    rmFixtureSync(dir);
  }
});

test("#597 tui: a promotion that cannot write the host config warns, keeps the pick, and still reaches the runner", () => {
  const dir = sandbox();
  const agentDir = join(dir, "home", ".pi", "agent");
  try {
    const pickBody = `${JSON.stringify({ advisor: "greenpt/kimi-k3", executor: "greenpt/deepseek-v4.1-flash-1017" }, null, 2)}\n`;
    writeFileSync(join(dir, ".sandcastle", "advisor.pick.json"), pickBody);
    chmodSync(agentDir, 0o555);
    const r = launchScript(dir, "tui.sh", { NPX_EXIT: "7" });
    assert.equal(r.status, 7, `a failed promotion must warn and launch, never abort: ${r.stderr}`);
    assert.match(r.stderr, /advisor config promotion failed/);
    assert.ok(!existsSync(join(agentDir, "advisor.json")), "the unwritable host config is not silently claimed as written");
    assert.equal(readFileSync(join(dir, ".sandcastle", "advisor.pick.json"), "utf8"), pickBody, "an unpromoted pick survives for the next launch");
    assert.deepEqual(npxLog(dir), ["--yes tsx .sandcastle/tui.mts"], "the runner still runs once");
  } finally {
    chmodSync(agentDir, 0o755);
    rmFixtureSync(dir);
  }
});

test("#597 both launcher surfaces promote the pick after the preflight and before the runner builds its mounts", () => {
  const tpl = readFileSync(resolve(ROOT, "bin", "lib", "slice", "tpl", "tui.sh.tpl"), "utf8");
  const live = readFileSync(TUI_SH, "utf8");
  const prelude = readFileSync(resolve(ROOT, "bin", "lib", "launcherprelude.sh"), "utf8");
  for (const [name, src] of [["tui.sh.tpl", tpl], ["bin/tui.sh", live]]) {
    const clean = stripComments(src);
    const notices = clean.indexOf("launcher_notices");
    assert.ok(notices > 0, `${name} must run the launch notices on the launch path (#597 — the promotion rides the prelude)`);
    assert.ok(clean.indexOf("launcher_preflight") < notices, `${name}: the notices run after the preflight`);
    assert.ok(notices < clean.indexOf("npx --yes tsx .sandcastle/tui.mts"), `${name}: the notices run before the runner builds its mounts`);
    assert.ok(clean.includes("source bin/lib/launcherprelude.sh"), `${name} must source the shipped prelude module, not the installer-only phase module`);
    assert.ok(clean.indexOf("if [[ $PROBE -eq 1 ]]") < notices, `${name}: --preflight writes nothing`);
  }
  assert.ok(prelude.includes("advisorstage_promote"), "the prelude must promote the advisor pick");
  assert.ok(prelude.includes("source bin/lib/advisorstage.sh"), "the prelude must source the shipped advisor-stage module, not the installer-only phase module");
});

test("#617 tui: a stale staged copy loses to the pending pick — the launch stages newest-of(host, pick) (AC 1)", () => {
  const dir = sandbox();
  try {
    const stale = `${JSON.stringify({ advisor: "greenpt/kimi-k3", executor: "greenpt/glm-5.3-flash" }, null, 2)}\n`;
    writeFileSync(join(dir, "home", ".pi", "agent", "advisor.json"), stale);
    writeFileSync(join(dir, ".sandcastle", "advisor.json"), stale);
    const pickBody = `${JSON.stringify({ advisor: "tensorx/moonshotai/kimi-k3.1-pro", executor: "greenpt/deepseek-v4.1-flash-1017" }, null, 2)}\n`;
    writeFileSync(join(dir, ".sandcastle", "advisor.pick.json"), pickBody);
    const r = launchScript(dir, "tui.sh", { NPX_EXIT: "7" });
    assert.equal(r.status, 7, `the launch must proceed past the promotion: ${r.stderr}`);
    assert.equal(readFileSync(join(dir, ".sandcastle", "advisor.json"), "utf8"), pickBody, "the staged copy carries the pick's generation, not the stale one the host had");
    assert.equal(readFileSync(join(dir, "home", ".pi", "agent", "advisor.json"), "utf8"), pickBody, "the host config is brought up to the pick too");
    assert.ok(!existsSync(join(dir, ".sandcastle", "advisor.pick.json")), "the consumed pick is gone — staged is now the newest generation");
    assert.deepEqual(npxLog(dir), ["--yes tsx .sandcastle/tui.mts"], "the promotion precedes the runner, and the runner still runs once");
  } finally {
    rmFixtureSync(dir);
  }
});

test("#617 afk: the AFK launch promotes the pending pick before the runner starts — the stale staged copy loses (AC 1)", () => {
  const dir = sandbox();
  try {
    const stale = `${JSON.stringify({ advisor: "greenpt/kimi-k3", executor: "greenpt/glm-5.3-flash" }, null, 2)}\n`;
    writeFileSync(join(dir, "home", ".pi", "agent", "advisor.json"), stale);
    writeFileSync(join(dir, ".sandcastle", "advisor.json"), stale);
    const pickBody = `${JSON.stringify({ advisor: "tensorx/moonshotai/kimi-k3.1-pro", executor: "greenpt/deepseek-v4.1-flash-1017" }, null, 2)}\n`;
    writeFileSync(join(dir, ".sandcastle", "advisor.pick.json"), pickBody);
    const r = launchScript(dir, "afk.sh", { NPX_EXIT: "7" });
    assert.equal(r.status, 7, `the launch must proceed past the promotion: ${r.stderr}`);
    assert.equal(readFileSync(join(dir, ".sandcastle", "advisor.json"), "utf8"), pickBody, "the AFK launch stages the pick — the file main.mts mounts is the newest generation");
    assert.equal(readFileSync(join(dir, "home", ".pi", "agent", "advisor.json"), "utf8"), pickBody, "the host config is brought up to the pick too");
    assert.ok(!existsSync(join(dir, ".sandcastle", "advisor.pick.json")), "the pick is consumed — no pending generation is left behind");
    assert.deepEqual(npxLog(dir), ["--offline --no tsx .sandcastle/main.mts"], "the promotion precedes the AFK runner, and the runner still runs once");
  } finally {
    rmFixtureSync(dir);
  }
});

test("#617 the promotion consumes the pick only after the staged copy lands — a staging failure keeps it, the next call catches up", () => {
  const dir = mkdtempSync(join(tmpdir(), "advisorstage-"));
  const lib = resolve(ROOT, "bin", "lib");
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  for (const m of ["advisorstage.sh", "seamcontract.sh", "secretgate.sh"]) {
    copyFileSync(join(lib, m), join(dir, "bin", "lib", m));
  }
  execSync("git init -q -b main", { cwd: dir, stdio: "ignore" });
  try {
    const pickBody = `${JSON.stringify({ advisor: "tensorx/moonshotai/kimi-k3.1-pro", executor: "greenpt/deepseek-v4.1-flash-1017" }, null, 2)}\n`;
    const stale = `${JSON.stringify({ advisor: "greenpt/kimi-k3" }, null, 2)}\n`;
    const home = join(dir, "home");
    mkdirSync(join(home, ".pi", "agent"), { recursive: true });
    mkdirSync(join(dir, ".sandcastle"), { recursive: true });
    writeFileSync(join(home, ".pi", "agent", "advisor.json"), pickBody);
    writeFileSync(join(dir, ".sandcastle", "advisor.pick.json"), pickBody);
    writeFileSync(join(dir, ".sandcastle", "advisor.json"), stale);
    chmodSync(join(dir, ".sandcastle", "advisor.json"), 0o444);
    chmodSync(join(dir, ".sandcastle"), 0o555);
    const failed = spawnSync("bash", ["-c", [
      'cd "$REPO"',
      'info() { :; }',
      'warn() { printf "%s\\n" "WARNING: $*" >&2; }',
      'source "$LIB/advisorstage.sh"',
      'advisorstage_promote',
      'echo "rc=$?"',
    ].join("\n")], { encoding: "utf8", cwd: dir, env: { ...process.env, REPO: dir, LIB: join(dir, "bin", "lib"), HOME: home } });
    assert.equal(failed.status, 0, `the harness itself must not fail: ${failed.stderr}`);
    assert.match(failed.stdout, /rc=1/, "a staging write that cannot land must return non-zero");
    assert.equal(readFileSync(join(dir, ".sandcastle", "advisor.pick.json"), "utf8"), pickBody, "the pick survives — the staged copy never caught up, so consuming it would orphan the generation");
    assert.equal(readFileSync(join(dir, ".sandcastle", "advisor.json"), "utf8"), stale, "the staged copy is untouched by the failed staging leg");
    chmodSync(join(dir, ".sandcastle"), 0o755);
    const healed = spawnSync("bash", ["-c", [
      'cd "$REPO"',
      'info() { :; }',
      'warn() { :; }',
      'source "$LIB/advisorstage.sh"',
      'advisorstage_promote',
      'echo "rc=$?"',
    ].join("\n")], { encoding: "utf8", cwd: dir, env: { ...process.env, REPO: dir, LIB: join(dir, "bin", "lib"), HOME: home } });
    assert.equal(healed.status, 0, healed.stderr);
    assert.match(healed.stdout, /rc=0/, "the retried promotion succeeds once the staging write can land");
    assert.equal(readFileSync(join(dir, ".sandcastle", "advisor.json"), "utf8"), pickBody, "the next promotion stages the pick's generation — the launch path catches up");
    assert.ok(!existsSync(join(dir, ".sandcastle", "advisor.pick.json")), "the pick is consumed only after the staged copy landed");
  } finally {
    chmodSync(join(dir, ".sandcastle"), 0o755);
    rmFixtureSync(dir);
  }
});

test("#617 both AFK surfaces promote the pick after the preflight and before the image ensure (the probe still writes nothing)", () => {
  const tpl = readFileSync(resolve(ROOT, "bin", "lib", "slice", "tpl", "afk.sh.tpl"), "utf8");
  const live = readFileSync(AFK_SH, "utf8");
  const prelude = readFileSync(resolve(ROOT, "bin", "lib", "launcherprelude.sh"), "utf8");
  for (const [name, src] of [["afk.sh.tpl", tpl], ["bin/afk.sh", live]]) {
    const clean = stripComments(src);
    const notices = clean.indexOf("launcher_notices");
    assert.ok(notices > 0, `${name} must run the launch notices on the launch path (#617 — the AFK launch stages newest-of(host, pick))`);
    assert.ok(clean.indexOf("launcher_preflight") < notices, `${name}: the notices run after the preflight`);
    assert.ok(notices < clean.indexOf("launcher_ensure_image"), `${name}: the notices run before the image ensure`);
    assert.ok(notices < clean.indexOf("npx --offline --no tsx .sandcastle/main.mts"), `${name}: the notices run before the runner builds its mounts`);
    assert.ok(clean.includes("source bin/lib/launcherprelude.sh"), `${name} must source the shipped prelude module, not the installer-only phase module`);
    assert.ok(clean.indexOf("if [[ $PROBE -eq 1 ]]") < notices, `${name}: --preflight writes nothing`);
  }
  assert.ok(prelude.includes("advisorstage_promote"), "the prelude must promote the advisor pick");
  assert.ok(prelude.includes("source bin/lib/advisorstage.sh"), "the prelude must source the shipped advisor-stage module, not the installer-only phase module");
});
