import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, chmodSync, rmSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export const extractBlock = (src) => {
  const m = src.match(/const TMUX_WRAP_SH = \[[\s\S]*?\]\.join\("\\n"\);/);
  if (!m) throw new Error(`TMUX_WRAP_SH block not found — re-derive this match against tui-run/src/tui.mts.tpl, whose shape moved`);
  return m[0];
};

const wrapSh = (() => {
  const block = extractBlock(readFileSync(join(ROOT, "tui-run/src/tui.mts.tpl"), "utf8"));
  return new Function(`${block}\nreturn TMUX_WRAP_SH;`)();
})();
export { wrapSh };

const writeTmuxShim = (shim) =>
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

export const harness = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tmuxwrap-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const shim = join(dir, "shim");
  mkdirSync(shim);
  writeTmuxShim(shim);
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

export const pollCount = (h) => {
  const log = readFileSync(join(h.dir, "tmux.log"), "utf8");
  const n = log.split("\n").filter((l) => l.includes("has-session")).length;
  assert.ok(Number.isInteger(n) && n >= 0, `the wrap script's hold loop left ${JSON.stringify(log.split("\n"))} behind, and ${n} is not a count of its has-session polls`);
  return n;
};

export const run = (h, payload, env = {}) => {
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
  return spawnSync("sh", [h.script, ...payload], { env: e, encoding: "utf8", timeout: spawnBackstopMs() });
};
