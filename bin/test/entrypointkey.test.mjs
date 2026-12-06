import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");
const TPL = resolve(ROOT, "bin", "lib", "slice", "tpl", "entrypoint.sh.tpl");
const RENDER = resolve(ROOT, "bin", "lib", "slice", "render.sh");
const KEY = "tskey-auth-PROBE0123456789-SECRETSECRET";

function scene() {
  const dir = mkdtempSync(join(tmpdir(), "entrypointkey-"));
  const home = join(dir, "home");
  const ws = join(dir, "ws");
  const bin = join(dir, "bin");
  for (const d of [home, ws, bin, join(home, ".tailscale")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(home, ".tmux.conf"), "# fixture\n");
  const shim = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  shim("tailscaled", "exit 0");
  shim("ts-trial", `sleep 30 >/dev/null 2>&1 \&\nexit 0`);
  shim(
    "tailscale",
    `printf '%s\\n' "$*" > "${dir}/up.args"\nfor a in "$@"; do case "$a" in --authkey=file:*) cat "\${a#--authkey=file:}" > "${dir}/up.key";; esac; done\nexit 0`,
  );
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

const probe = `for p in /proc/[0-9]*; do
  if tr '\\0' '\\n' < $p/environ 2>/dev/null | grep -q "tskey-auth-""PROBE0123"; then echo "ENV $p"; fi
  if tr '\\0' ' ' < $p/cmdline 2>/dev/null | grep -q "tskey-auth-""PROBE0123"; then echo "CMD $p"; fi
done 2>/dev/null`;

test("#1013 after startup no process environ or command line holds the join key, and tailscale up reads it from a deleted file", { skip: !existsSync("/proc/self/environ") }, () => {
  const s = scene();
  try {
    const r = spawnSync("sh", [s.rendered, "sh", "-c", probe], {
      encoding: "utf8",
      timeout: 60000,
      cwd: s.dir,
      env: {
        PATH: `${s.bin}:${process.env.PATH}`,
        TAILSCALE_AUTHKEY: KEY,
        TS_DIR: join(s.home, ".tailscale"),
      },
    });
    assert.equal(r.status, 0, r.stderr);
    const leaks = r.stdout.split("\n").filter((l) => /^(ENV|CMD) /.test(l));
    assert.ok(!readFileSync(join(s.dir, "up.args"), "utf8").includes(KEY), "the key never rides the tailscale command line");
    assert.equal(readFileSync(join(s.dir, "up.key"), "utf8"), KEY, "tailscale up received the key through the file");
    assert.ok(!existsSync(join(s.home, ".tailscale", "authkey")), "the key file is deleted after the join");
    assert.equal(readFileSync(join(s.ws, ".sandcastle", "logs", "tailscale-status"), "utf8"), "ok\n");
    assert.deepEqual(leaks, [], `leaks: ${leaks.join(", ")}`);
  } finally {
    rmSync(s.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
