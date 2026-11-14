# reachability fixtures

Captured from **repowise 0.60.1** (analyzer_version 44, the version ADR-0032
pins) on the throwaway case branch `scratch/646-cases`, then trimmed to the
rows this suite drives. Both fixtures are real tool output; the trims are the
only edits.

## `change-check-0.60.1.json`

Command (run 2025-11-14, revspec `74e6d64...2dc63c7` — the "worsened" case,
where the change gate fails on a `complex_method` finding):

    repowise health check 74e6d64...2dc63c7 --format json

Trim: `skipped` and `files` dropped (bulk, unused here); `gate` kept down to
`verdict`/`failing_count`/`warning_count`. The point the fixture pins: the
change gate's `findings_basis` is "Structure only" and its findings carry
`complex_method`, never `untested_complexity` — the answer the reachability
step records.

## `recompute-0.60.1.json`

Command (run 2025-11-14, working-tree analysis over the full repo):

    repowise health --recompute --scope production --format json

Trim: from 679 `metrics` rows and 1811 `findings`, kept the two
`untested_complexity` rows this suite drives — `vito/back-end/src/cockpit.mjs`
`projectRun` (tier `reached`, CRAP 31.6, estimated) and `bin/afk-doctor.sh`
`afkdoctor_pin_scan` (tier `none`, CRAP 42.0, estimated) — plus those two
files' `metrics` rows (`line_coverage_pct: null`, no capture in store).
`kpis` and `queue_counts` dropped. A `measured`-basis finding never surfaced
through this command in any capture; the stub exercises that wording.
