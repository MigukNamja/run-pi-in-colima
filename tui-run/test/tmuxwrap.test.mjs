import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");

import { extractBlock, harness, run, pollCount } from "./lib/tmuxwrap-harness.mjs";
import { renderedEntryPath } from "../../harness/lib/renderedentry.mjs";
import { STOCK_CLI_SKIP } from "../../harness/lib/stockcli.mjs";
import { spawnBackstopMs } from "../../harness/lib/spawnbackstop.mjs";

test("template and rendered tui.mts carry the byte-identical TMUX_WRAP_SH block", { skip: STOCK_CLI_SKIP }, () => {
  const tpl = extractBlock(readFileSync(join(ROOT, "tui-run/src/tui.mts.tpl"), "utf8"));
  const rendered = extractBlock(readFileSync(renderedEntryPath("tui.mts"), "utf8"));
  assert.equal(rendered, tpl, "rendered .sandcastle/tui.mts drifted from tui-run/src/tui.mts.tpl — re-render or re-sync");
});

test("wrap script is valid POSIX sh on this platform", (t) => {
  const h = harness(t);
  const r = spawnSync("sh", ["-n", h.script], { timeout: spawnBackstopMs() });
  assert.equal(r.status, 0, `sh -n failed: ${r.stderr}`);
});

test("fresh create quotes the payload into one command string that survives sh -c", (t) => {
  const h = harness(t);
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
    timeout: spawnBackstopMs(),
  });
  assert.equal(rr.status, 0, `roundtrip failed: ${rr.stderr}`);
  const got = readFileSync(join(h.dir, "pi-args.txt"), "utf8").split("\n").filter((s) => s !== "");
  assert.deepEqual(got, ["--model", "m", "--thinking", "t", "-c", nasty]);
});

test("attach-when-exists: attaches, never creates", (t) => {
  const h = harness(t);
  const state = join(h.dir, "state");
  writeFileSync(state, "");
  const r = run(h, ["pi", "--model", "m"], { TMUX_SHIM_ATTACH_KILLS: "1", TMUX_SHIM_KILL_AFTER: "1" });
  assert.equal(r.status, 0, `script failed: ${r.stderr}`);
  const log = readFileSync(join(h.dir, "tmux.log"), "utf8");
  assert.match(log, /tmux -L pi-work -u attach -t pi-work/);
  assert.doesNotMatch(log, /new-session/);
});

test("nesting guard: inside tmux the payload execs directly, no tmux calls", (t) => {
  const h = harness(t);
  const r = run(h, ["pi", "--model", "m"], { TMUX: "/tmp/tmux-1000/default,1234,0" });
  assert.equal(r.status, 0, `script failed: ${r.stderr}`);
  const got = readFileSync(join(h.dir, "pi-args.txt"), "utf8").split("\n").filter((s) => s !== "");
  assert.deepEqual(got, ["--model", "m"]);
  assert.equal(existsSync(join(h.dir, "tmux.log")), false, "tmux must not be invoked inside a tmux session");
});

test("create failure surfaces as exit 111", (t) => {
  const h = harness(t);
  const r = run(h, ["pi", "--model", "m"], { TMUX_SHIM_NEW_FAILS: "1" });
  assert.equal(r.status, 111);
});

test("hold loop ends the exec when the session dies (detach persistence)", (t) => {
  const h = harness(test);
  const state = join(h.dir, "state");
  writeFileSync(state, "");
  const r = run(h, ["pi", "--model", "m"], { TMUX_SHIM_ATTACH_KILLS: "1", TMUX_SHIM_KILL_AFTER: "1" });
  assert.equal(r.status, 0, `script failed: ${r.stderr}`);
  assert.ok(
    pollCount(h) >= 2,
    `the hold loop polled ${pollCount(h)} time(s) — the session died a second in, so it must poll again and leave on the dead session; one poll is a loop that walked out on detach`,
  );
});

test("TMUX_HOLD_SECS bounds the hold with a visible notice", (t) => {
  const h = harness(test);
  const state = join(h.dir, "state");
  writeFileSync(state, "");
  const r = run(h, ["pi", "--model", "m"], { TMUX_HOLD_SECS: "2" });
  assert.equal(r.status, 0, `script failed: ${r.stderr}`);
  assert.ok(
    pollCount(h) >= 2,
    `the bound fired after ${pollCount(h)} poll(s) — with sleep 2 per cycle the notice cannot print before the loop has held a full cycle; one poll is a bound ignored`,
  );
  assert.match(r.stderr, /TMUX_HOLD_SECS=2 expired/);
});
