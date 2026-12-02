# The host tree — one line per module

The navigator's index into **the host tree**: everything a human or launcher executes on the Mac — the `bin` entrypoints, the bin/lib modules they source, and the push config — plus the comment gate's own top-level folder, the one directory-scale gate relocated by #422. [`domain-map.md`](domain-map.md) maps the services and seams this tree serves; this page answers the narrower question — what does a given module do, who runs it, and which suite owns it?

The surface is held in lockstep by the coverage census: `guards/libcoveragemap.test.mjs`'s `MAP` carries exactly one entry per module (every file under bin/lib, the template directory, every entrypoint in `bin`, `push.config.sh`, and the comment gate's host-only folder), and its last test pins this page to that set. A module added without a row here fails `npm test`, and so does a path named here that the map does not know — the navigator doc and the census are one registry, deliberately. The map owns the *why* (coverage rationale, fixture shapes, tracer-blind flags); this page keeps the *what*.

**Reading rule:** one line per module below; for depth, follow the owning suite in the last column — it pins the module's refusals, fixtures, and contract. For decisions, follow the domain map's seam sections.

## Launchers & installer

| Module | What it does | How it runs | Owning suite |
|---|---|---|---|
| `bin/afk.sh` | The headless launcher: launch gates, then one AFK queue session over a decorated run log, then the run-end scan → report → rotate sequence. | invoked as `bin/afk.sh` (launchd/cron, `npm run afk`) | [`test/afklive.test.mjs`](../../test/afklive.test.mjs) and its siblings `afklive-failure`, `afklive-inflight`, `afklive-titles` |
| `bin/tui.sh` | The interactive launcher: passthrough exec of the TUI runner, `--attach`/`--` forwarded verbatim, the launcher-owned refusals. | invoked as `bin/tui.sh` | [`bin/lib/test/launcherexit.test.mjs`](../../bin/lib/test/launcherexit.test.mjs) |
| `bin/init-repo.sh` | The installer: one provisioning writes both slices, both launchers and both images; flags, refusal ordering, dispatch before any docker work. The entry sources its topic modules in `bin/lib/initrepolib` (payload, preflight, repodeps, context, donesummary) and prints the launcher header from `donesummary`. | invoked as `bin/init-repo.sh` | [`bin/test/init-repo-behavior.test.mjs`](../../bin/test/init-repo-behavior.test.mjs) |
| `bin/afk-doctor.sh` | The scheduler doctor: will the queue fire, and would the launch pass — one DOWN/OK/BLOCKED line naming the exact repair. The entry dispatches; the topic modules it sources live in `bin/lib/afkdoctorlib` (common, pin, launchd, cron, age+cache, resolve, probe, check, hook, wire). | invoked as `bin/afk-doctor.sh` | [`bin/test/afkdoctor.test.mjs`](../../bin/test/afkdoctor.test.mjs) |
| `bin/report.sh` | The report generator: one execution writes code health (repowise scores, the change's gate findings, the complexity baseline) and the tests+coverage report into `.scratch/reports/<UTC stamp>/`, with a `SUMMARY.md` verdict. The entry sources the topic modules in `bin/lib/reportlib` (markers, repowise, health, coverage, hostrender, summary) and keeps the freshness skip-pattern delivery the #505 census pins. | invoked as `bin/report.sh` (or `npm run report`) | [`bin/lib/test/report.test.mjs`](../../bin/lib/test/report.test.mjs) |
| `bin/side-worktree.sh` | Creates a side worktree under `.scratch/` on `work/<name>`, registered locked so no `git worktree prune` can drop it. |
| `bin/tui-secrets-probe.sh` | Probes a launched TUI container for banned credential names, sidecar reach and an egress log line (#1016); the live form of the shimmed suite. |
| `bin/worktree-rm.sh` | The explicit removal of a worktree: unlocks it, then removes it; nothing else removes a locked worktree. |
| `bin/lib/gitshim` | A `git` shim the launchers put on PATH for the sandcastle run only: it upgrades sandcastle's single-force `worktree remove` to a double force so its own cleanup works on locked worktrees. |

## The launch gates

| Module | What it does | How it runs | Owning suite |
|---|---|---|---|
| `bin/lib/launcherlib.sh` | The shared launcher preamble both launchers source: parse, stage, preflight, ensure — the gate order in one place. | sourced by `bin/afk.sh` and `bin/tui.sh` | [`bin/lib/test/launcherlib.test.mjs`](../../bin/lib/test/launcherlib.test.mjs) |
| `bin/lib/envcheck.sh` | The env-validation owner: normalize, resolve, classify for every consumer; store liveness and 0600 hygiene included. The entry sources the topic modules in `bin/lib/envchecklib` (die, providerdoc, value, store, forward, proxygate, agreement); `envchecklib/providerdoc.sh` is the one provider-document reader (parse, shape check, wire) every consumer maps its own failure path onto. | sourced by `bin/lib/launcherlib.sh`, `bin/lib/keygate.sh`, `bin/lib/providerkeys.sh`, `bin/lib/modelsfile.sh`, `bin/lib/storebootstrap.sh`, `bin/migrate-proxy-stage1.sh` | [`bin/lib/test/envcheck.test.mjs`](../../bin/lib/test/envcheck.test.mjs) |
| `bin/lib/keygate.sh` | The installer's key gate phase: the credential-proxy store and the token shapes fail closed before provisioning proceeds. | sourced by `bin/init-repo.sh` | [`bin/test/keygatephase.test.mjs`](../../bin/test/keygatephase.test.mjs) |
| `bin/lib/tsname.sh` | The `--name` tailnet-label sanitizer — the bash owner of the two-implementation rule. | sourced by both launchers via `bin/lib/launcherlib.sh` | [`bin/lib/test/tsname.test.mjs`](../../bin/lib/test/tsname.test.mjs) |
| `bin/lib/nodedeps.sh` | Keeps the shared node_modules valid for both runtimes: esbuild resolves `@esbuild/<platform-arch>` at require time, so the tree carries one package per platform that reads it (host + linux container). Adds only the missing package, never removes one; announces before any lookup, and its `docker info` and `npm` calls are bounded, so a wedged child refuses loudly instead of freezing a launch. | sourced by `bin/lib/launcherlib.sh` and `bin/init-repo.sh` | [`bin/lib/test/nodedeps.test.mjs`](../../bin/lib/test/nodedeps.test.mjs) |
| `bin/lib/platform.sh` | The OS and binary-format primitives: `si_os`, `si_arch`, `si_platform`, `si_expect` (dies when the running OS is not the one a step requires) and `si_binary_id` (names an executable from its ELF or Mach-O header bytes, so a wrong-OS esbuild is rejected whatever its path or name). | sourced by `bin/lib/nodedeps.sh` and `bin/lib/safeinstall.sh` | [`bin/lib/test/safeinstall.test.mjs`](../../bin/lib/test/safeinstall.test.mjs) |
| `bin/lib/safeinstall.sh` | The one entry point for `npm ci` and `npm install`: checks the running OS against the step's declared OS (`host`, `darwin` or `linux`), clears a stale `ESBUILD_BINARY_PATH`, runs npm, then verifies the installed esbuild binary for this platform. | executed as `bash bin/lib/safeinstall.sh <os> <npm args>` by `bin/lib/clean.sh`, the installer dependency phase, `afk-run/src/sandbox-setup.sh` and the AFK suite gate | [`bin/lib/test/safeinstall.test.mjs`](../../bin/lib/test/safeinstall.test.mjs) |
| `bin/lib/gitleakspin.sh` | The gitleaks pin-freshness probe: the canonical pin (version + both checksums), a TTL-gated single-flight release check over a cache file, and the one-line stale-pin notice — silent on every failure, never a refusal. | sourced by `bin/afk.sh`, `bin/tui.sh`, and `bin/init-repo.sh` | [`bin/lib/test/gitleakspin.test.mjs`](../../bin/lib/test/gitleakspin.test.mjs) |
| `bin/lib/npmpin.sh` | The npm version pin (`NPM_VERSION`) the Cezar image installs in both stages; plain `NAME=value`, no logic. | sourced by `vito/cezar-image/src/cezarimage/cezarimage-pins.mjs` | [`cezarimage-pins.test.mjs`](../../vito/cezar-image/test/cezarimage/cezarimage-pins.test.mjs) |

## Provisioning & render

| Module | What it does | How it runs | Owning suite |
|---|---|---|---|
| `bin/lib/slice/render.sh` | `render_template` — the one renderer: `__NAME__` placeholders, a surviving placeholder exits 3. | sourced by `bin/init-repo.sh` and every slice/launcher phase below | [`bin/lib/test/render.test.mjs`](../../bin/lib/test/render.test.mjs) |
| `bin/lib/sentences.sh` | The user-facing remedy sentences, declared once and rendered into both launchers. | sourced by `bin/lib/launchers.sh` | [`bin/lib/test/sentences.test.mjs`](../../bin/lib/test/sentences.test.mjs) |
| `bin/lib/launchers.sh` | The launcher-render phase: writes both launchers from the templates with the seam and sentence values. | sourced by `bin/init-repo.sh` | [`bin/test/launchersphase.test.mjs`](../../bin/test/launchersphase.test.mjs) |
| `bin/lib/slice/interactiveslice.sh` | The interactive-scaffold phase: TUI runner render, herdr fork provisioning, config staging. Topic modules (`bin/lib/slice/interactiveslicelib`: `stage`, `provision`, `renderdocker`, `renderherdr`) are sourced by the entry from its own dir. | sourced by `bin/init-repo.sh` | [`bin/lib/test/interactiveslice.test.mjs`](../../bin/lib/test/interactiveslice.test.mjs), siblings `interactiveslice-{refusal,provision,pairs,staging}.test.mjs` |
| `bin/lib/slice/tuirender.sh` | The tui render module: renders `.sandcastle/tui.mts` and its five runner siblings with the model/thinking/image and seam values. | sourced by `bin/lib/slice/interactiveslice.sh` | [`bin/lib/test/interactiveslice.test.mjs`](../../bin/lib/test/interactiveslice.test.mjs), siblings `interactiveslice-{refusal,provision,pairs,staging}.test.mjs` |
| `bin/lib/slice/pipatchrender.sh` | The pipatch assembly module: renders `.sandcastle/pipatch.mjs` by concatenating the split sources (`tui-run/src/pipatch-shared.mjs`, `pipatch-verify.mjs`, `pipatch-cli.mjs`) under the one Dockerfile payload name. | sourced by `bin/lib/slice/interactiveslice.sh` | [`bin/lib/test/interactiveslice.test.mjs`](../../bin/lib/test/interactiveslice.test.mjs), siblings `interactiveslice-{refusal,provision,pairs,staging}.test.mjs` |
| `bin/lib/advisorstage.sh` | The advisor-config promoter, shipped: secret-scan-and-promote `.sandcastle/advisor.pick.json` over the host `~/.pi/agent/advisor.json`, stage the host copy to `.sandcastle/advisor.json`, and only then consume the pick — a staging failure returns non-zero with the pick still pending (the boot prefers it, the next launch retries); warn on a secret-shaped file, never a refusal. | sourced by `bin/lib/slice/interactiveslice.sh` (provisioning), `bin/tui.sh` (every interactive start) and `bin/afk.sh` (every AFK start) | [`bin/lib/test/launcherexit.test.mjs`](../../bin/lib/test/launcherexit.test.mjs) |
| `bin/lib/slice/afkslice.sh` | The AFK-scaffold phase: stock init, the parameterization and wiring passes, the AFK image inputs. The entry sources the topic modules in `bin/lib/slice/afkslicelib` (wiring, shipgate, renderbuild, stageextras) and keeps the wiring emitter dispatch (#666). | sourced by `bin/init-repo.sh` | [`bin/lib/test/afkslicebuild.test.mjs`](../../bin/lib/test/afkslicebuild.test.mjs), [`bin/lib/test/afkslicedockerfile.test.mjs`](../../bin/lib/test/afkslicedockerfile.test.mjs), [`bin/lib/test/afkslicelabel.test.mjs`](../../bin/lib/test/afkslicelabel.test.mjs), [`bin/lib/test/afkslicemainmts.test.mjs`](../../bin/lib/test/afkslicemainmts.test.mjs), [`bin/test/afkslice.test.mjs`](../../bin/test/afkslice.test.mjs) |
| `bin/lib/parameterize.awk` | The parameterization pass over the stock runner program, as awk. | executed by `bin/lib/slice/afkslicelib`'s renderbuild module (the wiring step) | [`bin/lib/test/parameterize.test.mjs`](../../bin/lib/test/parameterize.test.mjs) |
| `bin/lib/modelsfile.sh` | The models-file phase: write-or-discard of the scaffold models.json from the host provider set. | sourced by `bin/init-repo.sh` | [`bin/lib/test/modelsfile.test.mjs`](../../bin/lib/test/modelsfile.test.mjs) |
| `bin/lib/modelsrender.sh` | The cockpit's models renderer: translate, parse and gate a host `models.json`, then write `{providers}` with every env reference swapped for the placeholder. | run by `vito/cezar-launch` (`/bin/bash`, 3.2-safe) | [`vito/cezar-launch/README.md`](../../vito/cezar-launch/README.md) |
| `bin/lib/providerkeys.sh` | The provider-set parser: classifies `apiKey` references and derives the required key names. The entry sources the topic modules in `bin/lib/providerkeyslib` (refuse, parsewire, pkparse, translate, modelindex, modelref, stale, reportstate). | sourced by `bin/lib/modelsfile.sh` and `bin/lib/keygate.sh` | [`bin/lib/test/providerkeys/providerkeys-parse.test.mjs`](../../bin/lib/test/providerkeys/providerkeys-parse.test.mjs), [`bin/lib/test/providerkeys/providerkeys-modelref.test.mjs`](../../bin/lib/test/providerkeys/providerkeys-modelref.test.mjs), [`bin/lib/test/providerkeys/providerkeys-translate.test.mjs`](../../bin/lib/test/providerkeys/providerkeys-translate.test.mjs), [`bin/lib/test/providerkeys/providerkeys-wiring.test.mjs`](../../bin/lib/test/providerkeys/providerkeys-wiring.test.mjs) |
| `bin/lib/image/dockerignore.sh` | The `.dockerignore` merge for image builds: ensure and clean the generated entries. | sourced by `bin/init-repo.sh` | [`bin/lib/image/test/dockerignore.test.mjs`](../../bin/lib/image/test/dockerignore.test.mjs) |
| `bin/lib/errtrap.sh` | The ERR banner: names the failing phase and the last recorded step on any installer error. | sourced by `bin/init-repo.sh` | [`bin/lib/test/errtrap.test.mjs`](../../bin/lib/test/errtrap.test.mjs) |
| `bin/lib/hookwire.sh` | Points core.hooksPath at .githooks so the pre-push gate runs on every clone and side worktree. | sourced by `bin/side-worktree.sh` and the init-repo preflight | [`bin/test/hookwiring.test.mjs`](../../bin/test/hookwiring.test.mjs) |
| `bin/lib/humantmp.sh` | The shared human-scratch hygiene: create tmp/, gitignore it, no-op when already present. | sourced by `bin/init-repo.sh` | [`bin/lib/test/humantmp.test.mjs`](../../bin/lib/test/humantmp.test.mjs) |
| `bin/lib/clean.sh` | The `--clean` removal phase: provisioned artifacts removed in a pinned order. | sourced by `bin/init-repo.sh --clean` | [`bin/lib/test/clean.test.mjs`](../../bin/lib/test/clean.test.mjs) and its siblings `clean-seams`, `clean-lock`, `clean-tty`, `clean-toolchain` |
| `bin/lib/herdrrelease.sh` | Wraps a command so the herdr pane releases its agent afterwards (the TUI stop path). | sourced by `bin/tui.sh` | [`herdr/test/herdrrelease.test.mjs`](../../herdr/test/herdrrelease.test.mjs) |

## The image build & freshness

| Module | What it does | How it runs | Owning suite |
|---|---|---|---|
| `bin/lib/image/imagebuild.sh` | Build-if-needed: the content-hash gate, the pi-state freshness manifest, and `image_ensure` as the one entry point. Topic modules (`bin/lib/image/imagebuildlib`: `build`, `smoke`, `pistate`) are sourced by the entry from its own dir. | sourced by `bin/init-repo.sh`, both launchers (via `bin/lib/launcherlib.sh`), `bin/lib/slice/afkslice.sh`, `bin/lib/image/interactivebuild.sh` | [`bin/lib/image/test/imagebuild.test.mjs`](../../bin/lib/image/test/imagebuild.test.mjs) |
| `bin/lib/repowisepin.sh` | Reads the repowise version pin from the one `ARG RW_VERSION` line of the AFK image template; every install hint, and the report derive it here. | sourced by the image build, reportlib health, the report entry, the verify-local hints and the quality-gate workflow. |
| `bin/lib/image/pimirror.sh` | Pinned render: re-pins the host's pi package versions into the rendered Dockerfiles in place, and derives the render stamps from the templates (a consumer tree reads the `stampvalues.sh` the installer generates beside it). Topic modules (`bin/lib/image/pimirrorlib`: `stamp`, `pkg`, `drift`, `refresh`) are sourced by the entry from its own dir. | sourced by `bin/lib/image/imagebuild.sh`, `bin/lib/launcherlib.sh`, `bin/lib/slice/afkslice.sh`, `bin/lib/slice/interactiveslice.sh` | [`bin/lib/image/test/pimirror.test.mjs`](../../bin/lib/image/test/pimirror.test.mjs) |
| `bin/lib/image/interactivebuild.sh` | The interactive image's build-plus-smoke battery: stop-path probe, baked-payload sizes, secret sweep. | sourced by `bin/init-repo.sh` | [`bin/lib/image/test/interactivebuild.test.mjs`](../../bin/lib/image/test/interactivebuild.test.mjs) |
| `bin/lib/slice/tpl` | The committed render sources for every provisioned artifact — both Dockerfiles plus the baked-script parts they render in (`gitcred.sh.tpl`, `tstrial.sh.tpl`, `hold.sh.tpl`, `piwork.sh.tpl`, `gitleaks.tpl`), the ghfetch helper, both launcher templates, the entrypoint wrapper, the setup page. This directory counts as its own tree (image inputs); the census maps it here because the installer reads it from bin/lib. | read by `bin/lib/slice/render.sh` at provision; never provisioned themselves | [`guards/templategolden.test.mjs`](../../guards/templategolden.test.mjs) |

## The AFK run path

| Module | What it does | How it runs | Owning suite |
|---|---|---|---|
| `bin/lib/afksync.sh` | The sync engine: the shared launch preflight (dirty tracked tree, branch, in-progress-merge refusals) and the sync-failure recovery guide. | sourced by `bin/afk.sh`; the preflight is also invoked standalone (`--preflight`) | [`bin/lib/test/afksync-preflight.test.mjs`](../../bin/lib/test/afksync.test.mjs) |

## The credential store

| Module | What it does | How it runs | Owning suite |
|---|---|---|---|
| `bin/bootstrap-store.sh` | The interactive store bootstrap entrypoint: arg parsing and the repo-root anchor only. | invoked as `bin/bootstrap-store.sh` | [`bin/lib/test/storebootstrap.test.mjs`](../../bin/lib/test/storebootstrap.test.mjs) |
| `bin/lib/storebootstrap.sh` | The bootstrap behavior the entrypoint sources: hidden secret prompts, providers.json derivation, the allowlist-guarded forwards write. | sourced by `bin/bootstrap-store.sh` | [`bin/lib/test/storebootstrap.test.mjs`](../../bin/lib/test/storebootstrap.test.mjs) |
| `bin/migrate-proxy-stage1.sh` | The host-side migration to proxy mode: dry-run first, store outside the repo, models.json to llmproxy, a legacy `.env` consumed. | invoked as `bin/migrate-proxy-stage1.sh` | [`credential-proxy/test/proxylifecycle/proxylifecycle.test.mjs`](../../credential-proxy/test/proxylifecycle/proxylifecycle.test.mjs) |

## The log/report toolchain

| Module | What it does | How it runs | Owning suite |
|---|---|---|---|
| `bin/lib/afkrunlog.sh` | The run-capture pipeline: one deep entry point wraps the child in the tee chains, the bounded self-tracking log follower (drained to EOF before teardown, #403), and cleanup. | sourced by `bin/afk.sh` | [`bin/lib/test/afkrunlog.test.mjs`](../../bin/lib/test/afkrunlog.test.mjs), [`bin/lib/test/afkrunlogawk.test.mjs`](../../bin/lib/test/afkrunlogawk.test.mjs), [`bin/lib/test/afkrunlogdrain.test.mjs`](../../bin/lib/test/afkrunlogdrain.test.mjs), [`bin/lib/test/afkrunloglocale.test.mjs`](../../bin/lib/test/afkrunloglocale.test.mjs) |
| `bin/lib/afkmark.mjs` | The byte-window re-chunker: reassembles marker lines split across stream chunks (stdin → stdout). | executed by `bin/lib/afkrunlog.sh`'s watcher | [`bin/lib/test/afkmark.test.mjs`](../../bin/lib/test/afkmark.test.mjs) |
| `bin/lib/afklog.awk` | The console filter: reduces the full human log to the boundary lines a human tails. | executed over the capture by `bin/afk.sh` | [`bin/lib/test/afklog.test.mjs`](../../bin/lib/test/afklog.test.mjs) |
| `bin/lib/afkreport.sh` | The run-end report: one close banner per synced commit subject, the reconcile note, the sync-failure banner. Topic modules (`bin/lib/afkreportlib`: `banner`, `tracker`, `attribution`, `reconcile`, `staged`) are sourced by the entry from its own dir; the entry keeps the rule constants, `pin_base` and the `emit` orchestrator. | sourced by `bin/afk.sh` | [`bin/lib/test/afkreport.test.mjs`](../../bin/lib/test/afkreport.test.mjs) |
| `bin/lib/afklogrotate.sh` | Run-end log rotation: keep-last-10 archives of the AFK logs, a one-line pointer left behind. | sourced by `bin/afk.sh` | [`bin/lib/test/afklogrotate.test.mjs`](../../bin/lib/test/afklogrotate.test.mjs) |

## The gates on our own commits

The repo also gates its own content. The gitleaks scan of staged content lives in `.githooks/pre-commit` and `.githooks/pre-merge-commit` (activated by `core.hooksPath`, set by `bin/init-repo.sh` and `bin/side-worktree.sh`), backed by the `.pi/extensions/gitleaks-gate.ts` extension; `.githooks/pre-push` runs it over a pushed range through `.github/scripts/verify-local.sh --strict` — none of those are host-tree modules, so they take no row here. The inventory of every gate — executor, wiring sites, floor today, owning suite — is [`gates.md`](gates.md), and this section lists the modules a gate runs: the host-tree ones, plus the comment gate's folder, which #422 relocated out of bin/lib into its own host-only census folder (comment-gate) with its contract at [comment-gate/README.md](../../comment-gate/README.md). The four that are:

| Module | What it does | How it runs | Owning suite |
|---|---|---|---|
| `comment-gate/src/nocomments.mjs` | The comment gate's thin CLI entry: mode dispatch, usage text, exit codes. | invoked by `.githooks/pre-commit`, `.githooks/pre-push` (via `verify-local.sh --strict`), and `bin/lib/slice/afkslicelib`'s shipgate post-pass | [`nocomments.test.mjs`](../../comment-gate/test/nocomments.test.mjs) |
| `comment-gate/src/nocomments` | The comment gate's single-purpose modules: language map, per-language lexers, git plumbing, allowlist, findings, fix, commands. | imported by `comment-gate/src/nocomments.mjs` — never invoked directly | [`nocomments.test.mjs`](../../comment-gate/test/nocomments.test.mjs) |
| `bin/lib/secretgate.sh` | The secret-shape matchers (provider token shapes, literal `apiKey` values, private keys) provisioning's gates run over generated files. | sourced by `bin/init-repo.sh`, `bin/lib/advisorstage.sh` and the slice/launcher phases | [`bin/lib/test/secretgate.test.mjs`](../../bin/lib/test/secretgate.test.mjs) |
| `push.config.sh` | The push helper's settings — branch, remote, pre-push syntax gates, suites, skip patterns — as assignments only, no side effects. | sourced by the host-side push helper | [`.github/scripts/test/pushconfig.test.mjs`](../../.github/scripts/test/pushconfig.test.mjs) |

## Metrics

| Module | What it does | How it runs | Owning suite |
|---|---|---|---|
| `scanners/src/graphscan.py` | The shell module-graph scanner: LOC, fan-in/out, instability, cycles — the complexity gate's engine. The entry dispatches; the topic modules it imports live in `scanners/src/graphscanlib` (lex, resolve, scc, edges, scan, churn, report, echelon, gate, tamper, growth, gitbase). | executed by `scanners/test/complexity.test.mjs` and `npm run complexity:rebaseline` | [`scanners/test/complexity.test.mjs`](../../scanners/test/complexity.test.mjs) |
| `scanners/src/ccnscan.py` | The per-function complexity census (#622): CCN (decision points) and extent (signature to closing brace) for every function in the tracked first-party tree, JS/TS, bash and Python, with strings, templates, substitutions, heredocs and comments opaque rather than guessed. Report-only until #626 wires it. The entry resolves its `scanners/src/ccnscanlib` measurement modules from its own directory. | executed by `scanners/test/ccnscan/census.test.mjs`; the report is `python3 scanners/src/ccnscan.py` | [`scanners/test/ccnscan/census.test.mjs`](../../scanners/test/ccnscan/census.test.mjs) |
| `scanners/src/prefixscan.py` | The read-only prefix-grouping scanner (#842): in any `src` or `test` folder, five or more files sharing a hyphen-delimited prefix belong in a `<prefix>/` subdirectory; `--check` exits 1 on a violation, a stale entry or an added entry against `.prefixgroup-baseline.json`, and `--json` prints the same report. `--fix [<dir>]` (#849) `git mv`s each violating prefix into `<prefix>/` and rewrites relative imports, `source` lines, path-resolving fixtures and repo-relative path strings, printing `UPDATE <file>:<line>: <text>` for what it cannot resolve; exit 2 on a name clash, human-only path or generated copy, moving nothing; no gate calls it. The entry resolves its `scanners/src/prefixscanlib` modules from its own directory. | executed by `scanners/test/prefixscan.test.mjs` and `prefixscan-fix.test.mjs`; the report is `python3 scanners/src/prefixscan.py --check` | [`scanners/test/prefixscan.test.mjs`](../../scanners/test/prefixscan.test.mjs) |
| `bin/lib/statsize.sh` | GNU/BSD-portable file-size collection for the build-time size checks. | sourced by `bin/init-repo.sh` and `bin/lib/image/interactivebuild.sh` | [`bin/lib/test/statsize.test.mjs`](../../bin/lib/test/statsize.test.mjs) |

## Shared contracts & manifests

| Module | What it does | How it runs | Owning suite |
|---|---|---|---|
| `bin/lib/seamcontract.sh` | The container-boundary seam facts declared once: the shared path-level values, the per-template render values, the AFK wiring values. | sourced by `bin/lib/slice/afkslice.sh`, `bin/lib/slice/interactiveslice.sh` and `bin/lib/advisorstage.sh` | [`bin/lib/test/seamcontract.test.mjs`](../../bin/lib/test/seamcontract.test.mjs) |
| `bin/lib/slice/shipmanifest.sh` | The shipped-set owner: what provisioning ships, what `--clean` removes, and the module → service-folder source mapping. | sourced by `bin/init-repo.sh`, `bin/lib/launchers.sh`, `bin/lib/slice/afkslice.sh` | [`guards/shippedmanifest.test.mjs`](../../guards/shippedmanifest.test.mjs) |
| `bin/lib/slice/shipmanifestlib` | The shipped-set owner's generated-file module (`generated.sh`): source-tree-or-consumer decided by physical root, `shipmanifest_required` — the one reader of the generated-file list — the ship step for it, and the post-run verify with its stamp-file checks. | sourced by `bin/lib/slice/shipmanifest.sh` | [`bin/lib/test/shipmanifest-topology.test.mjs`](../../bin/lib/test/shipmanifest-topology.test.mjs) |

## Cross-module contracts

The modules an agent must not guess at — the pairs and trios whose behavior only makes sense together:

- **The declared-once seam facts** — `bin/lib/seamcontract.sh`: consumers read the seam's path-level values as render values, wiring values, or run args and never re-declare the literals; the negative scan re-flags any converted consumer that does. Pinned by `bin/lib/test/seamcontract.test.mjs`.
- **What ships and what `--clean` removes** — `bin/lib/slice/shipmanifest.sh` is the single owner. A stale enumeration of shipped files anywhere else is the drift class #152 closed: change the manifest, never a copy of it.
- **The renderer** — `bin/lib/slice/render.sh` + `bin/lib/sentences.sh`: every provisioned artifact is rendered through `render_template`, and the remedy sentences the rendered launchers carry are declared once in `bin/lib/sentences.sh` and passed as render values, so wording changes land in one module.
- **Build-if-needed and freshness** — `bin/lib/image/imagebuild.sh` + `bin/lib/image/pimirror.sh`: the content-hash gate decides rebuild; the pinned render re-pins the host's pi versions in place at every provision and launch; the pi-state manifest catches the drift a hash cannot see.
- **The gate order** — `bin/lib/keygate.sh` + `bin/lib/envcheck.sh` + `bin/lib/launcherlib.sh`: envcheck owns the validation rules, keygate is the installer's fail-closed phase over the store, and launcherlib sequences the launchers' preamble (parse → stage → preflight → ensure) so the gates run before any image build — a bad key never pays for a build.
- **The shared preflight** — `bin/lib/afksync.sh`: the same refusals answer the launcher at launch time and the runbook's standalone `--preflight` probe; the doctor probes the launcher itself, never a second implementation.
- **The tailnet label** — `bin/lib/tsname.sh`: one sanitizer rule with two implementations by necessity — this bash owner and the entrypoint's POSIX sh copy baked into the image — held drift-free by the differential matrix.
- **The store bootstrap** — `bin/lib/storebootstrap.sh` behind `bin/bootstrap-store.sh`: the lib module carries the behavior, the entrypoint only parses args and anchors the repo root — the same entrypoint/lib split as the migration path.

## Linked-worktree audit (#995)

Unlocked linked worktrees lost their `.git/worktrees/<name>` registration mid-session; locked ones survived. The remover is outside the repo (nothing here prunes, #693) and is unidentified; the sandbox sees the Mac's `/Users/...` worktree paths as missing, which is what a prune removes.

| Use | Verdict |
| --- | --- |
| `bin/side-worktree.sh`, `bin/worktree-rm.sh` | Kept, always locked; new side work prefers `git clone --local` (AGENTS.md). |
| `comment-gate/test/nocomments-allowlist.test.mjs` | Moved to a local clone. |
| `afk-staging` (`.sandcastle/worktrees/`) | Stays: the sandbox mounts it as the session tree; locked by `launcher_lock_worktrees`. |
| `afk-reconcile-*`, `afk-deep-*`, `afk/probe-*` (afksync gate trees, `afkq-candidateselect`) | Throwaway, created locked and removed in the same run; can move to `git clone --local` + checkout when next touched. |
| Remaining tests using `worktree add` (afk-run, guards) | Exercise the runner's or script's own worktree code against throwaway repos; they move with that code. |

Open: capture `git worktree list` in the AFK logs until the remover is known.
