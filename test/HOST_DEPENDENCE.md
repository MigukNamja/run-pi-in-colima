# Host-dependent tests — census snapshot (#507)

Dated snapshot: **2026-11-09**, head `78466764ab3d492be65ccbd3dbadfe1bdc17711d` (`#508`), branch `afk/staging`.
Machine fingerprint (first probe of the session): Linux aarch64 (colima), GNU bash 5.2.15, node v22.23.3 (`process.features.typescript = "strip"`), npm 10.9.9, mawk 1.3.4, gitleaks 8.30.1 at `/usr/local/bin/gitleaks`, python3 present, **docker absent, tmux absent**, gh present.

This is a read-only audit: no test, assertion, `package.json`, hook, workflow, `bin/report.sh` or `.github/scripts/suite-log-verdict.sh` line was touched. The census below is the only artifact; probe output lives under `.scratch/507-census/` (gitignored).

## Method

Two passes, per the #507 contract.

1. **Static sweep** of all 117 test files matched by the globs in `package.json`'s `test` script, for host-fact reads direct and through helpers/child processes: `process.env.HOME`, `os.homedir`, `os.hostname`, `process.platform`/`.arch`, `process.getuid`, `process.features.typescript`, `existsSync` on `.sandcastle/` live paths, `spawnSync` of `awk`/`python3`/`docker`/`gitleaks`/`ps`, `BASH_VERSINFO`, `command -v`, locale/timezone, network/tool presence, and every `skip:`/early-return/conditional-registration path. Per-file lead map: `.scratch/507-census/per-file-leads.txt`; raw hits: `.scratch/507-census/static-sweep.txt`.
2. **Probes**, each a full `npm test` (node --test, TAP) or a targeted single-file run, diffed against the session baseline:

| probe | perturbation | result vs baseline (1760 tests, 0 fail, 2 skip) |
|---|---|---|
| A | disposable `HOME`, `TMPDIR`, `XDG_{CONFIG,DATA,CACHE}_HOME` | green — 0 fail, same 2 skips |
| B | `PATH` without `gh` (docker/tmux already absent on this host) | green — 0 fail, same 2 skips |
| C | `TZ=Pacific/Kiritimati LC_ALL=C LANG=C` | green — 0 fail, same 2 skips |
| D | `/tmp` tree copy with **stale** artifacts planted: `.sandcastle/Dockerfile`, `Dockerfile.afk` (golden renders with a perturbed render stamp), `models.json`, `.image-build-hash*` | **exactly the two `(freshness)` tests red**, nothing else |
| E | `PATH` without `python3`, single files | `complexity.test.mjs` 12/13 red, `clean-tty.test.mjs` 2 red |
| F | `PATH` without `gitleaks`, single file | **no change** — the #119 test still ran: `resolveGitleaks` falls back to fixed paths (`/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin`, `~/.local/bin`), all present here |

The absence direction of probe D needed no probe: this AFK worktree carries **no** gitignored host artifacts (`.sandcastle/Dockerfile*`, `models.json`, `advisor.json`, `.image-build-hash*` all absent), so the baseline itself is the "live file absent" run — green, with the two freshness pins passing **vacuously** (see silent passes).

## Census rows

