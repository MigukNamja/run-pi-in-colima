import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const SCRIPT = resolve(import.meta.dirname, "..", "cezar.sh");

const LAUNCHER = `#!/usr/bin/env bash
echo "$@" >> "$STUB/launch.args"
echo vito-cezar-rX > "$STUB/leftover"
trap 'if [ -z "$KEEP_LEFTOVER" ]; then : > "$STUB/leftover"; fi; exit 0' TERM
while true; do sleep 0.1; done
`;

const DOCKER = `#!/usr/bin/env bash
case "$1" in
  ps) if [ "$2" = "-a" ]; then cat "$STUB/preexisting" "$STUB/leftover" 2>/dev/null | sed 's/^/container /'; else cat "$STUB/running" 2>/dev/null | sed 's/^/container /'; fi ;;
  network) exit 0 ;;
  info) [ -z "$DOCKER_DOWN" ] ;;
  attach) echo "attached $2" ;;
esac
`;

export function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "cezar-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(dir, "fake-cezarlaunch-cli.sh"), LAUNCHER);
  writeFileSync(join(bin, "docker"), DOCKER);
  chmodSync(join(bin, "docker"), 0o755);
  writeFileSync(join(dir, "leftover"), "");
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    STUB: dir,
    CEZAR_STATE_DIR: join(dir, "state"),
    CEZAR_LAUNCH: join(dir, "fake-cezarlaunch-cli.sh"),
    CEZAR_LEASE_DIR: join(dir, "leases"),
    CEZAR_START_WAIT: "1",
    CEZAR_STOP_WAIT: "5",
  };
  const run = (cmd, extra = {}) => spawnSync("bash", [SCRIPT, ...cmd.split(" ")], { encoding: "utf8", env: { ...env, ...extra } });
  return { dir, env, run, cleanup: () => { run("stop"); rmSync(dir, { recursive: true, force: true }); } };
}

