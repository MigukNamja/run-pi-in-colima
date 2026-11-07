import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, chmodSync, rmSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const extractBlock = (src) => {
  const m = src.match(/const TMUX_WRAP_SH = \[[\s\S]*?\]\.join\("\\n"\);/);
  if (!m) throw new Error("TMUX_WRAP_SH block not found");
  return m[0];
};

test("template and rendered tui.mts carry the byte-identical TMUX_WRAP_SH block", () => {
  const tpl = extractBlock(readFileSync(join(ROOT, "tui-run/src/tui.mts.tpl"), "utf8"));
  const rendered = extractBlock(readFileSync(join(ROOT, ".sandcastle/tui.mts"), "utf8"));
  assert.equal(rendered, tpl, "rendered .sandcastle/tui.mts drifted from tui-run/src/tui.mts.tpl — re-render or re-sync");
});

const wrapSh = (() => {
  const block = extractBlock(readFileSync(join(ROOT, "tui-run/src/tui.mts.tpl"), "utf8"));
  return new Function(`${block}\nreturn TMUX_WRAP_SH;`)();
})();

const harness = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tmuxwrap-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const shim = join(dir, "shim");
  mkdirSync(shim);
  writeFileSync(
    join(shim, "tmux"),
    [
      "#!/bin/sh",
      'LOG="${TMUX_SHIM_LOG}"',
      'STATE="${TMUX_SHIM_STATE}"',
      'printf "tmux %s\\n" "$*" >> "$LOG"',
      "  # skip flags (any order: -L pi-work [-u] ...) so the subcommand lands in $1",
      'while [ $# -gt 0 ]; do',
      '  case "$1" in',
      '    has-session|new-session|attach) break ;;',
      '  esac',
      '  shift',
      'done',
      'case "$1" in',
      "  has-session)",
      '    if [ -f "$STATE" ]; then exit 0; fi',
      '    echo "no server running on pi-work" >&2',
      "    exit 1",
      "    ;;",
      "  new-session)",
      '    if [ -n "${TMUX_SHIM_NEW_FAILS:-}" ]; then echo "duplicate session: pi-work" >&2; exit 1; fi',
      '    CMD="${TMUX_SHIM_CMD}"',
      '    shift 4 # -A -s pi-work — the payload alone must remain in $*',
      '    printf "%s" "$*" > "$CMD"',
      '    : > "$STATE"',
      '    if [ -n "${TMUX_SHIM_NEW_KILLS:-}" ]; then rm -f "$STATE"; fi',
      "    exit 0",
      "    ;;",
      "  attach)",
      '    if [ -n "${TMUX_SHIM_ATTACH_KILLS:-}" ]; then (sleep "${TMUX_SHIM_KILL_AFTER:-1}"; rm -f "$STATE") & fi',
      "    exit 0",
      "    ;;",
      "esac",
      "exit 0",
    ].join("\n"),
  );
  writeFileSync(
    join(shim, "pi"),
    [
      "#!/bin/sh",
      'printf "%s\\n" "$@" > "${PI_SHIM_ARGS}"',
      "exit 0",
    ].join("\n"),
  );
  chmodSync(join(shim, "tmux"), 0o755);
  chmodSync(join(shim, "pi"), 0o755);
  const script = join(dir, "wrap.sh");
  writeFileSync(script, wrapSh + "\n");
  return { dir, shim, script };
};

const run = (h, payload, env = {}) => {
  const { TMUX: _ambientTmux, TMUX_PANE: _ambientPane, ...hostEnv } = process.env;
  const e = {
    ...hostEnv,
    PATH: `${h.shim}:${process.env.PATH}`,
    TMUX_SHIM_STATE: join(h.dir, "state"),
    TMUX_SHIM_LOG: join(h.dir, "tmux.log"),
    TMUX_SHIM_CMD: join(h.dir, "cmd.txt"),
    PI_SHIM_ARGS: join(h.dir, "pi-args.txt"),
    ...env,
  };
  return spawnSync("sh", [h.script, ...payload], { env: e, encoding: "utf8", timeout: 15000 });
};

test("wrap script is valid POSIX sh on this platform", () => {
  const h = harness(test);
  const r = spawnSync("sh", ["-n", h.script], { timeout: 15000 });
  assert.equal(r.status, 0, `sh -n failed: ${r.stderr}`);
});

