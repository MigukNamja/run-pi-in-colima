import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnBackstopMs } from "../../harness/lib/spawnbackstop.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const TPL = resolve(ROOT, "bin", "lib", "slice", "tpl", "entrypoint.sh.tpl");
const RENDER = resolve(ROOT, "bin", "lib", "slice", "render.sh");
const KEY = "tskey-auth-PROBE0123456789-SECRETSECRET";

function scene() {
  const dir = mkdtempSync(join(tmpdir(), "entrypointtailnet-"));
  const home = join(dir, "home");
  const ws = join(dir, "ws");
  const bin = join(dir, "bin");
  for (const d of [home, ws, bin]) mkdirSync(d, { recursive: true });
  writeFileSync(join(home, ".tmux.conf"), "# fixture\n");
  const rendered = join(dir, "entrypoint.sh");
  const values = [
    `SEAM_SANDBOX_HOME=${home}`,
    `SEAM_WORKSPACE=${ws}`,
    `SEAM_CONFIG_STAGE=${join(home, ".stage")}`,
    "SEAM_PI_CONFIG_TAIL=.pi/agent",
    "SEAM_ADVISOR_PICK_REL=.sandcastle/advisor.pick.json",
  ];
  const r = spawnSync("bash", ["-c", `source "$RENDER" && render_template "$DST" "$TPL" "$@"`, "r", ...values], {
    encoding: "utf8",
    env: { ...process.env, RENDER, DST: rendered, TPL },
  });
  assert.equal(r.status, 0, r.stderr);
  return { dir, home, ws, bin, rendered };
}

test("#1332 the rendered entrypoint carries no tailnet line at all", () => {
  const script = readFileSync(TPL, "utf8");
  assert.doesNotMatch(script, /tailscale|ts-trial/i, "the entrypoint starts no daemon, joins no tailnet and writes no tailnet status");
  assert.doesNotMatch(script, /TUI_NAME/, "the retired node label has no consumer left (#1332)");
});

test("#1332 an ambient TAILSCALE_AUTHKEY on the host changes nothing the entrypoint does", { skip: !existsSync("/proc/self/environ") && "the entrypoint is the linux image, which writes a hardcoded /home/agent/.tmux.conf whenever tmux is on PATH" }, () => {
  const s = scene();
  try {
    const r = spawnSync("sh", [s.rendered, "sh", "-c", "exit 0"], {
      encoding: "utf8",
      timeout: spawnBackstopMs(),
      cwd: s.dir,
      env: { PATH: `${s.bin}:${process.env.PATH}`, TAILSCALE_AUTHKEY: KEY, HOME: s.home },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!existsSync(join(s.ws, ".sandcastle", "logs", "tailscale-status")), "no tailscale-status file is ever written");
    assert.ok(!existsSync(join(s.home, ".tailscale")), "no tailnet state directory appears");
    assert.ok(!`${r.stdout}${r.stderr}`.includes(KEY), "the retired key is never echoed");
  } finally {
    rmSync(s.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test("#1332 the retired key stays unreachable: no baked image path reads it", () => {
  for (const f of ["entrypoint.sh.tpl", "Dockerfile.tpl", "Dockerfile.afk.tpl", "hold.sh.tpl"]) {
    const p = join(ROOT, "bin", "lib", "slice", "tpl", f);
    assert.ok(!readFileSync(p, "utf8").includes("TAILSCALE_AUTHKEY"), `${f} must not name the retired credential (#1332)`);
  }
});
