import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

export const ROOT = resolve(import.meta.dirname, "..", "..");
export const AFK_SH = resolve(ROOT, "bin", "afk.sh");
export const AFKSYNC = resolve(ROOT, "bin", "lib", "afksync.sh");
export const AFKREPORT = resolve(ROOT, "bin", "lib", "afkreport.sh");
export const AWKLOG = resolve(ROOT, "bin", "lib", "afklog.awk");
export const AFKMARK = resolve(ROOT, "bin", "lib", "afkmark.mjs");
export const AFKLOGROTATE = resolve(ROOT, "bin", "lib", "afklogrotate.sh");
export const AFKPOSTRUN = resolve(ROOT, "bin", "lib", "afkpostrun.sh");

export const BRANCH = `sandcastle/20261022-220000-afe${process.pid}`;
export const LOGPATH = `.sandcastle/logs/${BRANCH.replace(/[/\\:*?"<>|]/g, "-")}.log`;
export const WALL =
  `SyncError: Merge of '${BRANCH}' onto 'main' failed. The temporary branch '${BRANCH}' has been preserved. To retry: git merge ${BRANCH}, then clean up: git branch -D ${BRANCH}\n`;

export const STUB_NPX = [
  "#!/usr/bin/env bash",
  "mkdir -p .sandcastle/logs",
  "{",
  '  printf \'%s\\n\' "--- Run started: 2026-10-22T22:00:00.000Z"',
  '  printf \'%s\\n\' "Sandcastle Run"',
  '  printf \'%s\\n\' "  Agent: pi"',
  '  printf \'%s\\n\' "Setting up sandbox done (0.2s)"',
  '  printf \'%s\\n\' "Expanding shell expressions …"',
  '  printf \'%s\\n\' "Agent started"',
  '  printf \'%s\\n\' "AFK▶ #186 live banners reach the human log"',
  '  printf \'%s\\n\' "Iteration 1/3"',
  '  printf \'%s\\n\' "prose paragraph — the firehose must stay out of afk.log"',
  '  printf \'%s\\n\' "AFK✔ #186 closed"',
  '  printf \'%s\\n\' "Agent signaled completion after 1 iteration(s)."',
  '} >> "' + LOGPATH + '"',
  "# the pair is printed only once the log exists — the real runner's hint",
  "# names a file its logging setup has already created",
  'if [[ -z "${AFKLIVE_NO_PAIR:-}" ]]; then',
  '  printf \'%s\\n\' "[Agent] Started on branch ' + BRANCH + '"',
  '  printf \'%s\\n\' "  tail -f ' + LOGPATH + '"',
  "fi",
  'printf \'%s\\n\' "STUB-SLEEPING"   # liveness marker: the run is in flight from here',
  'if [[ -n "${AFKLIVE_PAIR_DELAY:-}" ]]; then',
  '  sleep "${AFKLIVE_PAIR_DELAY}"   # an explicit delay keeps the run in flight for the in-flight timing tests',
  'else',
  '  if [[ -z "${AFKLIVE_NO_PAIR:-}" ]]; then',
  '    for _ in $(seq 1 200); do   # no explicit delay: exit once the follower has rendered the pick — evidence, not a hope-margin',
  '      [[ -f .sandcastle/logs/afk.log ]] && grep -q "▶ ISSUE #186" .sandcastle/logs/afk.log 2>/dev/null && break',
  '      sleep 0.05',
  '    done',
  '  fi',
  'fi',
  'if [[ -n "${AFKLIVE_LATE:-}" ]]; then',
  "  {",
  '    printf \'%s\\n\' "Iteration 2/3"',
  '    printf \'%s\\n\' "AFK▶ #187 late banners still arrive live"',
  '    printf \'%s\\n\' "Agent signaled completion after 2 iteration(s)."',
  '  } >> "' + LOGPATH + '"',
  "fi",
  "# #266: the fused-record shape — the pick and its close land WITHOUT any",
  "# terminating newline, growing one unterminated line for the whole working",
  "# phase (the runner's file logger appends streamed prose raw). The pick is",
  "# written after the pair, mid-flight; the close is fused into the pick's",
  "# line after another sleep. A tail that waits for the newline shows nothing",
  "# until end of turn — the stall this pins.",
  'if [[ -n "${AFKLIVE_FUSED:-}" ]]; then',
  "  {",
  "    printf '%s' \"AFK▶ #188 fused-marker banner lands live without any newline\"",
  '    sleep "${AFKLIVE_FUSED_DELAY:-3}"',
  "    printf '%s' \" — prose continues and then AFK✔ #188 closed\"",
  "    sleep 0.4   # the close sits unterminated for a full tail cycle — the stall this pins",
  "    printf '%s\\n' \"\"",
  '    printf \'%s\\n\' "Iteration 2/3"',
  '    printf \'%s\\n\' "Agent signaled completion after 2 iteration(s)."',
  "  } >> \"" + LOGPATH + "\"",
  "  sleep 0.6   # a real run keeps working after its completion line — the tail gets a read window before the R4 kill",
  "fi",
  'if [[ -n "${AFKLIVE_WALL:-}" ]]; then printf \'%s\' "$AFKLIVE_WALL" >&2; fi',
  'exit "${AFKLIVE_EXIT:-0}"',
  "",
].join("\n");

export const hasBin = (bin) => {
  assert(bin?.length > 0, `hasBin probed for ${JSON.stringify(bin)} on this host's PATH, and the probe is \`command -v <name>\` — an empty name resolves the shell's own status and every feature gate opens on a binary that was never checked`);
  const status = spawnSync("sh", ["-c", `command -v ${bin} >/dev/null 2>&1`]).status;
  assert(status === 0 || status === 1, `hasBin read exit status ${JSON.stringify(status)} for ${JSON.stringify(bin)}, and command -v answers 0 for a binary and 1 for a missing one — anything else is the shell itself failing, and the gate would close on a host fault rather than on a tool the host does not have`);
  return status === 0;
};
export const HAS_SETSID = hasBin("setsid");
export const HAS_PERL = hasBin("perl");
assert.ok(
  HAS_SETSID || HAS_PERL,
  "the fixture needs a process-group launcher: setsid (util-linux) or perl — macOS ships neither util-linux nor setsid, so perl is the portable choice",
);
export const PERL_SETPGRP = "perl -e 'setpgrp(0,0); exec @ARGV'";
export const DEFAULT_GROUP_LAUNCH = HAS_SETSID ? "setsid" : PERL_SETPGRP;
export const groupLaunch = () => {
  const cmd = process.env.AFKLIVE_GROUP_LAUNCH ?? DEFAULT_GROUP_LAUNCH;
  assert(typeof cmd === "string" && cmd.length > 0, `groupLaunch chose ${JSON.stringify(cmd)} to put the run in its own process group, and an empty choice launches nothing — the fixture never starts and every banner assertion reports a log the run never wrote`);
  assert(typeof process.env.AFKLIVE_GROUP_LAUNCH !== "string" || process.env.AFKLIVE_GROUP_LAUNCH.length > 0, `groupLaunch read ${JSON.stringify(process.env.AFKLIVE_GROUP_LAUNCH)} out of AFKLIVE_GROUP_LAUNCH, and ?? only falls back on undefined — an empty override is kept, the run launches with no command and the suite waits on a log nothing is writing`);
  return cmd;
};
