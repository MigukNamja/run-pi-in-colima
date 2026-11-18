import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function laggedTailStub(dir, lag = "0.3", lagF = "6") {
  const real = spawnSync("bash", ["-c", "command -v tail"], { encoding: "utf8" }).stdout.trim();
  assert.ok(real, "the delegation target (the unstubbed PATH's tail) must resolve");
  const stubDir = join(dir, "lagtail");
  mkdirSync(stubDir);
  writeFileSync(join(stubDir, "tail"), [
    "#!/usr/bin/env sh",
    `real=${JSON.stringify(real)}`,
    `lag=${JSON.stringify(lag)}`,
    `lagF=${JSON.stringify(lagF)}`,
    "prev=",
    "file=",
    "off=",
    "dd=0",
    "for a in \"$@\"; do",
    '  if [ "$dd" = "1" ] && [ -z "$file" ]; then file=$a; fi',
    '  if [ "$prev" = "-c" ]; then off=$a; fi',
    '  if [ "$a" = "--" ]; then dd=1; fi',
    '  prev=$a',
    "done",
    '[ -n "$off" ] || off=1',
    'case " $* " in',
    '  *" -F "*)',
    '    while :; do',
    '      if [ -f "$file" ]; then',
    '        sz=$(wc -c 2>/dev/null <"$file") || sz=0',
    '        if [ "$sz" -gt "$((off - 1))" ]; then',
    '          "$real" tail -c +"$off" -- "$file" 2>/dev/null',
    '          off=$((sz + 1))',
    '        fi',
    '      fi',
    '      sleep "$lagF"',
    '    done',
    '    ;;',
    "  *)",
    '    sleep "$lag"',
    '    exec "$real" "$@"',
    "    ;;",
    "esac",
    "",
  ].join("\n"), { mode: 0o755 });
  return stubDir;
}

/**
 * Seam: BSD/macOS `wc` right-aligns its count in a fixed-width field and prints
 * it that way even for a stdin redirect ("    1543"), where GNU wc prints
 * "1543". The follower's growth check reads that size as a string, so this shim
 * reproduces a BSD host on Linux: every numeric field is padded to width 8,
 * exactly as the three macOS samples do. Verified against macOS output widths,
 * and it changes nothing else about the run.
 */
export function paddedWcStub(dir) {
  const real = spawnSync("bash", ["-c", "command -v wc"], { encoding: "utf8" }).stdout.trim();
  assert.ok(real, "the delegation target (the unstubbed PATH's wc) must resolve");
  const stubDir = join(dir, "padwc");
  mkdirSync(stubDir);
  writeFileSync(join(stubDir, "wc"), `#!/usr/bin/env sh
real=${real}
"$real" "$@" | awk '{ for (i = 1; i <= NF; i++) { if ($i ~ /^[0-9]+$/) printf "%8d", $i; else if (i == 1) printf "%s", $i; else printf " %s", $i } print "" }'
`, { mode: 0o755 });
  return stubDir;
}

/**
 * Seam: #322 — a warn-but-exit-0 awk (gawk on the mawk-style flush flag) must
 * never be handed the flag: the source-time probe adopts it only when the
 * probe is silent AND exits 0. The stub delegates to the real awk resolved on
 * the unstubbed PATH (absolute — no recursion) and reproduces the exact CI
 * warning. These tests assert the SILENCE contract ONLY — never drain timing
 * or flush latency: on a flag-rejecting host the delegation target may hold
 * pipe output (the mawk failure mode), and conflating the classes makes the
 * test host-fragile.
 */
export function awkWarnStub(dir) {
  const real = spawnSync("bash", ["-c", "command -v awk"], { encoding: "utf8" }).stdout.trim();
  assert.ok(real, "the delegation target (the unstubbed PATH's awk) must resolve");
  const stubDir = join(dir, "stubbin");
  mkdirSync(stubDir);
  writeFileSync(join(stubDir, "awk"), [
    "#!/usr/bin/env bash",
    `real=${JSON.stringify(real)}`,
    "pending=\"\"",
    "noise=0",
    "args=()",
    "for a in \"$@\"; do",
    "  if [[ -n $pending ]]; then",
    "    if [[ \"$a\" == \"interactive\" ]]; then noise=1; pending=\"\"; continue; fi",
    "    args+=(\"$pending\")",
    "    pending=\"\"",
    "  fi",
    "  if [[ \"$a\" == \"-W\" ]]; then pending=\"-W\"; continue; fi",
    "  args+=(\"$a\")",
    "done",
    "[[ -n $pending ]] && args+=(\"$pending\")",
    "if [[ $noise -eq 1 ]]; then",
    "  cat >&2 <<'EOF'",
    "awk: option `-W interactive' unrecognized, ignored",
    "EOF",
    "fi",
    "exec \"$real\" \"${args[@]}\"",
    "",
  ].join("\n"), { mode: 0o755 });
  return stubDir;
}
