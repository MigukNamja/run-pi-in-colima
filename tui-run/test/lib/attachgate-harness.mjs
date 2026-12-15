import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

export const SANDBOX_ID = "deadbeef1234";

export function attachgateHarness(t) {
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
}

export function buildModule(dir, block, simulateTTY) {
  let code = block;
  if (simulateTTY) {
    const GATE = 'if (process.stdin.isTTY && process.env.TUI_ATTACH === "1") {';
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
}

export function runAttachProbe(h, tpl, simulateTTY, env = {}) {
  buildModule(h.dir, tpl, simulateTTY);
  const { TMUX: _t, TUI_ATTACH: _a, ...hostEnv } = process.env;
  return spawnSync(h.tsx, [join(h.dir, "probe.mts")], {
    encoding: "utf8",
    cwd: h.dir,
    timeout: spawnBackstopMs(),
    env: { ...hostEnv, PATH: `${h.shim}:${process.env.PATH}`, DOCKER_SHIM_LOG: join(h.dir, "docker.log"), ...env },
  });
}

export function dockerLog(dir) {
  return existsShimLog(dir) ? readFileSync(join(dir, "docker.log"), "utf8") : "";
}

const existsShimLog = (dir) => {
  try {
    readFileSync(join(dir, "docker.log"));
    return true;
  } catch {
    return false;
  }
};
