import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync, statSync } from "node:fs";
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
  assert(typeof fixture === "string" && fixture.length > 0, `runCleanOnTty ran the installer --clean over ${JSON.stringify(fixture)} as both the working directory and the argument, and an empty value cds the driver into the harness directory — the clean would run against this tree rather than the fixture`);
  assert(typeof reply === "string", `runCleanOnTty was told to answer the installer's prompt with ${JSON.stringify(reply)}, and the driver encodes that string into the pty — a non-string encodes to "undefined" and the installer reads an answer no fixture meant to give`);
  const r = spawnSync("python3", ["-c", PTY_DRIVER, reply, INSTALLER, "--clean", fixture], {
    encoding: "utf8",
    cwd: fixture,
    timeout: spawnBackstopMs(),
  });
  const out = r.stdout ?? "";
  const m = out.match(/EXIT:(\d+)\s*$/);
  assert(m, `the pty driver must report the installer's exit status — got: ${out}${r.stderr ?? ""}`);
  assert((statSync(INSTALLER).mode & 0o111) !== 0, `runCleanOnTty drove ${JSON.stringify(INSTALLER)} through a pty and it is not executable, and python3's execvp raises PermissionError before the installer runs — the driver reports no EXIT line at all and the failure reads as a missing status rather than a refused one`);
  return { status: Number(m[1]), out };
}

export const SCRUB_TOOLS = [
  "awk", "basename", "bash", "cat", "chmod", "cmp", "comm", "cp", "cut", "date", "diff", "dirname", "du", "env",
  "expr", "false", "find", "git", "grep", "head", "id", "jq", "ln", "ls", "mkdir", "mktemp", "mv", "node", "npm",
  "printf", "readlink", "rm", "rmdir", "sed", "sh", "sleep", "sort", "stat", "tail", "tee", "test", "touch", "tr",
  "true", "uname", "uniq", "wc", "xargs",
];

export function runCleanWithToolchain(fixture, { withNode = true, withNpm = true } = {}) {
  assert(fixture?.length > 0, `runCleanWithToolchain ran the installer over ${JSON.stringify(fixture)} with a scrubbed PATH, and an empty value cds into the harness directory — the scrubbed run would then clean this tree with no node and no npm on the PATH`);
  assert(typeof withNode === "boolean", `runCleanWithToolchain was told to put node on the scrubbed PATH with ${JSON.stringify(withNode)}, and a non-boolean is truthy for a value that looks absent — the fixture would ship a toolchain the test meant to withhold`);
  assert(typeof withNpm === "boolean", `runCleanWithToolchain was told to put npm on the scrubbed PATH with ${JSON.stringify(withNpm)}, and a non-boolean is truthy for a value that looks absent — the installer would find npm where the test asked for a host without it`);
  const base = tmpdir();
  const path = mkdtempSync(join(base, "clean-path-"));
  const home = mkdtempSync(join(base, "clean-home-"));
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
      env: { PATH: path, HOME: home, TMPDIR: base },
    });
    return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  } finally {
    rmSync(path, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}
