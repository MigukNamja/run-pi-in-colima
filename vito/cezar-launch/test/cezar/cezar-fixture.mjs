import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const SCRIPT = resolve(import.meta.dirname, "..", "..", "cezar.sh");

const LAUNCHER = `#!/usr/bin/env bash
echo "$@" >> "$STUB/launch.args"
echo "\${VITO_EMBED-unset}" >> "$STUB/launch.embed"
echo "\${VITO_SYSTEMONE-unset}" >> "$STUB/launch.systemone"
echo "\${VITO_SPLASH-unset}" >> "$STUB/launch.splash"
echo "\${VITO_SEARXNG-unset}" >> "$STUB/launch.searxng"
echo vito-cezar-r7 > "$STUB/leftover"
if [ -z "$NO_COCKPIT" ]; then
  echo vito-cezar-r7 > "$STUB/running"
  node -e 'require("net").createServer().listen(Number(process.env.CEZAR_PORT),"127.0.0.1");setTimeout(()=>process.exit(),30000)' &
  LP=$!
fi
trap 'kill $LP 2>/dev/null; [ -n "$KEEP_RUNNING" ] || : > "$STUB/running"; if [ -z "$KEEP_LEFTOVER" ]; then : > "$STUB/leftover"; fi; exit 0' TERM
while true; do sleep 0.1; done
`;

const DOCKER = `#!/usr/bin/env bash
echo "$@" >> "$STUB/docker.log"
names() {
  local all="$1" filt="" f="" prev="" a
  for a in "\${@:2}"; do
    [ "$prev" = "--filter" ] && filt="\${a#name=}"
    [ "$prev" = "--format" ] && f="$a"
    prev="$a"
  done
  { if [ "$all" = 1 ]; then cat "$STUB/preexisting" "$STUB/leftover" "$STUB/running" 2>/dev/null; else cat "$STUB/running" 2>/dev/null; fi; } | sort -u | grep -E "\${filt:-.}" | while read -r n; do [ -n "$n" ] && echo "\${f//\\{\\{.Names\\}\\}/$n}"; done
}
netnames() {
  local filt="" f="" prev="" a
  for a in "$@"; do
    [ "$prev" = "--filter" ] && filt="\${a#name=}"
    [ "$prev" = "--format" ] && f="$a"
    prev="$a"
  done
  grep -E "\${filt:-.}" "$STUB/networks" 2>/dev/null | while read -r n; do [ -n "$n" ] && echo "\${f//\\{\\{.Name\\}\\}/$n}"; done
}
drop() { for file in preexisting leftover running; do [ -f "$STUB/$file" ] && grep -vxF "$1" "$STUB/$file" > "$STUB/$file.tmp"; [ -f "$STUB/$file.tmp" ] && mv "$STUB/$file.tmp" "$STUB/$file"; done; true; }
case "$1" in
  ps) if [ -e "$STUB/ps-fails" ]; then echo "Cannot connect to the Docker daemon" >&2; exit 1; fi; if [ "$2" = "--no-trunc" ]; then cat "$STUB/ids" 2>/dev/null; elif [ "$2" = "-a" ]; then names 1 "$@"; else names 0 "$@"; fi ;;
  rm) for last; do :; done; [ -e "$STUB/stuck-container" ] && exit 1; drop "$last" ;;
  network)
    case "$2" in
      ls) netnames "$@" ;;
      rm)
        if [ -e "$STUB/unremovable/$3" ]; then echo "Error: network $3 has active endpoints" >&2; exit 1; fi
        if [ -e "$STUB/needs-disconnect/$3" ] && [ ! -e "$STUB/disconnected-$3" ]; then echo "Error: network $3 has active endpoints" >&2; exit 1; fi
        if [ -e "$STUB/stuck/$3" ]; then
          n=$(cat "$STUB/stuck/$3")
          if [ "$n" -gt 0 ]; then echo $((n - 1)) > "$STUB/stuck/$3"; echo "Error: network $3 has active endpoints" >&2; exit 1; fi
        fi
        grep -vxF "$3" "$STUB/networks" > "$STUB/networks.tmp"; mv "$STUB/networks.tmp" "$STUB/networks" ;;
      inspect) echo "vito-cezar-r1 " ;;
      disconnect) touch "$STUB/disconnected-$4" ;;
    esac ;;
  info) [ -z "$DOCKER_DOWN" ] ;;
  inspect) if [ -e "$STUB/tailnet-on" ]; then printf 'CEZ_HOME=/state\nCEZ_REMOTE=1\nCEZ_TERMINAL=1\n'; else printf 'CEZ_HOME=/state\n'; fi ;;
  attach) echo "$@" > "$STUB/attach.args"; for last; do :; done; echo "attached $last" ;;
esac
`;

export function makeCezarFixture() {
  const dir = mkdtempSync(join(tmpdir(), "cezar-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(dir, "fake-cezarlaunch-cli.sh"), LAUNCHER);
  writeFileSync(join(bin, "docker"), DOCKER);
  chmodSync(join(bin, "docker"), 0o755);
  writeFileSync(join(dir, "leftover"), "");
  writeFileSync(join(dir, "networks"), "");
  mkdirSync(join(dir, "stuck"));
  mkdirSync(join(dir, "needs-disconnect"));
  mkdirSync(join(dir, "unremovable"));
  const tree = join(dir, "fork");
  const pkg = spawnSync("node", ["-p", "process.platform + '-' + process.arch + (process.platform === 'linux' ? '-gnu' : '')"], { encoding: "utf8" }).stdout.trim();
  mkdirSync(join(tree, "node_modules", "@napi-rs", `keyring-${pkg}`), { recursive: true });
  writeFileSync(join(tree, "node_modules", "@napi-rs", `keyring-${pkg}`, "package.json"), "{}");
  writeFileSync(join(tree, ".gitignore"), "node_modules\n");
  for (const args of [["init", "-q"], ["add", "."], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x"]]) spawnSync("git", ["-C", tree, ...args]);
  const port = spawnSync("node", ["-e", "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})"], { encoding: "utf8" }).stdout.trim();
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    STUB: dir,
    CEZAR_STATE_DIR: join(dir, "state"),
    CEZAR_LAUNCH: join(dir, "fake-cezarlaunch-cli.sh"),
    CEZAR_LEASE_DIR: join(dir, "leases"),
    HOME: dir,
    CEZAR_START_TIMEOUT: "10",
    CEZAR_POLL: "0.1",
    CEZAR_PORT: port,
    CEZAR_TAILNET: "0",
    VITO_EMBED: "",
    VITO_SYSTEMONE: "",
    VITO_SPLASH: "",
    VITO_SEARXNG: "",
    VITO_CEZAR_TREE: tree,
    CEZAR_STOP_WAIT: "5",
    CEZAR_NET_RETRY_WAIT: "0.05",
  };
  const run = (cmd, extra = {}) => spawnSync("bash", [SCRIPT, ...cmd.split(" ")], { encoding: "utf8", env: { ...env, ...extra } });
  return { dir, env, run, tree, cleanup: () => { run("stop"); rmSync(dir, { recursive: true, force: true }); } };
}

