import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

export const LIB = resolve(import.meta.dirname, "..", "..", "bin", "lib", "herdrrelease.sh");

export function herdrreleaseSandbox() {
  const dir = mkdtempSync(join(tmpdir(), "herdrrelease-"));
  mkdirSync(join(dir, "bin-stub"));
  writeFileSync(
    join(dir, "bin-stub", "herdr"),
    [
      "#!/usr/bin/env bash",
      'printf "%s\\n" "$*" >> "$HERDR_LOG"',
      'if [ -n "${HERDR_FAIL:-}" ] && [ "$1" = "pane" ]; then exit 1; fi',
      "exit 0",
    ].join("\n"),
  );
  chmodSync(join(dir, "bin-stub", "herdr"), 0o755);
  return dir;
}

export function runRelease(dir, { stub, args = [], extraEnv = {} }) {
  return spawnSync(
    "bash",
    ["-ec", `source "$LIB" && run_with_herdr_release "$PANE" "$STUB" ${args.map((a) => JSON.stringify(a)).join(" ")}`],
    {
      encoding: "utf8",
      cwd: dir,
      env: {
        ...process.env,
        LIB,
        PANE: "pane-42",
        STUB: stub,
        PATH: `${join(dir, "bin-stub")}:${process.env.PATH}`,
        HERDR_LOG: join(dir, "herdr.log"),
        ...extraEnv,
      },
    },
  );
}

export function releaseCalls(dir) {
  const log = join(dir, "herdr.log");
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : [];
}

export const exitStub = (dir, code) => {
  const p = join(dir, `exit-${code}.sh`);
  writeFileSync(p, `#!/usr/bin/env bash\nexit ${code}\n`);
  chmodSync(p, 0o755);
  return p;
};
