# ADR-0039: the report's summary never advertises an artifact that was not written

**Status:** Accepted · 2026-11-08 · **ingest amended by #512: the traced run's `coverage/bashcov-lcov.info` is ingested beside the V8 lcov in the same `coverage add` call — the measured basis now covers shell files, and `bin/report.sh` owns `repowise init --no-editor-setup` when `.repowise/config.yaml` is absent; the marker rule below stands unchanged** · lands the report's `coverage` step, the existence-checked artifact list and the basis-keyed code-health verdict marker · resolves #478 (epic #475) · extends ADR-0038 (the basis line) · relates ADR-0016 (rationale lives here, not in code)

## Context

The 6965960 report run's `SUMMARY.md` printed an unqualified `- **PASS** \`code health\`` while 240 of that report's findings rested on coverage that was never produced: the suite failed, and `test/lib/bashcov.sh` exits before writing its table when it captured nothing, so `coverage/summary.txt` did not exist — yet the artifact list still advertised "`coverage/` — per-file coverage tree (summary.txt is the table)" because the line tested only that the directory existed. A reader following the summary hit a missing file, and nothing in the step list said coverage was absent. The health gate's coverage-independence is deliberate (its footer states git history, coverage and file scores never decide it) — the defect is confined to what the summary claims its artifacts and inputs were.

## Decision

1. **The step list carries a `coverage` entry beside the test step, with the bash tracer's real state:** *measured* (the table exists, with its covered-line total — `measured · TOTAL 3/4 75.0%`), *empty* (the tree exists but the tracer wrote no table — the suite exited before it was written, or the tracer captured nothing), or *absent* (no tree at all — the tests step was skipped). The entry is a SKIP in the absent/empty states: the run's verdict already carries the suite's failure, and a second FAIL would change the exit contract of a run whose only defect is a missing table.
2. **The artifact list names only what exists.** The `coverage/` line is built from the files actually present (`summary.txt`, `js-lcov.info`); anything missing is stated as `not produced: <what>` instead of described as if written. The per-file loop already tested `[ -f ]` for every named file — the directory line was the one unchecked claim.
3. **A coverage-dependent verdict says so on its own line.** When the health scores' coverage basis is *estimated*, the `code health` step line carries the marker — `estimated: no coverage input` or `estimated: the coverage capture was not ingested` — instead of an unqualified PASS. The findings are kept; the label says what they are. The marker keys off the **ingested basis** (`REPORT_BASIS`, ADR-0038), not the bash table, because the marker reports what repowise actually consumed — at this ADR's landing that was only `coverage/js-lcov.info`, so a run whose V8 capture was ingested had a measured input for the `.mjs` findings even when the bash table was missing, and since #512 a traced run's ingest carries both lcov files (shell measured too); the `coverage` step and the artifact line still flag the bash side independently.

## Why the alternatives lose

- **Keying the health marker off the bash trace tree.** It would label a measured-input verdict as estimated — the V8 capture survives a failing suite (node writes it at exit) — and stay silent about the actual dependency: the lcov the health step ingests. The bash table and the health input are different artifacts; only the latter decides the marker.
- **Failing the run when the bash table is missing.** The suite's own failure already fails the run; a tracer that captured nothing (bash < 4.2) must stay a loud skip (the mirror's rule, ADR-0033), not turn a green run red.
- **Dropping the `coverage/` artifact line when the table is missing.** The tree (trace logs, shim, tracerc) does exist; silence would send a reader to `ls` — the exact thing the step entry exists to prevent. The line stays and says what is not there.

## Consequences

- A green run's verdict count changes (six steps, not five); the report fixtures pin the new counts.
- The marker's case split is coupled to `report_coverage_basis`'s four strings; the catch-all defaults to the estimated marker, so an unrecognized basis errs toward the honest label, never the unqualified PASS.
- `coverage-summary.txt` continues to be copied only when the table exists; the artifact loop's `[ -f ]` test was already honest about it.

## Applied today

- `bin/report.sh` — `report_step_coverage` (measured/empty/absent, beside the test step); the `coverage/` artifact line built from present files with `not produced:` clauses; the code-health pass branch keyed on `REPORT_BASIS`.
- `test/report.test.mjs` — the fixture's tracer populates `coverage/lines` beside the table and can omit both (`table: false`, the real tracer's exit-before-table shape); the failing/no-table/no-capture and failing/no-table/measured-capture shapes are pinned end-to-end, and the estimated-basis tests pin the marker on the verdict line.
- `GLOSSARY.md` — the `coverage basis` entry names the summary-level provenance: the step entry, the artifact rule and the verdict marker.
