# ADR-0040: the report runs untraced by default; the bash line table rides `--trace`

**Status:** Accepted · 2026-11-09 · **ingest amended by #512: the traced run's bash lcov is ingested beside the V8 lcov (one `coverage add` call, the report owns index init), so `--trace` now measures shell for the health basis too — the untraced default and the two-tier invocation here stand unchanged** · **argv amended by #649: the suite command's trailing `-- --test-reporter=tap` is gone — scripts/test-parallel.mjs already hardcodes the TAP reporter in every shard, and the forwarded duplicate made node refuse (ERR_INVALID_ARG_VALUE) before a test loaded; the two-tier shape and the untraced default here stand unchanged** · supersedes ADR-0038's tracing default (the V8 half stands unchanged) · lands `bin/report.sh --trace`, the report's untraced default and the report fixtures' two-tier pins · resolves #506 (epic #475) · relates ADR-0038 (V8 coverage with child attribution), ADR-0039 (the summary never advertises an unwritten artifact), ADR-0016 (rationale lives here, not in code)

## Context

A report run takes ~8 minutes on the macOS host; the suite itself takes one. The measurement that reframes the question:

| where | invocation | wall clock |
|---|---|---|
| Linux dev box, 1725 tests | `npm test` | 49 s |
| Linux dev box, same suite | under `test/lib/bashcov.sh` | 52 s |
| macOS CI runner (`macos.yml` run 42370004150, "Offline suite" step) | `npm test -- --test-reporter=tap` | 60 s |
| macOS host, five `.scratch/reports/*/tests.log` | `bin/report.sh --only tests` (traced) | 266 s – 476 s |

The excess is not the suite and not serialization (`node --test` already runs its files concurrently). It is the bash tracer: `test/lib/bashcov.sh` wraps the suite in a `BASH_ENV` xtrace rc plus a PATH shim so that every bash the suite spawns is traced — a full run starts ~2,200 traced bash processes (~7,300 shim invocations) and writes ~677k xtrace lines, and those same spawns cost ~7 s of this box's 52 s. The cost tracks **bash process count**, not test count: `test/interactiveslice.test.mjs` alone is 232–438 s in every host report (its #374 directory-drift case: 117 s there, 56 ms here) and `test/dockerfetch.test.mjs` ~260 s since #497. On this Linux box the same traced run costs 55 s — the tracer's overhead is real everywhere, but only the Mac's makes the report unusable as an every-run default.

What the traced run uniquely buys is `coverage/summary.txt`, the bash line-coverage table over `bin/`. bashcov's own header already scopes its value: "the per-module answers are the coverage map (test/libcoveragemap.test.mjs), not this table." The health report — the artifact downstream consumers ingest — reads only the V8/JS capture, which rides every suite run regardless (ADR-0038's decision 1): `NODE_V8_COVERAGE` is inherited by spawned children, so the JS measurement never needed the bash wrapper.

## Decision

1. **Two-tier report run: untraced by default, `--trace` on request.** A default `bin/report.sh` keeps the suite verdict and the measured V8/JS coverage and invokes the suite directly — `NODE_V8_COVERAGE="$OUT/coverage/v8" "$npm" test -- --test-reporter=tap` — so neither `BASH_ENV` nor the shim PATH enters the suite: no trace tree, no `coverage/shim`, no `coverage/tracerc`, and one suite-length of wall clock instead of the traced run's minutes. `--trace` (long form only, matching `--only`/`--out`) reproduces today's invocation byte for byte — the bashcov wrapper around the same suite command, the same exit-code mapping (0 pass / 3 skip-as-no-capture / other fail), the same `coverage-summary.txt` copy when the table exists.
2. **The `coverage` step names the new state distinctly.** Beyond ADR-0039's *measured* / *empty* / *absent* there is *not requested*: `SKIP coverage — the bash line tracer was not requested (pass --trace) — js-coverage is unaffected`. A reader of an untraced run must never see the bash-4.2 "captured nothing" reason — the run never tried, and that reason exists only where a tracer ran.
3. **The artifact list stays honest (ADR-0039).** Untraced, the `coverage/` line says `not produced: summary.txt (the bash table — pass --trace to measure it)` and `coverage-summary.txt` is neither copied nor advertised; the measured JS side (`js-lcov.info`, `js-coverage-summary.txt`) is untouched, so the health basis stays *measured* on the same run. The expensive table is the only thing given up.
4. **V8 coverage still rides every run; only bashcov's default moves behind the flag.** ADR-0038's choice to run both tracers on one suite run remains exactly true under `--trace`; what changes is that the run must ask. `--trace` with a selection that runs no tests (`--only health`) is accepted and is a documented no-op — the flag parses like every other, and nothing traces because nothing runs.

## Why the alternatives lose

- **Keeping the traced default and making the suite faster.** The excess tracks bash process count, not test count; no suite-side work removes 2,200 traced bash spawns from a wrapper whose job is to trace them. Tracer batching (the shim's double spawn) and #491-style suite work are real but orthogonal — and out of scope here.
- **Gating the expensive tests behind opt-in instead.** That changes what the suite verifies to speed up a wrapper. The report should pay for what it asks for, not the suite for what the report runs.
- **Dropping the bash table entirely.** It is the only line-level signal over `bin/*.sh` — the JS census does not cover bash — and #194's coverage map work was built against it. It stays, one flag away, for the runs that ask the bash question.
- **A second, separate suite run for the table.** Two runs double the suite cost and fork the evidence; the flag keeps one run whose shape is today's run.

## Consequences

- A default report's verdict counts are unchanged in shape (six steps when tests and health both run); the `coverage` entry becomes a SKIP with the *not requested* wording on every untraced run that executes tests.
- The untraced exit-3 case is a suite failure (the suite exited 3), not "the tracer captured nothing" — that skip reason is reachable only under `--trace`. Symmetrically, a missing `REPORT_BASHCOV` script skips `tests` only on a traced run; an untraced run never looks for a tracer.
- The host's 8-minute confirmation is the maintainer's next report run on the Mac — the figure's band (266–476 s) is quoted here as evidence, not re-measured by the landing session, which can only produce the Linux numbers (49 s untraced, 55 s traced).
- `REPORT_BASHCOV` and the bashcov contract are unchanged; `test/libcoveragemap.test.mjs` remains the per-module answers for `bin/` regardless of tier.

## Applied today

- `bin/report.sh` — `--trace` parse (long form; value-taking forms refuse at exit 2 with `--trace takes no value`), the untraced direct suite invocation in `report_suite_run`, the *not requested* coverage state, the untraced artifact clause, and the usage block naming the trade.
- `test/report.test.mjs` — the two-tier pins: a default run never invokes the tracer stub and keeps `js coverage` PASS with a measured basis; `--trace` holds the traced contract (invocation shape, measured table, copied summary); an untraced failing suite still FAILs with TAP counts and a measured capture; `--only health --trace` is a no-op; the bad-argument refusal covers the flag's malformed uses. The V8-emission fixture moved from the tracer stub into the npm stub — the truthfully shaped source of a V8 capture now that the suite runs without the wrapper.
- ADR-0038 — status line carries the supersession pointer; the `coverage basis` glossary entry and the README's report table name the fourth state and the default.
