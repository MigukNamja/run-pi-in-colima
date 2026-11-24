LOOSE_EXTENSIONS=(
  # fork-less (#184): the installer now PROVISIONS the fork into
  # .sandcastle/.pi/extensions/ from its own checkout when the repo has none
  # (bin/lib/slice/interactiveslice.sh §2c-bis) — still never host-mirrored, an
  # existing fork never clobbered, a stock copy still refused, a drift from
  # the installer's copy warned.
  # skill-tool.ts is DELIBERATELY ABSENT for the same reason class (#185, the
  # #184 pattern): it is repo-owned and provisioned from the installer's own
  # checkout when the repo has none (bin/lib/slice/interactiveslice.sh §2c-ter) —
  # the repo copy is the source of truth, so a host mirror would silently
  # overwrite repo edits. Severity is softer than the fork's: a missing shim
  # merely degrades the ported skills to read-fallbacks. prompt-history.ts
  # and subagent/ are likewise absent — repo-owned, per §2c-quater (#374).
)