Host classes: `any host` / `macOS` / `Linux` / `provisioned state` / `node_modules` / `docker up` / `credentials` / `toolchain`. Evidence classes: `observed` (probe output retained under `.scratch/`, decisive lines quoted here), `inferred-static`, `inferred-macOS` (this session is Linux; macOS rows cite #496's evidence plus the platform reading — this session claims no observed macOS failure).

| test title | file:line | host class | how it fails | evidence | disposition |
|---|---|---|---|---|---|
| Dockerfile.afk tracks the live provisioned copy with the pin recovered from it (freshness) | test/templategolden.test.mjs:210 | provisioned state | stale live render → red `the provisioned Dockerfile.afk diverged from the current template render at its own pins — re-run: ./bin/init-repo.sh . --skip-build`; absent live render → **silent pass** (see below) | observed (probe D; baseline) | **exclude from report runs** — already implemented by #505: `bin/report.sh:259` `NODE_OPTIONS=--test-skip-pattern='\(freshness\)$'`, disclosure line `report.sh:274`. Stays in host `npm test` and verify as the go-re-provision gate |
| Dockerfile tracks the live provisioned copy with the pins recovered from it (freshness) | test/templategolden.test.mjs:243 | provisioned state | same | observed (probe D; baseline) | **exclude from report runs** — #505 mechanism, same line |
| the #496 nine — afklog.awk chains under BWK awk (titles enumerated in #496 item 1) | test/afklive.test.mjs, bin/lib/test/afkrunlog.test.mjs | macOS | `afklog.awk` pipes multibyte markers (`AFK✔`, `▶`, `■`) through the host awk; BWK awk's byte/char `substr`/`length` semantics and `-W interactive` behavior diverge from mawk/gawk → reds on macOS | inferred-macOS (#496 item 1; #465's fix ineffective) | **make host-independent** — follow-up ticket (below): dialect-port the chains; the exact nine titles are #496's, not re-derived here |
| CI: the probe must report the runtime available — skips would mask a broken canonical env (#272) | .github/scripts/test/citestjob.test.mjs:115 | any non-CI host | by-design skip on every non-CI machine (`skip: CI-only — a local environment may legitimately skip`); `suite-log-verdict.sh` refuses any skip but the afkdoctor stanza, so `npm run verify`'s suite step is **red on every non-CI host**: observed `verdict-exit=1` against this session's fully green baseline log | observed | **follow-up ticket (below)**: the verdict needs a named tolerance class for by-design environment-scoped skips (the #355 pattern extended); until then this is a red that says the wrong thing ("a test skipped") about a correct test |
| six bashcov tracer tests (#194 ×3, #366, #317 ×2) | test/bashcov.test.mjs:65,90,104,186,218,242 | toolchain (bash ≥ 4.2) | skips whole when no bash ≥ 4.2 is found (`BASHCOV_BASH`, `/opt/homebrew/bin/bash`, `/usr/local/bin/bash`, `bash` probed via `BASH_VERSINFO`); plain `npm test` passes silently with 6 fewer tests; verify/CI verdict red | inferred-static (bash 5.2 here — ran; macOS /bin/bash is 3.2, homebrew bash needed) | **keep as host gate** — the verdict red is the "install bash ≥ 4.2" signal, and `macos.yml:26-27` already brew-installs bash for exactly this; candidate for the tolerance list only if the repo decides tracer coverage may be silently absent (it should not) |
| 33 tsx-probe tests (commitgate 13, attachgate 7, skilltool 6, tailscalepoll 4, herdrbroker 2, copycode 1) | bin/test/tsxprobe.test.mjs:69 pins the count; sites: comment-gate/test/commitgate.test.mjs:41..230, tui-run/test/attachgate.test.mjs:94..151, payload/skilltool.test.mjs:147..220, tui-run/test/tailscalepoll.test.mjs:65..104, herdr/test/herdrbroker.test.mjs:1458,1480, payload/copycode.test.mjs:70 | node_modules (esbuild platform binary) | `{ skip: tsxSkip }` when the shared runtime probe (`harness/lib/tsx-runtime.mjs`) cannot run tsx; plain `npm test` passes silently with 33 fewer tests; verify/CI verdict red (foreign skips) | inferred-static + #508's ten-red reproduction | **make host-independent** — owned by **#508** (worktree provisioning; this session's `npm ci` unblocked it: baseline green). The verdict red on a *host* lacking tsx stays deliberate (#272: skips would mask a broken canonical env) |
| 22 subagent strip tests (subagentagents 12, subagenttool 10) | payload/subagentagents.test.mjs:84..268, payload/subagenttool.test.mjs:153..427 | toolchain (node ≥ 22.6 native strip-types) | `{ skip: stripSkip }` when `process.features.typescript !== "strip"`; `package.json` has **no engines field**, so on node < 22.6 plain `npm test` passes silently with 22 fewer tests; verify/CI verdict red | inferred-static (ran here on node 22.23.3) | **make host-independent** — follow-up ticket (below): route the family through the shared tsx probe (the tsxSkip mechanism) or pin an engines floor; both named in the ticket |
| non-fatal: an unreadable directory and an unreadable file are skipped, never thrown | payload/subagentagents.test.mjs:176 | any host running as root | `{ skip: stripSkip \|\| rootSkip }` — skips when uid 0 (`permission bits do not deny root a read`); a root container running verify/CI gets a verdict red | inferred-static (uid 501 here — ran) | **follow-up ticket (below)** — same verdict-tolerance mechanism; the skip itself is correct |
| #119: the fixture-file allowlist tolerates only the dummy token literals | bin/lib/test/secretgate.test.mjs:279 | toolchain (gitleaks installed) | `t.skip` when `resolveGitleaks` finds nothing on PATH **or** the fixed paths; then the verdict's `^ok … \?#119:` clause also fails the run ("neither passed nor skipped") | inferred-static (probe F: hidden-PATH still resolved `/usr/local/bin/gitleaks` via the fixed fallback — the skip needs a host where gitleaks was never installed; no live uninstall probe per the no-mutation rule) | **keep as host gate** — deliberate: the verdict demands the bite ran, `macos.yml:26-27` brew-installs gitleaks "for the biting test", and the skip's own reason says CI runs it for real |
| complexity baseline (13 tests in file) | bin/lib/ccnscanlib/test/complexity.test.mjs:13 | toolchain (python3) | `spawnSync("python3", …)` ENOENT → 12/13 red | observed (probe E) | **keep as host gate** — `npm run complexity` is a pre-push `--strict` gate; the red is the "install python3" signal |
| clean_confirm seam ×2 (TTY word gate) | bin/lib/test/clean-tty.test.mjs | toolchain (python3, as PTY driver) | python3 missing → the two interactive-driver tests red | observed (probe E) | **keep as host gate** |
| #334 run-4: env_proxy_store_dir default | bin/lib/test/envcheck-storegate.test.mjs:106 | any host with `$HOME` unset/empty | the assertion expects `join(process.env.HOME ?? "", ".sandcastle-secrets")` against shell `"${RPI_PROXY_STORE_DIR:-$HOME/.sandcastle-secrets}"`; equal whenever `$HOME` is set (tautology), red when HOME is unset (`/.sandcastle-secrets` vs `.sandcastle-secrets`) | inferred-static (not probed — no clean way to unset HOME for one child here without `env -i`, which perturbs everything else) | **make host-independent** — one-line note proposal (below), no ticket: pass an explicit fixture HOME, as the sibling calls at :117+ already do |
| afklive orphan-tail guard (`assertNoOrphanTail`) | harness/lib/afkliveassert.mjs:19 | any host without a working `ps` | `ps axo args` failing (BusyBox ps, restricted /proc) makes `hit()` return `[]` and the "no orphaned tail" assertion **pass vacuously** — the guard silently guards nothing | inferred-static | none — recorded in silent passes; low-priority note proposal: assert `ps` itself ran |
| #266 end-to-end with the real decorator (and the afklog chains' dialect probe) | bin/lib/test/afkmark.test.mjs:158 | macOS / awk dialect | none today: the test probes `awk -W interactive` first and adapts the flag — the #322 warn-but-exit-0 pattern | observed (works under mawk; dialect-aware by construction) | none — recorded as the pattern that already handles dialect divergence |

Seed-list checks that produced **no row** (classes closed):

- **#348 regeneration parity** — `guards/regenerationparity.test.mjs:22-25` pins `MODELS_SRC` to the tracked fixture `harness/fixtures/models.json` and asserts it stays hermetic; probe D planted a rendered `.sandcastle/models.json` in a tree copy and nothing outside the two freshness pins moved (0 extra fails). The class is really gone.
- **#479 `/etc/hostname` mount fixture** — no test reads `/etc/hostname` today; the tsname assertions (bin/lib/test/tsname.test.mjs:247-250) match template text, not host facts.
- **#355 afkdoctor opt-in stanza** — bin/test/afkdoctor.test.mjs:47, skip reasons :28 (opt-in) and :41 (docker/launchctl missing on a scheduler host); both tolerated by the verdict, which matches the *title*. Disposition **exclude from report runs by design** — the one skip the verdict permits.

## Silent passes (first-class findings)

1. **The two `(freshness)` pins pass vacuously on an unprovisioned tree.** `test/templategolden.test.mjs:212` and `:245`: `if (!existsSync(live)) return;` — an absent live render registers as `ok`. Observed: this session's baseline ran with all artifacts absent and the two pins counted among the 1758 passing. Dangerous shape: a tree that has *never* been provisioned shows the same green as a freshly-provisioned one. #505's report exclusion plus the host `npm test` gate bound the risk, but only where the artifact exists.
2. **bashcov on bash < 4.2**: six tests skip silently in plain `npm test` — a macOS host without homebrew bash loses all tracer coverage with a green suite.
3. **stripSkip on node < 22.6**: 22 tests skip silently; nothing in the repo states the node floor (no `engines` field).
4. **tsxSkip wherever node_modules/esbuild is broken**: 33 tests skip silently in plain `npm test`; #508's ten-red worktree case showed the surrounding files can also *fail* outright when imports need missing packages.
5. **afklive's ps guard passes vacuously when `ps` itself fails** (row above).
6. **envcheck:1275 is a tautology on every normal host** — it can only fail on the abnormal `$HOME`-unset host, so on healthy machines it verifies nothing about the fixture path (the real coverage sits in the sibling calls that do pass explicit HOME).

## Today's exclusion inventory vs target

**What the suite tolerates today** — exactly two mechanisms, both literal-string based:

1. `bin/report.sh` report runs: `NODE_OPTIONS --test-skip-pattern='\(freshness\)$'` excludes the two #505 freshness pins (disclosure: `report.sh:274`, "excludes 2 host-provisioning checks … plain npm test on the host still runs them"). Nothing else is excluded; the report judges the suite by npm's exit code, so *skips do not red a report* — they silently shrink it.
2. `.github/scripts/suite-log-verdict.sh` (CI `test.yml:52`, `macos.yml:38`, verify-local `--only suite`): tolerates exactly **one** skip title (the #355 afkdoctor stanza, matched by title so both of its reasons pass), counts the excluded-but-undetailed case, and demands the #119 bite test's `ok` line. Every other skip is a **red** — including the #272 CI-only probe that skips on every non-CI machine, so the local mirror's suite step is permanently red where it is supposed to be the floor.

**The gap:** there is no registry class between "the one whitelisted title" and "a red". A by-design, environment-scoped skip (CI-only probe, root container, bash 3.2, node without strip-types) is indistinguishable in the verdict's eyes from a test that dodged its assertion. Each new host-dependent skip would have to be added as another literal string in `suite-log-verdict.sh` — the exclusion list can grow silently and unreviewably.

**Target state (proposal, not this ticket):** one enumerated, named tolerance list — skip title + reason + owning ticket — in the verdict (the #355 mechanism generalized); the report's `--test-skip-pattern` list derived from (or cross-checked against) the same registry so the report's exclusion set cannot drift from the verdict's. Anything not in the registry stays a host gate. Follow-up ticket below owns this; no policy was changed here.

## Follow-up tickets (three, one per remediation mechanism)

1. **Verdict tolerance registry for by-design environment-scoped skips** — extends #355's pattern; enumerates the affected rows: the #272 CI-only probe (.github/scripts/test/citestjob.test.mjs:115), the rootSkip test (payload/subagentagents.test.mjs:176), and — if the repo decides they are tolerable rather than gates — the six bashcov tracer tests and the 22 stripSkip tests. Decide per row: tolerate (named in the registry) or gate (stay red with the install line). Links: #507 (this census), #505 (the report-side sibling mechanism).
2. **afklog.awk dialect port (the #496 nine)** — make the multibyte marker chains produce identical output under BWK awk, mawk and gawk (or run the chains under a pinned awk in tests); enumeration lives in #496 item 1; #465's fix was ineffective. Links: #507, #496.
3. **stripSkip family → shared tsx probe (or an engines floor)** — the 22 subagent tests should run wherever tsx runs (the tsxSkip mechanism, harness/lib/tsx-runtime.mjs) instead of requiring node-native strip-types, or the repo states a node ≥ 22.6 engines floor so the skip can never be silent. Links: #507, #508 (provisioning is the other half of this class).

Already owned elsewhere (no new ticket): the tsxSkip 33 → #508; the two freshness pins → #505; the unprovisioned-worktree ten-reds → #508; regeneration parity → #348 (closed); `/etc/hostname` → #479 (closed).

## Note proposals (below ticket threshold)

- `bin/lib/test/envcheck-storegate.test.mjs:106`: pass an explicit fixture HOME (one line) so the assertion stops being a tautology.
- `harness/lib/afkliveassert.mjs:19`: assert the `ps` invocation itself succeeded before trusting an empty orphan list.
- `bin/lib/test/secretgate.test.mjs` `resolveGitleaks` fixed-path fallback: fine for hosts, but a `GITLEAKS_BIN` pointing at a nonexistent file turns the #119 skip into a confusing assertion failure — worth an existence check when the follow-up tickets touch this area.

## Accounting — all 117 globbed test files

Files marked **row** have entries in the census table above; **none** means the sweep found no host-fact lead and the baseline + probes A–C ran the file green under perturbed HOME/TMPDIR/PATH/locale. (afklock's `hostname()` use is a same-source tautology — the holder line *records* the ambient hostname, never compares it to a fixed value.)

**test/ (84):** afkdoctor row·afklive row·afklog row-adjacent (same afklog.awk chains as the #496 nine; no observed red)·afklogrotate none·afkmark row·afkreport none·afkrunlog row·afkslice none (live `.sandcastle` reads are tracked, repo-owned files)·afksync none·argparse none·bash32compat none·bashcov row·callerhandles none·canary none·citestjob row·citripwire none·clean row·compatroundtrip row·complexity row·contractcodes none·copycode row·dockerfetch none (curl/gh fully stubbed)·dockerignore none·donesummary none·e2esmoke none (static source assertions; `docker` spawn uses a stub binary)·envcheck row·envdestination none·errtrap none·flipwizard none·gatesmap none·gitcred none·gitignore none·gitignore-symlink none·gitleakspin none (network stubbed via curl/gh stubs; cache paths inside fixture dirs)·glossarystructure none·holdscript none·humantmp none·imagebuild none (docker stubbed)·imagetag none·init-repo-behavior none (installer run against stubs; the scrubbed-PATH refusal is the tested behavior)·init-repo-static none·interactivebuild none·interactiveslice none (tracked source reads; sibling suites interactiveslice-refusal·-provision·-pairs·-staging share harness/lib/interactiveslicekit.mjs)·keygate none·keygatephase none·keygatescope none·launcherexit none·launcherlib none·launchersphase none·libcoveragemap none·modelsfile none·nodedeps none·parameterize none (awk over fixture strings; ASCII anchors)·piconfig none·pimirror none·providerkeys none·pushconfig none·pushgate none (gitleaks stubbed)·reconcilelisting none·refusalshape none·refusaltable none·regenerationparity none (#348 closed)·render none·report none·reprovision none·scaffoldjs none·seamcontract none (tracked source read)·secretgate row·sentences none·servicefolder none·shippedmanifest none·skilltool row·statsize none·storebootstrap none·straggler none·subagentagents row·subagenttool row·templategolden row·testglob none·tsname none·tsxprobe row·verifylocal none·vitoscript none·workflowlint none

**credential-proxy/test/ (2):** forwards none·proxylifecycle none (ephemeral loopback listener, fixture store dirs)

**afk-run/test/ (3):** afklock none (hostname tautology)·afkqueue none (tracked main.mts/prompt.md reads)·afksyncrunner none (tracked main.mts)

**herdr/test/ (7):** herdrbroker row (tsxSkip ×2)·herdrdocs none·herdrladder none·herdrrelease none·herdrrestore none·herdrtitle none·herdrworking none

**tui-run/test/ (5):** agentsregistry none (tracked tui.mts)·attachgate row·pipatch none (tracked pipatch.mjs)·tailscalepoll row·tmuxwrap none (tmux shim; no host tmux needed)

**vmguard/test/ (1):** vmguard none — memory probes run against a `fakeDocker`; no cgroup/host reads in tests

**comment-gate/test/ (3):** commitgate row (tsxSkip ×13)·nocomments none (awk differentials are dialect-portable ASCII; awk/nodes/bash differentials are the tested behavior)·qualitygate none

**vito/orchestrator/test/ (6):** cancel none·events none·provider none·proxy none·run-record none·spawn-one none

**vito/back-end/test/ (5):** events none·runs none·server none (ephemeral loopback listener)·static none·supervisor none

**vito/prototype/test/ (1):** lib none

Count: 84 + 2 + 3 + 7 + 5 + 1 + 3 + 6 + 5 + 1 = **117 files**, matching the ten globs exactly; every file appears exactly once in `.scratch/507-census/per-file-leads.txt`. Row total: **15 rows** (the two freshness pins; the #496 nine as one grouped row; the #272 CI-only probe; the six bashcov tracer tests; the 33-test tsxSkip family; the 22-test stripSkip family; the rootSkip test; the #119 bite test; complexity's python3 dependency; clean's python3 PTY pair; envcheck's ambient-HOME site; afklive's ps guard; afkmark's dialect probe; the #355 stanza). Disposition split: **3 exclude from report runs** (the two freshness pins via #505's mechanism, the #355 stanza via the verdict whitelist), **4 keep as host gate** (bashcov six, #119 bite, complexity python3, clean python3), **6 make host-independent** (tsxSkip 33 → owned by #508; the #496 nine, the #272 probe + rootSkip via the verdict-tolerance follow-up, stripSkip 22 via the strip-types follow-up, envcheck HOME via a one-line note proposal), **2 no-action records** (afkmark dialect probe, afklive ps guard). Tally for the summary comment: **117 files accounted, 15 rows, 3 excluded, 4 host gates, 6 to make host-independent, 3 follow-up tickets proposed, 0 assertions touched.**

## Repeatability

Re-derive the candidate list with (from the repo root, GNU grep):

```sh
GLOBS="test/*.test.mjs credential-proxy/test/*.test.mjs afk-run/test/*.test.mjs herdr/test/*.test.mjs tui-run/test/*.test.mjs vmguard/test/*.test.mjs comment-gate/test/*.test.mjs vito/orchestrator/test/*.test.mjs vito/back-end/test/*.test.mjs vito/prototype/test/*.test.mjs"
for p in 'process\.env\.HOME' 'os\.homedir' 'os\.hostname' 'process\.platform' 'process\.arch' 'getuid' 'existsSync\([^)]*\.sandcastle' 'spawnSync\("awk"' 'spawnSync\("python3"' 'spawnSync\("docker"' 'spawnSync\("ps"' 'BASH_VERSINFO' 'process\.features\.typescript' 'skip:' 't\.skip' 'command -v' 'resolveGitleaks' 'TZ|LC_ALL|LANG' 'node_modules'; do
  grep -rn -E "$p" $GLOBS | grep -v node_modules
done
```

Probes (each diffed against a clean `npm test` baseline; never mutate `~`, the credential store, docker state or the host tree):

```sh
npm test 2>&1 | grep '^not ok' > /tmp/suite-baseline.txt        # baseline
S=$(mktemp -d /tmp/probeA.XXXX); env HOME=$S/home TMPDIR=$S/tmp \
  XDG_CONFIG_HOME=$S/xdg/c XDG_DATA_HOME=$S/xdg/d XDG_CACHE_HOME=$S/xdg/g npm test
env PATH=/tmp/no-gh-bin npm test                                 # bin dir of symlinks minus gh/docker/tmux
env TZ=Pacific/Kiritimati LC_ALL=C LANG=C npm test
cp -a . /tmp/probeD && cd /tmp/probeD && plant stale .sandcastle artifacts && npm test
env PATH=/tmp/no-python3-bin node --test bin/lib/ccnscanlib/test/complexity.test.mjs bin/lib/test/clean-tty.test.mjs
env PATH=/tmp/no-gitleaks-bin node --test bin/lib/test/secretgate.test.mjs
bash .github/scripts/suite-log-verdict.sh <baseline-tap-log>     # the one-skip policy check
```

Session evidence: baseline and probes A–F logs retained under `.scratch/507-census/` alongside `static-sweep.txt` and `per-file-leads.txt` (gitignored, machine-local).
