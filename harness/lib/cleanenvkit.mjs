import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INSTALLER } from "./cleankit.mjs";
import { spawnBackstopMs } from "./spawnbackstop.mjs";

export const PTY_DRIVER = `
import os, pty, sys
reply = sys.argv[1].encode() + b"\\n"
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[2], sys.argv[2:])
try:
    os.write(fd, reply)
except OSError:
    pass
out = b""
try:
    while True:
        chunk = os.read(fd, 4096)
        if not chunk:
            break
        out += chunk
except OSError:
    pass
_, status = os.waitpid(pid, 0)
sys.stdout.buffer.write(out)
sys.stdout.buffer.write(b"\\nEXIT:%d\\n" % (status >> 8))
`;

export function runCleanOnTty(fixture, reply) {
  const r = spawnSync("python3", ["-c", PTY_DRIVER, reply, INSTALLER, "--clean", fixture], {
    encoding: "utf8",
    cwd: fixture,
    timeout: spawnBackstopMs(),
  });
  const out = r.stdout ?? "";
  const m = out.match(/EXIT:(\d+)\s*$/);
  assert.ok(m, `the pty driver must report the installer's exit status — got: ${out}${r.stderr ?? ""}`);
  return { status: Number(m[1]), out };
}

export const SCRUB_TOOLS = [
  "awk", "basename", "bash", "cat", "chmod", "cmp", "comm", "cp", "cut", "date", "diff", "dirname", "du", "env",
  "expr", "false", "find", "git", "grep", "head", "id", "jq", "ln", "ls", "mkdir", "mktemp", "mv", "node", "npm",
  "printf", "readlink", "rm", "rmdir", "sed", "sh", "sleep", "sort", "stat", "tail", "tee", "test", "touch", "tr",
  "true", "uname", "uniq", "wc", "xargs",
];

export function runCleanWithToolchain(fixture, { withNode = true, withNpm = true } = {}) {
  const path = mkdtempSync(join(tmpdir(), "clean-path-"));
  const home = mkdtempSync(join(tmpdir(), "clean-home-"));
  for (const tool of SCRUB_TOOLS) {
    if (tool === "node" && !withNode) continue;
    if (tool === "npm" && !withNpm) continue;
    for (const base of ["/usr/bin", "/bin", "/usr/local/bin", "/opt/homebrew/bin"]) {
      const src = join(base, tool);
      if (existsSync(src)) {
        symlinkSync(src, join(path, tool));
        break;
      }
    }
  }
  try {
    const r = spawnSync("bash", [INSTALLER, "--clean", "--yes", fixture], {
      encoding: "utf8",
      cwd: fixture,
      env: { PATH: path, HOME: home, TMPDIR: tmpdir() },
    });
    return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  } finally {
    rmSync(path, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}
