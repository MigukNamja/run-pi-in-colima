# GLOSSARY

Canonical vocabulary for the single-provisioning sandbox install. Source: wayfinder map [#1](docs/specs/install-refactor.md), amended by #24.

**single provisioning** — One `bin/init-repo.sh` run writes both slices (interactive + AFK) and both launchers, and builds both images (unless `--skip-build`). The interactive/AFK differentiation does not exist at install time; the mode choice is run-time only (#24, ADR-0001 amendment).

**interactive slice** — The installer-authored part of a provisioning, used at run time via the TUI launcher (`bin/tui.sh` → `tui.mts`): a human drives pi inside the container. Full QoL image: gh, extensions, context files, fd/rg/uv.

**AFK slice** — The stock-init part of a provisioning, used at run time via the headless launcher (`bin/afk.sh` → stock `main.mts` loop): unattended runs, stock `github-issues` tracker, parameterized stock `main.mts` (`maxIterations: 20`, `merge-to-head`). Minimal image.

**interactive image** — The Docker image built from `.sandcastle/Dockerfile`, tagged `sandcastle:<repo>`. Contains pi, gh, the 7 npm extensions, loose extensions, context files, `models.json`, `advisor.json`, fd/rg/uv.

**AFK image** — The Docker image built from `.sandcastle/Dockerfile.afk`, tagged `sandcastle:<repo>-afk`. Contains pi, the stock gh snippet, and `models.json` — nothing else.

**scaffold** — The `.sandcastle/` directory an installer run provisions: slice files (interactive-authored vs stock-init, owned per spec §5), shared files (`models.json`, `.env`, `.env.example`, `.gitignore`), and both Dockerfiles. Both slices coexist in one scaffold, written by one installer run.

**secret-shape matcher** — The `bin/lib/secretgate.sh` matchers that decide whether a file carries key material: `secret_literal_in` (word-bounded provider token shapes — `sk-`, `ghp_`, `github_pat_`, `xoxb/a/p-`, `AKIA…` — so prose like "risk-12345678" never matches) and `json_apikey_literal_in` (a JSON apiKey value that is not an env-var reference, case-insensitive because pi spells the field `apiKey`). Matchers carry the SHAPE; call sites carry the POLICY — the generated-file gate dies, models.json dies, advisor.json and context files warn (#40, #62).

**template** — The installer-side file in `bin/lib/tpl/` that a scaffold artifact is rendered from by `render_template` (`bin/lib/render.sh`); placeholders are uniform `__NAME__`. Templates live only in the installer repo — provisioned repos receive rendered artifacts and never see templates, so `--clean` and the shipped-files manifest are unaffected (#61; ADR-0004 amendment 2026-10-18). Contrast **shipped file**: `bin/lib/*.sh` modules that ARE provisioned verbatim.

**key gate** — The fail-closed rule that `GREENPT_API_KEY` and `GH_TOKEN` in `.sandcastle/.env` hold real, unquoted values: classification runs after quote stripping and whitespace trimming, so a missing, empty, or `PASTE_`-placeholder value (quoted/padded included) refuses with the single canonical message — key name, reason, fix; values are never echoed. One module owns the rule (`bin/lib/envcheck.sh`); the installer's gate and the two launcher preflights (`bin/afk.sh`, `bin/tui.sh`) are thin adapters that cannot drift. The launchers gate before any image build, so a bad key never pays for a build (#39, #55–#57; enforces ADR-0002).

**parameterization pass** — The single generation-time edit set the installer applies to stock-init output: thinking-as-model-suffix, `maxIterations: 20`, `branchStrategy: merge-to-head`, `docker({imageName})`, and the no-inheritance security guard. All stock syntax, hand-editable afterwards.

**in-container restore** — After a herdr server restart, the sandboxed pi conversation is relaunched inside the still-existing sandbox container (never on the host), continuing the same session; the host only carries the launch. Source: wayfinder map for the secure two-way Herdr channel, decision ticket #52.

**dual-path session mapping** — A sandbox session file has two equally valid names: its host-side repo path and its fixed in-container path. Host-side metadata uses the first; execution inside the container uses the second; the bridge asserts the mapping between them. Source: wayfinder map for the secure two-way Herdr channel, decision ticket #52.

**narrow broker** — The host-side intermediary that accepts only narrowly-scoped, authenticated lifecycle reports from the sandbox and re-issues them to herdr; the container never holds anything capable of driving arbitrary herdr calls. Source: secure-channel map, broker-architecture decision.

**channel token** — A per-run random secret authenticating the container→broker link; delivered through the run's environment, never persisted, re-keyed on every restart. Source: secure-channel map, broker-architecture decision.

**degraded-mode ladder** — The ordered fallback between reporting tiers: the broker channel is authoritative; on channel failure the shipped scrape tier takes over, and hands back on recovery. Source: secure-channel map, broker-architecture decision.

**quiescent handover** — A tier change in which the outgoing tier fully stops before the incoming tier's first report, in both directions; observed as required by the arbitration probe. Source: secure-channel map, arbitration-probe decision.

**channel marker** — The bind-mount file (`.sandcastle/channel-state`) where the in-container fork records channel health: `dead` + timestamp on the second consecutive failed dial, flipped to `ok` on the first successful redial. The degraded tier's engagement signal; exactly one write per transition, no spam. Source: secure-channel map, prototype (ticket #53).

**recovery rebind** — A recovered broker must rebind the fork's exact baked addr:port: the fork bakes the broker address at load and never re-reads it, so an ephemeral-port restart strands the channel permanently. Source: secure-channel map, prototype (ticket #53).

**per-pane agent slot** — herdr's row semantics for reported agents: one agent row per pane; any accepted report replaces the `agent` field regardless of source (broker and fallback merge into the same slot); rows are sticky — no idle safety net clears them — until an explicit per-source release, so every source used by a tier needs its own release path. Source: secure-channel map, prototype (ticket #53).

**sandbox-id file** — The bind-mount file (`.sandcastle/sandbox-id`) where the TUI's `onSandboxReady` hook writes the sandbox container's docker id (its hostname): sandcastle mints the container name privately, so the id is the one stable host-side handle for `docker start`/`exec`. Shape-checked (`12–64` hex) before use; run artifact, gitignored. Source: restore-leg build (ticket #66).

**restore argv** — The typed resume command (`["sh", "-c", <script>]`) the broker reports to herdr: `docker start` the sandbox (idempotent), `docker exec -it` with baked TERM/COLORTERM, `pi --session` on the in-container session path, and an echo pointing back to `bin/tui.sh` on failure. Apostrophe-free and ≤64 args/≤8 KiB — herdr validates it (`validate_resume_argv`) and types it into the pane's shell with per-element quoting, which is why the `sh -c` wrapper survives. Source: secure-herdr-channel spec §4 (build ticket #66).
