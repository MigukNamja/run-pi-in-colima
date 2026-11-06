# ADR-0023: AFK doctor — a fail-closed, pin-file state machine for the silent-stall problem

**Status:** Accepted · 2026-11-05 · issue #355

The AFK queue's worst failure mode is not a loud crash; it is the stall nobody
sees. Every existing guard (preflight, single-flight lock, end-of-run sync)
runs *inside* a launch — but the launch itself is scheduled by launchd or cron
on the host, and that layer has no check: a paused scheduler (stale plist,
commented crontab line, drifted `.env`, dead docker daemon) means the AFK run
simply never happens, silently. The AGENTS.md host-tree incident class and the
#187 shape both ended in a tree the *next* run could not merge into — visible
only when a human eventually looked.

## Decision 1: one entry point, three verdicts, exactly one stdout line

`bin/afk-doctor.sh check` (default) is the host-side state machine. It prints
exactly one stdout line and exits with a three-valued verdict:

- `AFK queue OK — <kind:target> · preflight passes | last log <age>` → exit 0.
- `AFK QUEUE DOWN — <reason> | last log <age>` → exit 1: the scheduler is
  demonstrably not going to fire (nothing wired, paused, stale pin, ambiguous
  multi-scheduler). The reason line always names the exact repair command.
- `AFK QUEUE BLOCKED — <reason> | last log <age>` → exit 1: the scheduler
  would fire but the launch would refuse (probe refused, probe missing, probe
  timed out). Same naming discipline.

The one-line contract is what makes the verdict paste-able by a human and
render-able by a zsh prompt hook without parsing. Exit 2 is reserved for
scope refusal (a machine with no launchctl and no crontab is not an AFK
host — DOWN would be a lie) and usage errors. The state machine is
fail-closed: every unknown or unparsable input (pin file with an unknown key,
malformed line, kind/field mismatch) degrades to DOWN with a remedy, never to
an optimistic OK and never to a crash.

## Decision 2: the probe is the launcher's own preflight, never a reimplementation

The doctor's "would a launch actually pass?" check is
`bin/afk.sh --preflight` — the same `launcher_preflight` the real launch runs,
exercised through the launcher itself. The launchers grow a `--preflight`
argument (spec-gated in `launcher_parse_args`): it runs the launch path's own
preflight in place and exits 0 before any side effect (no image build, no
afklock, no run log, no pi-state write). Reimplementing the checks in the
doctor would be a second copy of the launch contract, doomed to drift; the
probe arm exists so the doctor asks the launcher instead. The flag combines
with nothing — any other argument refuses with the combine contract, so a
scripted `afk.sh --preflight --rebuild` can never become a half-launch.

## Decision 3: the pin file is authoritative, discovery is the cross-check

The host may legitimately have several AFK-looking schedulers; "which one is
the real queue" is a human decision, recorded once by `bin/afk-doctor.sh
wire` in `.sandcastle/afk-scheduler.pin` (0600, `KEY=VALUE`, never sourced —
parsed, so no value can execute). Once pinned, the pin decides presence: a
pinned-and-loaded scheduler is OK even if discovery sees nothing else; a
stale pin (target not loaded/absent while discovery sees a *different* loaded
scheduler) is DOWN with both names and the re-wire remedy — never a false OK,
never a silent guess. With no pin, discovery works only when exactly one
candidate exists; two or more loaded schedulers refuse to guess (DOWN, naming
all of them).

## Decision 4: OK-only TTL cache, DOWN/BLOCKED always fresh

A zsh `precmd` hook runs the doctor on every prompt; a 5s probe per prompt is
unacceptable. OK verdicts cache one line (`.sandcastle/logs/afk-doctor.line`,
atomic tmp+mv, `state/ts/line`) for `AFK_DOCTOR_TTL_SECONDS` (default 600, 0 =
re-evaluate every run) and are served verbatim — the *same* evidence a human
pasted on the ticket, never regenerated. DOWN and BLOCKED are never cached
(the repair must be visible the moment it lands). An unreadable cache is
re-evaluated, never served.

## Decision 5: host-only scope, bounded work, bash 3.2

The doctor runs on the host with no sandbox assumptions: it needs launchctl
or crontab to exist at all (else the host-only exit), it never sources
envcheck/launcherlib, and every external probe (the launcher preflight, the
log scans) is bounded — the probe under `AFK_DOCTOR_PROBE_TIMEOUT` (default
5s; a timeout is BLOCKED, not a hang, and the doctor still returns), the
refusal detail truncated. bash 3.2-compatible, standalone, not part of the
shipped sandbox manifest — it is a host tool that happens to live in `bin/`.

## Decision 6: wire is a wizard, not config

`wire` discovers candidates, asks which one (single candidate auto-selects),
writes the pin, optionally appends the `# afk-doctor #355`-marked `precmd`
hook block to `~/.zshrc` (backup first, `wire --unwire` removes the block
exactly), and prints a paste-ready evidence runbook — including a
`ZZPROBE_CANARY` drift step that makes the operator *see* a BLOCKED verdict
before they trust an OK. Wire refuses nothing-to-wire, survives EOF without
hanging, and never writes anything when declined.

## Consequences

- The launchers' arg grammar grows `probe`; the rendered launchers, goldens,
  and the #168 refusal-shape freeze were re-blessed (population 76 → 78, the
  two combine-refusal dies).
- The doctor is tracer-blind (#317) in the coverage map and graph-scanned as
  its own module (no source lines into lib modules, cycles zero-tolerance).
- The pin file and the cache line are gitignored machine-local state;
  `.sandcastle/.gitignore` carries the entries.
- The doctor's DOWN remedies quote repair commands (`launchctl bootstrap
  gui/$(id -u) <plist>`, `crontab -e`, `bin/afk-doctor.sh wire`) — the
  human's next step is always in the line they already have.
- Residual: the doctor can only see mechanisms it knows (launchd plists and
  crontab lines referencing `bin/afk.sh`). A scheduler wired through some
  future mechanism is DOWN "no AFK scheduler found" — a named false-negative
  with the wire remedy, not a silent one.

## Related

- ADR-0014 (the boundary's own refusal machinery — the doctor covers the
  layer *before* a launch exists), ADR-0020 (credential custody — the probe
  validates the same store posture), ADR-0010 (pin-adjacent render contract —
  untouched; the pin is host state, never an image input).
