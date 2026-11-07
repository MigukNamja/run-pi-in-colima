import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tsxSkipOption } from "../../test/lib/tsx-runtime.mjs";

const ROOT = join(import.meta.dirname, "..", "..");
const tsxSkip = tsxSkipOption();
const TPL = join(ROOT, "tui-run", "src", "tui.mts.tpl");
const RENDERED = join(ROOT, ".sandcastle", "tui.mts");
const TSX = join(ROOT, "node_modules", ".bin", "tsx");

const extract = (src) => {
  const m = src.match(/const TMUX_SOCKET_ARGS[\s\S]*?delete process\.env\.TUI_ATTACH;/);
  if (!m) throw new Error("#236 attach-probe block not found (probe + note + scrub)");
  return m[0];
};

const SANDBOX_ID = "deadbeef1234";

const harness = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "attachgate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const shim = mkdirSync(join(dir, "shim"), { recursive: true });
  writeFileSync(
    join(shim, "docker"),
    [
      "#!/usr/bin/env bash",
      'printf "docker %s\\n" "$*" >> "$DOCKER_SHIM_LOG"',
      'case "$1" in',
      "  inspect)",
      '    if [ "${DOCKER_SHIM_RUNNING:-1}" = "1" ]; then printf "true\\n"; else printf "false\\n"; fi',
      "    ;;",
      "  exec)",
      '    if [ "${DOCKER_SHIM_SESSION:-1}" = "1" ]; then exit 0; else exit 1; fi',
      "    ;;",
      "esac",
      "exit 0",
    ].join("\n"),
  );
  chmodSync(join(shim, "docker"), 0o755);
  writeFileSync(join(dir, "sandbox-id"), `${SANDBOX_ID}\n`);
  return { dir, shim };
};

const buildModule = (dir, block, simulateTTY) => {
  const GATE = 'if (process.stdin.isTTY && process.env.TUI_ATTACH === "1") {';
  let code = block;
  if (simulateTTY) {
    assert.ok(code.includes(GATE), "TTY-gate expression changed shape — fix the declared surgery");
    code = code.replace(GATE, 'if (true && process.env.TUI_ATTACH === "1") {');
  }
  writeFileSync(
    join(dir, "probe.mts"),
    [
      'import { spawnSync } from "node:child_process";',
      'import { readFileSync } from "node:fs";',
      'import { join, dirname } from "node:path";',
      'import { fileURLToPath } from "node:url";',
      code,
      'console.log("RESULT=" + attachTarget);',
      'console.log("SCRUBBED=" + !("TUI_ATTACH" in process.env));',
    ].join("\n"),
  );
};

const run = (h, simulateTTY, env = {}) => {
  buildModule(h.dir, extract(readFileSync(TPL, "utf8")), simulateTTY);
  const { TMUX: _t, TUI_ATTACH: _a, ...hostEnv } = process.env;
  return spawnSync(TSX, [join(h.dir, "probe.mts")], {
    encoding: "utf8",
    cwd: h.dir,
    timeout: 30000,
    env: { ...hostEnv, PATH: `${h.shim}:${process.env.PATH}`, DOCKER_SHIM_LOG: join(h.dir, "docker.log"), ...env },
  });
};

const dockerLog = (dir) => (existsShimLog(dir) ? readFileSync(join(dir, "docker.log"), "utf8") : "");
const existsShimLog = (dir) => {
  try {
    readFileSync(join(dir, "docker.log"));
    return true;
  } catch {
    return false;
  }
};

test("template and rendered tui.mts carry the byte-identical #236 probe block", () => {
  assert.equal(extract(readFileSync(RENDERED, "utf8")), extract(readFileSync(TPL, "utf8")));
});

test("#236 contract: live session + plain run (no TUI_ATTACH) NEVER attaches — not even a docker probe", { skip: tsxSkip }, () => {
  const h = harness(test);
  const r = run(h, true);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(dockerLog(h.dir), "", "without --attach the probe must not even ask docker");
  assert.match(r.stdout, /^RESULT=$/m);
  assert.doesNotMatch(r.stderr, /nothing live to attach to/);
});

test("#236 contract: TUI_ATTACH=0 (ambient, not from --attach) must not opt in — strict ===1", { skip: tsxSkip }, () => {
  const h = harness(test);
  const r = run(h, true, { TUI_ATTACH: "0" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(dockerLog(h.dir), "");
  assert.match(r.stdout, /^RESULT=$/m);
  assert.doesNotMatch(r.stderr, /nothing live to attach to/);
});

test("#234 preserved: --attach + running container + live session attaches", { skip: tsxSkip }, () => {
  const h = harness(test);
  const r = run(h, true, { TUI_ATTACH: "1", DOCKER_SHIM_RUNNING: "1", DOCKER_SHIM_SESSION: "1" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`^RESULT=${SANDBOX_ID}$`, "m"));
  const log = dockerLog(h.dir);
  assert.match(log, new RegExp(`inspect -f \\{\\{\\.State\\.Running\\}\\} ${SANDBOX_ID}`));
  assert.match(log, new RegExp(`exec ${SANDBOX_ID} tmux -L pi-work has-session -t pi-work`));
  assert.doesNotMatch(r.stderr, /nothing live to attach to/);
  assert.match(r.stdout, /^SCRUBBED=true$/m, "TUI_ATTACH must be scrubbed after the decision");
});

test("--attach + container gone (stale record) → fresh-launch fallthrough, note on stderr", { skip: tsxSkip }, () => {
  const h = harness(test);
  const r = run(h, true, { TUI_ATTACH: "1", DOCKER_SHIM_RUNNING: "0" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^RESULT=$/m);
  assert.match(r.stderr, /nothing live to attach to/);
  assert.match(r.stdout, /^SCRUBBED=true$/m);
});

test("--attach + dead pi-work session → fresh-launch fallthrough, note on stderr", { skip: tsxSkip }, () => {
  const h = harness(test);
  const r = run(h, true, { TUI_ATTACH: "1", DOCKER_SHIM_RUNNING: "1", DOCKER_SHIM_SESSION: "0" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^RESULT=$/m);
  assert.match(r.stderr, /nothing live to attach to/);
});

test("--attach + stale (missing) sandbox-id → fresh-launch fallthrough, note on stderr, no docker call", { skip: tsxSkip }, () => {
  const h = harness(test);
  rmSync(join(h.dir, "sandbox-id"));
  const r = run(h, true, { TUI_ATTACH: "1" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^RESULT=$/m);
  assert.match(r.stderr, /nothing live to attach to/);
  assert.equal(dockerLog(h.dir), "");
});

test("TTY gate holds: TUI_ATTACH=1 without a TTY never probes (note still fires, truthfully)", { skip: tsxSkip }, () => {
  const h = harness(test);
  const r = run(h, false, { TUI_ATTACH: "1" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(dockerLog(h.dir), "");
  assert.match(r.stdout, /^RESULT=$/m);
  assert.match(r.stderr, /nothing live to attach to/);
});
