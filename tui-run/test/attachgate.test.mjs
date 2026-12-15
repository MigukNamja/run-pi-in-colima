import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tsxSkipOption } from "../../harness/lib/tsx-runtime.mjs";
import { dockerLog, attachgateHarness, runAttachProbe, SANDBOX_ID } from "./lib/attachgate-harness.mjs";
import { renderedEntryPath } from "../../harness/lib/renderedentry.mjs";

const ROOT = join(import.meta.dirname, "..", "..");
const tsxSkip = tsxSkipOption();
const TPL = join(ROOT, "tui-run", "src", "tui.mts.tpl");
const RENDERED = renderedEntryPath("tui.mts");
const TSX = join(ROOT, "node_modules", ".bin", "tsx");

const extract = (src) => {
  const m = src.match(/const TMUX_SOCKET_ARGS[\s\S]*?delete process\.env\.TUI_ATTACH;/);
  if (!m) throw new Error(`#236 attach-probe block not found (probe + note + scrub) — re-derive this match against tui.mts.tpl, whose shape moved`);
  return m[0];
};

const tpl = () => extract(readFileSync(TPL, "utf8"));

test("template and rendered tui.mts carry the byte-identical #236 probe block", () => {
  assert.equal(extract(readFileSync(RENDERED, "utf8")), tpl());
});

test("#236 contract: live session + plain run (no TUI_ATTACH) NEVER attaches — not even a docker probe", { skip: tsxSkip }, (t) => {
  const h = { ...attachgateHarness(t), tsx: TSX };
  const r = runAttachProbe(h, tpl(), true);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(dockerLog(h.dir), "", "without --attach the probe must not even ask docker");
  assert.match(r.stdout, /^RESULT=$/m);
  assert.doesNotMatch(r.stderr, /nothing live to attach to/);
});

test("#236 contract: TUI_ATTACH=0 (ambient, not from --attach) must not opt in — strict ===1", { skip: tsxSkip }, (t) => {
  const h = { ...attachgateHarness(t), tsx: TSX };
  const r = runAttachProbe(h, tpl(), true, { TUI_ATTACH: "0" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(dockerLog(h.dir), "");
  assert.match(r.stdout, /^RESULT=$/m);
  assert.doesNotMatch(r.stderr, /nothing live to attach to/);
});

test("#234 preserved: --attach + running container + live session attaches", { skip: tsxSkip }, (t) => {
  const h = { ...attachgateHarness(t), tsx: TSX };
  const r = runAttachProbe(h, tpl(), true, { TUI_ATTACH: "1", DOCKER_SHIM_RUNNING: "1", DOCKER_SHIM_SESSION: "1" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`^RESULT=${SANDBOX_ID}$`, "m"));
  const log = dockerLog(h.dir);
  assert.match(log, new RegExp(`inspect -f \\{\\{\\.State\\.Running\\}\\} ${SANDBOX_ID}`));
  assert.match(log, new RegExp(`exec ${SANDBOX_ID} tmux -L pi-work has-session -t pi-work`));
  assert.doesNotMatch(r.stderr, /nothing live to attach to/);
  assert.match(r.stdout, /^SCRUBBED=true$/m, "TUI_ATTACH must be scrubbed after the decision");
});

test("--attach + container gone (stale record) → fresh-launch fallthrough, note on stderr", { skip: tsxSkip }, (t) => {
  const h = { ...attachgateHarness(t), tsx: TSX };
  const r = runAttachProbe(h, tpl(), true, { TUI_ATTACH: "1", DOCKER_SHIM_RUNNING: "0" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^RESULT=$/m);
  assert.match(r.stderr, /nothing live to attach to/);
  assert.match(r.stdout, /^SCRUBBED=true$/m);
});

test("--attach + dead pi-work session → fresh-launch fallthrough, note on stderr", { skip: tsxSkip }, (t) => {
  const h = { ...attachgateHarness(t), tsx: TSX };
  const r = runAttachProbe(h, tpl(), true, { TUI_ATTACH: "1", DOCKER_SHIM_RUNNING: "1", DOCKER_SHIM_SESSION: "0" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^RESULT=$/m);
  assert.match(r.stderr, /nothing live to attach to/);
});

test("--attach + stale (missing) sandbox-id → fresh-launch fallthrough, note on stderr, no docker call", { skip: tsxSkip }, (t) => {
  const h = { ...attachgateHarness(t), tsx: TSX };
  rmSync(join(h.dir, "sandbox-id"));
  const r = runAttachProbe(h, tpl(), true, { TUI_ATTACH: "1" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^RESULT=$/m);
  assert.match(r.stderr, /nothing live to attach to/);
  assert.equal(dockerLog(h.dir), "");
});

test("#234: the attach exec module pins the docker attach argv and the shared teardown", () => {
  const exec = readFileSync(join(ROOT, "tui-run", "src", "tui-attachgate.mts.tpl"), "utf8");
  assert.match(exec, /"attach",\n\s+"-t",\n\s+"pi-work",/);
  assert.match(exec, /herdrLadder\?\.stop\(\);/);
  assert.match(exec, /process\.exit\(code\);/);
});

test("TTY gate holds: TUI_ATTACH=1 without a TTY never probes (note still fires, truthfully)", { skip: tsxSkip }, (t) => {
  const h = { ...attachgateHarness(t), tsx: TSX };
  const r = runAttachProbe(h, tpl(), false, { TUI_ATTACH: "1" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(dockerLog(h.dir), "");
  assert.match(r.stdout, /^RESULT=$/m);
  assert.match(r.stderr, /nothing live to attach to/);
});

