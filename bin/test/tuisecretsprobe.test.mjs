import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnBackstopMs } from "../../harness/lib/spawnbackstop.mjs";

const PROBE = resolve(import.meta.dirname, "..", "tui-secrets-probe.sh");

const SHIM = `#!/usr/bin/env bash
case "$1" in
  exec)
    if [ "$2" = "-i" ]; then
      if [ -n "$SHIM_SCAN_127" ]; then echo "docker: Error response from daemon: container is not running" >&2; exit 127; fi
      if [ -n "$SHIM_SCAN_EMPTY" ]; then exit 0; fi
      shift 3; exec "$@"
    fi
    script="$5"
    case "$script" in
      *obsidianproxy*) [ -n "$SHIM_NO_OBSIDIAN" ] || echo "HTTP/1.0 200 OK" ;;
      *ghrwproxy*) exit 0 ;;
      *egressproxy*) host=$(printf '%s' "$script" | sed -n 's/.*CONNECT \\([^:]*\\):443.*/\\1/p'); [ -n "$SHIM_NO_LOG" ] || echo "{\\"fqdn\\":\\"$host\\",\\"port\\":443}" >> "$SHIM_LOG"; echo "HTTP/1.1 200 Connection established" ;;
    esac ;;
  inspect) case "$4" in tui) echo "rpi-proxy-1 " ;; *) echo "\${SHIM_SIDECAR_NETS:-rpi-proxy-1} bridge" ;; esac ;;
  ps) [ -n "$SHIM_NO_PS" ] || echo "rpi-sidecar" ;;
esac
exit 0
`;

function fixture({ environ = "PATH=/bin\\0HERDR_BROKER_TOKEN=x\\0", cmdline = "pi\\0", file = "nothing here" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "tuiprobe-"));
  const proc = join(dir, "proc", "1");
  const root = join(dir, "root");
  mkdirSync(proc, { recursive: true });
  mkdirSync(root);
  writeFileSync(join(proc, "environ"), Buffer.from(environ.replaceAll("\\0", "\0")));
  writeFileSync(join(proc, "cmdline"), Buffer.from(cmdline.replaceAll("\\0", "\0")));
  writeFileSync(join(root, "a.txt"), file);
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "docker"), SHIM);
  chmodSync(join(bin, "docker"), 0o755);
  const log = join(dir, "egress.log");
  appendFileSync(log, "");
  return { dir, bin, log, proc: join(dir, "proc"), root };
}

function probe(f, env = {}) {
  return spawnSync("bash", [PROBE, "tui", f.log], {
    encoding: "utf8",
    timeout: spawnBackstopMs(),
    env: { ...process.env, PATH: `${f.bin}:${process.env.PATH}`, PROBE_PROC: f.proc, PROBE_ROOT: f.root, SHIM_LOG: f.log, ...env },
  });
}

test("a clean shimmed container passes every check and prints the verdict", () => {
  const r = probe(fixture());
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /TUI SECRETS PROBE: PASS/);
  assert.equal((r.stdout.match(/^PASS /gm) ?? []).length, 6);
});

test("a banned name in a process environment fails and the output never carries the value", () => {
  const r = probe(fixture({ environ: "GH_TOKEN=sekrit-value\\0HERDR_BROKER_TOKEN=x\\0" }));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /leak environ 1/);
  assert.ok(!r.stdout.includes("sekrit-value"));
});

test("a banned name on a command line fails", () => {
  const r = probe(fixture({ cmdline: "tailscale\\0up\\0TAILSCALE_AUTHKEY=abc\\0" }));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /leak cmdline 1/);
});

test("a banned assignment in a file fails and names the file", () => {
  const r = probe(fixture({ file: "export OBSIDIAN_API_KEY=abc\n" }));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /leak file .*a\.txt/);
});

test("#2148 a credential scan docker cannot run fails instead of reading no output as no leaks", () => {
  const r = probe(fixture(), { SHIM_SCAN_127: "1" });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /FAIL the credential scan produced no completion sentinel/);
  assert.match(r.stdout, /container is not running/);
  assert.doesNotMatch(r.stdout, /^PASS no GH_TOKEN/m);
});

test("#2148 a credential scan that answers nothing fails instead of reading silence as no leaks", () => {
  const r = probe(fixture(), { SHIM_SCAN_EMPTY: "1" });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /FAIL the credential scan produced no completion sentinel/);
  assert.doesNotMatch(r.stdout, /^PASS no GH_TOKEN/m);
});

test("#2148 a machine with no docker on PATH fails the credential check instead of passing it", () => {
  const f = fixture();
  const bash = spawnSync("bash", ["-c", "command -v bash"], { encoding: "utf8" }).stdout.trim();
  const noDocker = process.env.PATH.split(":").filter((d) => d && !existsSync(join(d, "docker")));
  const r = spawnSync(bash, [PROBE, "tui", f.log], {
    encoding: "utf8",
    timeout: spawnBackstopMs(),
    env: { PATH: noDocker.join(":"), PROBE_PROC: f.proc, PROBE_ROOT: f.root, SHIM_LOG: f.log },
  });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /FAIL docker is not on PATH/);
  assert.doesNotMatch(r.stdout, /^PASS no GH_TOKEN/m);
  assert.match(r.stdout, /TUI SECRETS PROBE: FAIL/);
});

test("a missing HERDR_BROKER_TOKEN fails", () => {
  const r = probe(fixture({ environ: "PATH=/bin\\0" }));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL HERDR_BROKER_TOKEN is absent/);
});

test("an unreachable Obsidian sidecar fails", () => {
  const r = probe(fixture(), { SHIM_NO_OBSIDIAN: "1" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL no HTTP answer from obsidianproxy/);
});

test("a sidecar on a network the TUI does not hold fails", () => {
  const r = probe(fixture(), { SHIM_SIDECAR_NETS: "afk-net" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL sidecar on a network the TUI does not hold: .*@afk-net/);
});

test("no running sidecar fails rather than passing vacuously", () => {
  const r = probe(fixture(), { SHIM_NO_PS: "1" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL no GitHub or Obsidian sidecar container is running/);
});

test("a connection the egress log never records fails", () => {
  const r = probe(fixture(), { SHIM_NO_LOG: "1" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL no egress log line/);
});

test("a wrong argument count is a usage error", () => {
  const r = spawnSync("bash", [PROBE], { encoding: "utf8" });
  assert.equal(r.status, 2);
});
