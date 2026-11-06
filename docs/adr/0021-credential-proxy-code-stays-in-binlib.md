# The credential-proxy code stays in bin/lib and the provisioned runner files — no /credential-proxy folder

**Status:** Accepted · 2026-11-05 · issue #336 (amends its plan item 3) · written the day the first live proxy-mode sandbox validated the substrate (#343 carries that finding) · **the location ruling is superseded by ADR-0024** (service folders, one service at a time); the gates-stay-in-`bin/lib` and provisioned-seam rulings stand

#336's build plan recorded an owner decision: "all or nearly all of the feature lives in a `/credential-proxy` folder at the repo root … host integration points stay thin and call into the folder … it gets a short ADR amendment when the folder lands." Stage 1 landed (#328, #334, #337) without the folder: the lifecycle lives in the provisioned `.sandcastle/proxylifecycle.mjs` (plus `forwards.mjs`), the launch gates in `bin/lib/envcheck.sh` / `keygate.sh` / `launcherlib.sh`, the migration in `bin/migrate-proxy-stage1.sh`, the tests in `test/`. This ADR records that the folder is deliberately not built and amends the plan instead of the tree.

## Considered options

- **Build the folder now** — move the lifecycle and gates under `/credential-proxy` with thin call-ins. Rejected: pure churn. The property item 3 wanted — the service testable separately, a clean domain boundary, host integration staying thin — already holds: the runners import one module (`startProxyLifecycle`), the launchers call one gate file (`launcherlib.sh` → `envcheck.sh`), and the offline suite (`test/proxylifecycle.test.mjs`) already drives the lifecycle end to end. A move would rewrite provisioned-file paths and re-run every #334/#337 evidence probe for zero behavioral change.
- **Leave the plan untouched** — rejected: the master would promise a folder forever, and a future reader would restructure the tree to satisfy stale plan text. Amending the plan is the cheaper honest fix.

## Consequences

- #336 plan item 3's evidence is this ADR plus the amendment comment on the master; the folder never lands, and the "lives in /credential-proxy" wording in the master body is historical record.
- The domain boundary remains the provisioned seam: proxy lifecycle = `.sandcastle/proxylifecycle.mjs`, launch gates = `bin/lib/`, tests = `test/`. A future restructuring re-opens this decision through a new ADR, not a plan edit.