test("fresh create quotes the payload into one command string that survives sh -c", () => {
  const h = harness(test);
  const nasty = "fix the 'bug' now; rm -rf /nonexistent/tmuxwrap-harmless `echo hi` \"quoted \\\" back\\$lash";
  const r = run(h, ["pi", "--model", "m", "--thinking", "t", "-c", nasty], { TMUX_SHIM_NEW_KILLS: "1" });
  assert.equal(r.status, 0, `script failed: ${r.stderr}`);
  const log = readFileSync(join(h.dir, "tmux.log"), "utf8");
  assert.match(log, /tmux -L pi-work -u new-session -A -s pi-work/);
  const cmd = readFileSync(join(h.dir, "cmd.txt"), "utf8");
  assert.ok(!cmd.startsWith("pi-work"), "shim shift bug: subcommand residue leaked into the recorded command");
  const rr = spawnSync("sh", ["-c", cmd], {
    env: { ...process.env, PATH: `${h.shim}:${process.env.PATH}`, PI_SHIM_ARGS: join(h.dir, "pi-args.txt") },
    encoding: "utf8",
    timeout: 15000,
  });
  assert.equal(rr.status, 0, `roundtrip failed: ${rr.stderr}`);
  const got = readFileSync(join(h.dir, "pi-args.txt"), "utf8").split("\n").filter((s) => s !== "");
  assert.deepEqual(got, ["--model", "m", "--thinking", "t", "-c", nasty]);
});

test("attach-when-exists: attaches, never creates", () => {
  const h = harness(test);
  const state = join(h.dir, "state");
  writeFileSync(state, "");
  const r = run(h, ["pi", "--model", "m"], { TMUX_SHIM_ATTACH_KILLS: "1", TMUX_SHIM_KILL_AFTER: "1" });
  assert.equal(r.status, 0, `script failed: ${r.stderr}`);
  const log = readFileSync(join(h.dir, "tmux.log"), "utf8");
  assert.match(log, /tmux -L pi-work -u attach -t pi-work/);
  assert.doesNotMatch(log, /new-session/);
});

test("nesting guard: inside tmux the payload execs directly, no tmux calls", () => {
  const h = harness(test);
  const r = run(h, ["pi", "--model", "m"], { TMUX: "/tmp/tmux-1000/default,1234,0" });
  assert.equal(r.status, 0, `script failed: ${r.stderr}`);
  const got = readFileSync(join(h.dir, "pi-args.txt"), "utf8").split("\n").filter((s) => s !== "");
  assert.deepEqual(got, ["--model", "m"]);
  assert.equal(existsSync(join(h.dir, "tmux.log")), false, "tmux must not be invoked inside a tmux session");
});

test("create failure surfaces as exit 111", () => {
  const h = harness(test);
  const r = run(h, ["pi", "--model", "m"], { TMUX_SHIM_NEW_FAILS: "1" });
  assert.equal(r.status, 111);
});

test("hold loop ends the exec when the session dies (detach persistence)", (t) => {
  const h = harness(test);
  const state = join(h.dir, "state");
  writeFileSync(state, "");
  const t0 = Date.now();
  const r = run(h, ["pi", "--model", "m"], { TMUX_SHIM_ATTACH_KILLS: "1", TMUX_SHIM_KILL_AFTER: "1" });
  const elapsed = Date.now() - t0;
  assert.equal(r.status, 0, `script failed: ${r.stderr}`);
  assert.ok(elapsed >= 900, `hold loop exited too early (${elapsed}ms) — detach would kill the session`);
  assert.ok(elapsed < 8000, `hold loop lingered (${elapsed}ms) — session death not noticed`);
});

test("TMUX_HOLD_SECS bounds the hold with a visible notice", (t) => {
  const h = harness(test);
  const state = join(h.dir, "state");
  writeFileSync(state, "");
  const t0 = Date.now();
  const r = run(h, ["pi", "--model", "m"], { TMUX_HOLD_SECS: "2" });
  const elapsed = Date.now() - t0;
  assert.equal(r.status, 0, `script failed: ${r.stderr}`);
  assert.ok(elapsed >= 1900, `hold bound not honored (${elapsed}ms)`);
  assert.match(r.stderr, /TMUX_HOLD_SECS=2 expired/);
});
