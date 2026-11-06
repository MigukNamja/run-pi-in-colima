# Executable seam contract for the container boundaries (#364, design pass)

Status: design written and verdict reached (GO, Design B) — implementation follows on this ticket.
Companion ADR: `docs/adr/0025-executable-seam-contract.md`.

The domain map (`docs/architecture/domain-map.md`, "Container seams" service) states each seam as
prose: **what is mounted, which env names may cross, what the entrypoint bakes**. This ticket's
question was whether those facts have, or should get, **one executable declaration each** — one
artifact that is load-bearing for every consumer — instead of the current scatter of inline
literals held together by goldens, guard patterns, and test assertions. Two designs were written
independently (Design A first, then Design B, deliberately different mechanisms), compared, and
one survived the deletion test at acceptable cost.

## The measured state (what is copied today)

Facts that cross a container boundary and where they are currently declared:

| Fact | Interactive seam | AFK seam | Chief seam |
| --- | --- | --- | --- |
| Config mounts (models/advisor → staged config) | `bin/lib/tpl/tui.mts.tpl` (JS literals) | `bin/lib/parameterize.awk` (awk `print` literals, ~copy of the tpl block) | `bin/chief.sh` `-v` args |
| Staging dir `/home/agent/.sandcastle-config` | `tui.mts.tpl` (8×) + `Dockerfile.tpl` (mkdir/chown) | `Dockerfile.afk.tpl` (mkdir/chown) + `parameterize.awk` comment text | — |
| Entrypoint bake (cp staged config → `$HOME/.pi/agent`) | `bin/lib/tpl/entrypoint.sh.tpl` (stage paths ×8, no render values — render_entrypoint passes none) | same template | — |
| Outbox mount | — | `bin/lib/afkslice.sh` wiring heredoc (literal `-v` line) | — |
| Workspace mount point `/home/agent/workspace` | `tui.mts.tpl` (session dir, channel marker, fork debug) | `Dockerfile.tpl` pi-work block (composed path literals) | — |
| Excluded forward (`TAILSCALE_AUTHKEY`) | (required, opposite) | `afkslice.sh` wiring (delete line + two loadForwards/planEnv excludes) + `AFK_GUARD_PATS` re-declarations | (required) |
| Static env names (chief's `-e` list, 11 names) | — | — | `chief.sh` hand-written, inline |
| Required forwards | `bin/tui.sh` (`TAILSCALE_AUTHKEY`), `bin/lib/launcherlib.sh` (`GH_TOKEN`) | `launcherlib.sh` (`GH_TOKEN`) | `chief.sh` (require + the `-e` list, same file) |
| pi-work unset set | baked by `Dockerfile.tpl` render (store-derived), held to the store by the `templategolden` cross-pin (#334) | same, via `Dockerfile.afk.tpl` | — |

Declaration idioms in play: rendered-JS literals (`tui.mts.tpl`), awk `print` literals
(`parameterize.awk`), a bash heredoc injected verbatim (`afkslice.sh`), hand-written docker args
(`chief.sh`), a render-value-less template (`entrypoint.sh.tpl`). No cross-pin connects the three
seams' mount facts to each other; the only net under most of them is a golden byte pin.

---

# Design A — the runtime contract (one shipped module, three adapters)

Draft 1, written before Draft B. Claim: the seam facts are one dataset; the artifact should be a
single node module that the runners import **at runtime** and the bash side reads through the
existing node-import bridge. The repo already runs this pattern once: `FORWARDABLE_NAMES` is
rendered into `.sandcastle/forwards.mjs` and read by the bash gate (`envcheck.sh`) and both
runners (`planEnv`).

**Artifact.** A new `bin/lib/tpl/seamfacts.mjs.tpl`, rendered at provision like the other shipped
modules (with the tracked `.sandcastle/seamfacts.mjs` byte-pinned to its render, as
`credential-proxy/forwards.mjs` is), shipped via `shipmanifest_ship`, exported as one `SEAMS`
object: per-seam mount records (host path, sandbox target, ro flag), required/excluded forward
names, and the chief's static env name list. Consumers:

- `tui.mts.tpl` imports `SEAMS` and builds `configMounts`/`skillsMounts`/`agentsMounts` from
  `SEAMS.interactive.mounts` — the `existsSync` conditionals and the registry warning stay
  runner-side; the paths come from the import.
- The AFK wiring (`afkslice.sh`) injects `import { SEAMS } from "./seamfacts.mjs"` plus the
  outbox mount and the exclusion, read from `SEAMS.afk`.
- `chief.sh` reads the names through a new `envcheck.sh` helper (`env_seamfact_names`), modeled
  on the existing `env_forwardable_names` node-import bridge: bash loops the returned names and
  assembles the `-e`/`-v` args from its runtime values.
- Enforcement: a new test imports the module and greps every consumer for re-declared literals.

**What it buys.** The runners read the same bytes the bash side reads — no render step stands
between the contract and the runner. The runner-side declaration surface becomes empty (an
import, not literals). One artifact, three adapters, matching the precedent's shape.

**Costs, counted.**

1. Shipped-surface growth: one more provisioned module, plus the tracked pinned-render copy and
   its parity pins (`regenerationparity`/`servicefolder`-style) — a deliberate ADR-0010 §3
   decision for a module whose *content* is provision-time anyway.
2. The contract's chief section ships into every provisioned repo where `chief.sh` does not ship
   and never runs — installer-only knowledge distributed as dead weight, or a second
   "which facts ship" split, which is itself a copy-boundary decision to maintain.
3. The bash↔node bridge for the chief: a new `envcheck.sh` helper, a new node-spawn in the
   launch path, and the chief's arg assembly split across two languages (names in the module,
   values in `chief.sh`'s loop) — the assembly loop is *new* code where today there is one flat
   list.
4. The AFK wiring grows one more anchor against the stock scaffold's shape (the provisioner's
   most fragile mechanism — every anchor is a loud-die drift tripwire; the wiring already
   carries ten).
5. Runtime import risk in provisioned repos: a missing or corrupt `seamfacts.mjs` turns into
   `ERR_MODULE_NOT_FOUND` before `pi` starts — a new failure mode replacing today's failure
   mode (a stale literal baked at provision), which provision-baking already bounds.
6. Pin churn: `tui.mts.golden`, the `#334`/`#357` cross-pins, `chiefsh.test` sandbox copy list
   (the module must be in the stubbed sandbox), `shippedmanifest`/`clean` (ship list), the
   refusal census if any consumer family gains a guard, and a complexity rebaseline for the new
   module and its edges.

**Deletion test.** Delete `seamfacts.mjs`: `tui.mts` dies at import in every provisioned repo,
the AFK wiring dies at the anchor, the chief refuses at the helper — load-bearing on all three
adapters, not a pass-through. The deletion test passes. The verdict turns on cost, not
load-bearing: the runtime import's only real advantage over provision-baking is refresh-path
parity (a fact change reaches a provisioned repo by re-provision either way — `ship` happens at
provision time in both designs), and for that parity Design A pays costs 1–6.

# Design B — the declared-once flow contract (a bash module at the boundary; facts flow)

Draft 2, written after and independently of A. Claim: the seam facts' natural home is the
boundary they cross — bash, where the provisioner renders, the wiring injects, and the chief
launches. The artifact is `bin/lib/seamcontract.sh`: a **leaf** bash module declaring every
cross-boundary fact once, plus per-consumer emitters. Runners receive their facts through the
two mechanisms that already move data to them — render values for the interactive runner,
wiring injection for the AFK runner — with **byte-identical outputs**, so every downstream
golden, guard pattern, and refusal census holds exactly as it stands. The chief calls the
contract's own assembly function. **Nothing ships; no provisioned repo gains a file.**

**Artifact.** Data and emitters, no logic beyond fact assembly:

```sh
seam_workspace            # /home/agent/workspace — the agreed rw mount point
seam_sandbox_home         # /home/agent
seam_config_stage         # /home/agent/.sandcastle-config — the entrypoint-bake source dir
seam_outbox_host/target   # .sandcastle/outbox → /home/agent/outbox
seam_models_host_rel      # .sandcastle/models.json — repo-relative host path
seam_interactive_mount_render_values   # NAME=VALUE pairs for render_template (tui.mts + Dockerfile)
seam_afk_wiring_values                 # -v values for the wiring heredoc (outbox, exclusion)
seam_chief_mount_args                  # the chief's -v lines, from its own vars
seam_chief_static_env_names            # the 11 -e names
seam_chief_required_forwards           # TAILSCALE_AUTHKEY
seam_chief_run_args                    # the docker arg assembly, moved from chief.sh
```

**Consumers, each byte-identical to today's output.**

- **Template render**: `interactiveslice.sh` sources the contract and feeds
  `render_template` the mount/stage/workspace values; `tui.mts.tpl`, `entrypoint.sh.tpl`,
  `Dockerfile.tpl`, `Dockerfile.afk.tpl` replace their literals with `__NAME__` placeholders.
  `render_template` already refuses unrendered placeholders — a render value that stops
  arriving fails loudly at provision.
- **AFK wiring**: `afkslice.sh` sources the contract and passes the outbox mount and the
  exclusion as `-v` values into the wiring heredoc and `parameterize.awk`; the awk's printed
  mount block takes the config paths from those variables instead of `print` literals.
- **Chief's shell launch**: `chief.sh` sources the contract; `chief_docker_run_args` becomes
  `seam_chief_run_args` (same bytes out); the chief's gate require and `-e` loop read the
  contract's name lists.
- **Launcher gate**: the tui/afk gates' env half already consumes the one-literal chain
  (`envcheck.sh` reads `.sandcastle/forwards.mjs` — the #337 precedent); the contract's env
  facts are pinned *against* that vocabulary (every contract-declared forward must be on
  `FORWARDABLE_NAMES` — the enforcement test). The mount facts have no gate-side check the
  runner does not already perform better at runtime (`existsSync` + warning); forcing a bash
  preflight check would re-declare the runner's conditionality — the copy this ticket exists to
  kill. Chief's gate is a launcher gate and consumes the contract directly.

**What it buys.** One declaration per fact; every consumer a reader; the audit surface ("what
crosses each seam") is one file plus one grep. The provisioned surface is untouched — the facts
reach provisioned repos exactly as they did, as rendered bytes, so the provision-refresh story
(ADR-0010 §3) is unchanged by construction.

**Costs, counted.**

1. One new leaf module (Ca 3: interactiveslice, afkslice, chief; Ce 0) + three A4 edges — a
   deliberate complexity rebaseline, recorded.
2. Placeholder-ization of four templates + `parameterize.awk` — all renders byte-identical, so
   zero render re-freezes; verified by diffing rendered outputs before/after. The two Dockerfile
   goldens re-stamp their one render-stamp sha line each (the stamp pins the tpl bytes by design,
   ADR-0010), and `pimirror.sh`'s two tracked tpl-sha constants move with them; the render bytes
   are identical, and a live provisioned copy whose render predates the edit re-renders through
   the stamp-refresh path exactly as any other tpl edit would.
3. Test re-points, all deliberate and recorded: the #358 heredoc-content test reads `-v`
   references instead of literals; the #334 probe resolves placeholders via the contract before
   composing the pi-work path; `chiefsh.test`'s `makeSandbox` copies the contract into stubbed
   sandboxes (its arg assertions are byte-identical and unchanged); the refusal census is
   untouched (chief is not a census family; no family file gains a die). Direct-render test
   harnesses (templategolden, herdrbroker, scaffoldjs, compatroundtrip, imagebuild, e2esmoke)
   source the contract and pass its render values, as any other consumer would.
4. The interactive mount block's *conditionality* stays runner-side — the contract owns paths,
   not the `existsSync` policy; the design does not move runner logic into bash.

**Deletion test.** Delete `seamcontract.sh`: every sourcing consumer dies at its source guard
(house source-with-die shape), renders die at unrendered placeholders, the chief dies at the
missing assembly function, the AFK wiring dies at empty `-v` values. Load-bearing on all four
consumer classes, not a pass-through — the facts exist nowhere else executable.

---

## Comparison

| Axis | Design A (runtime module) | Design B (flow contract) |
| --- | --- | --- |
| Depth | Deep — full `SEAMS` dataset per seam, more than any one consumer uses today | Same facts, exactly the declarations the consumers read |
| Locality | Facts live with the *data consumers* (runners); bash reaches across a language bridge | Facts live with the *producers* (the boundary bash owns render/inject/launch) |
| Seam placement | The contract rides into provisioned repos; the runner becomes a contract host | The contract stays installer-side; runners stay plain provisioned artifacts |
| Shipped surface | +1 module (+ pinned-render copy, + ship/clean/parity pins), chief section dead weight in runner-only repos | +0 files shipped |
| Failure mode in provisioned repos | `ERR_MODULE_NOT_FOUND` class (new) | unchanged (bytes baked at provision, as today) |
| Pin churn | ~5 surfaces (tui.mts.golden, #334/#357 pins, chiefsh sandbox, ship list, census risk) | zero render re-freezes (two Dockerfile goldens re-stamp their sha line; see costs item 2); 4 test re-points, each recorded |
| Deletion test | passes (import/anchor/helper all die) | passes (source guard/render refusal/chief die) |
| Enforcement artifact | test imports the module, greps consumers | test sources the module, greps consumers + positive render/inject pins |

Both designs reach the same consumer classes and both pass the deletion test. They differ in
what each makes the runners *be*: A makes them contract hosts (an import edge from provisioned
code back to a shipped module); B keeps them plain artifacts that receive facts at provision.
A's residual advantages (runtime refresh parity, an empty runner-side declaration surface) are
worth exactly nothing here: refresh already happens at re-provision, and the runner-side surface
in B is placeholder holes that `render_template` refuses to leave unfilled.

## Verdict: GO, on Design B

**Deciding metric: re-frozen pins and shipped-surface delta per consumer class reached.** Both
designs reach all four consumer classes with the same Ca/Ce posture (the contract is a leaf:
Ca 3, Ce 0 — consumers interactiveslice/afkslice/chief each +1 Ce; A1 cycles 0 → 0; predicted
`graphscan` after: `interactiveslice` Ce 3→4, `afkslice` 6→7, `chief` 2→3, `seamcontract`
Ca 3/Ce 0, no new module budget breaches). Design A pays ~5 re-frozen surfaces and +1 shipped
module for those classes; Design B pays 0 re-frozen surfaces and +0 shipped files. ADR-0025
records the decision; ADR-0010 §3's provision-baking discipline stands (the contract changes
how facts are declared, not how they refresh); ADR-0007/0010/0021 are untouched (the gates stay
in `bin/lib`, nothing moves in `credential-proxy/`, no folder moves — #365 stands).

**Scope line, explicit.** The contract owns the cross-boundary facts named above. It does not
own: the interactive passthrough env base and `HERDR_*` set (single-reader, runtime-minted in
`main.mts` — the broker creates them per launch); the store-derived pi-work unset set (its
declaration is the render flow from the provider-key vocabulary — the #334 design; the
enforcement test *observes* the baked bytes against the contract where the paths overlap, it
does not re-declare the names); the per-launcher requires `GH_TOKEN` (launcherlib) and
`tui.sh`'s `TAILSCALE_AUTHKEY` (each single-reader; moving either means shipping the contract
for one reader — the deletion test kills it); provisioner-side store tooling (`keygate.sh`,
`modelsfile.sh`, `storebootstrap.sh`, `migrate-proxy-stage1.sh`) — they read the same
repo-relative locations but are not seam consumers and are outside the scan.

**Enforcement artifact (the plant).** `test/seamcontract.test.mjs`. It sources
`bin/lib/seamcontract.sh` for the expected values, then: (1) *negative scan* — the converted
consumers (`bin/lib/tpl/tui.mts.tpl`, `bin/lib/tpl/entrypoint.sh.tpl`, `bin/lib/tpl/Dockerfile.tpl`,
`bin/lib/tpl/Dockerfile.afk.tpl`, `bin/lib/parameterize.awk`, `bin/lib/afkslice.sh`, `bin/chief.sh`)
must carry no contract-owned literal outside a placeholder/reference — a re-declared mount path,
staging dir, outbox path, workspace prefix, or chief env name fails with a message naming
`bin/lib/seamcontract.sh` as the only declaration site; (2) *positive pins* — the rendered
`tui.mts` mount lines, the rendered entrypoint's stage lines, the wired `main.mts`'s outbox and
exclusion lines, and `seam_chief_run_args`'s output must equal the contract-emitted expectations
(the bytes the goldens already pin, checked against the contract rather than against hardcoded
test copies); (3) *vocabulary cross-pin* — every contract-declared forward name (chief required,
afk excluded) must appear on `FORWARDABLE_NAMES` in `.sandcastle/forwards.mjs`. Worked example
of red: re-hardcoding `/home/agent/.sandcastle-config` in `entrypoint.sh.tpl` instead of taking
the render value → scan flags the literal → test red, message says to change
`bin/lib/seamcontract.sh`. Worked example two: adding a 12th name to the chief's `-e` list
inline in `chief.sh` → scan flags the name outside the contract → red until the name is
declared in `seam_chief_static_env_names`.

**Guards before and after.** Before: npm test 1456 pass / 0 fail / 3 skipped; complexity 13/13,
A1 cycles 0; `graphscan` coupling as recorded in the ticket (envcheck Ca 7/Ce 0, launcherlib
Ca 2/Ce 5, afkslice Ca 1/Ce 6, interactiveslice Ca 1/Ce 3, chief Ca 0/Ce 2). After: same test
suite green with the deliberate re-points applied; renders byte-identical (diffed, not assumed);
census 80 unchanged; complexity rebaseline run via `npm run complexity:rebaseline` (never
hand-edited).
