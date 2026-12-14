import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dirname, "..");
export const TOOL = resolve(ROOT, "harness", "lib", "bashcov.sh");
export const SELECT = resolve(ROOT, "harness", "lib", "bashcov-select.sh");
export const SAMPLE = resolve(ROOT, "bin", "lib", "errtrap.sh");
export const DOCTOR = resolve(ROOT, "bin", "afk-doctor.sh");

function bashVersionAtLeast42(version) {
  const [major, minor] = version.split(".").map(Number);
  return major > 4 || (major === 4 && minor >= 2);
}

function tracedCandidate(line) {
  const [candidate, version] = line.split(" ");
  if (!candidate || !version || version === "FAIL") return null;
  return bashVersionAtLeast42(version) ? candidate : null;
}

function resolveBash() {
  const candidates = [process.env.BASHCOV_BASH, "/opt/homebrew/bin/bash", "/usr/local/bin/bash", "bash"].filter(Boolean);
  const probe = spawnSync(
    "bash",
    [
      "-c",
      'for c in "$@"; do case "$c" in */*) [ -e "$c" ] || continue;; esac; v="$($c -c \'printf %s "${BASH_VERSINFO[0]}.${BASH_VERSINFO[1]}"\' 2>/dev/null)" || { printf "%s FAIL\\n" "$c"; continue; }; printf "%s %s\\n" "$c" "$v"; done',
      "bashcov-probe",
      ...candidates,
    ],
    { encoding: "utf8" },
  );
  if (probe.status !== 0) return null;
  for (const line of probe.stdout.split("\n")) {
    const found = tracedCandidate(line);
    if (found) return found;
  }
  return null;
}

export const BASH = resolveBash();
export const BASH_RUNNER = BASH ?? "bash";
export const TRACED = BASH && BASH.includes("/")
  ? { PATH: `${dirname(BASH)}:${process.env.PATH ?? ""}` }
  : {};
export const NO_TRACER = BASH
  ? {}
  : { skip: "bashcov needs bash >= 4.2 (BASH_XTRACEFD); this host's bash is older and no 4.2+ bash was found — CI covers the tracer on bash 5" };

export function runBashcov(outDir, cmd, { status = 0 } = {}) {
  const r = spawnSync(BASH_RUNNER, [TOOL, "--out", outDir, "--", ...cmd], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env, ...TRACED },
  });
  assert.equal(r.status, status, `bashcov must exit ${status}; stderr: ${r.stderr}`);
  return r;
}

export function parseLcovRecord(rec) {
  const rel = rec.match(/^SF:(.+)$/m)[1];
  const da = [...rec.matchAll(/^DA:(\d+),(\d+)$/gm)];
  return {
    rel,
    da,
    lf: Number(rec.match(/^LF:(\d+)$/m)[1]),
    lh: Number(rec.match(/^LH:(\d+)$/m)[1]),
    hitLines: da.filter((m) => m[2] === "1").map((m) => Number(m[1])),
  };
}

export function lineSet(out, rel) {
  return new Set(
    readFileSync(join(out, "lines", `${rel.replaceAll("/", "_")}.lines`), "utf8")
      .split("\n").filter(Boolean).map(Number),
  );
}
