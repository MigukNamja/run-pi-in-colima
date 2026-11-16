# The verification design for an AFK invocation — the P0→P4 picture (#596, #598)

**Status:** the design of record for the overnight-run verification epic (#596). The accepted
decisions live in [ADR-0052](../adr/0052-the-launchers-verification-shape.md), which amends
[ADR-0014 §1](../adr/0014-gated-non-ff-reconcile-merge.md) (rebase joins as the boundary's third
landing path), [ADR-0043](../adr/0043-verification-is-a-four-rung-ladder.md) (rung 3's two
executors are named `system-min` and `system-full`) and [ADR-0049 row
8](../adr/0049-the-shared-node-modules-carries-every-platform.md) (the image build is a second
writer, scoped to the container's own `vito/front-end/node_modules`). This note carries what an
ADR's Decision section cannot: the whole P0→P4 picture, the vocabulary, and the decisions table
with the reason that settled each decision. Tickets in this epic cite this file instead of
restating it.

## The problem the design answers

An overnight invocation (`bin/afk.sh` driving the queue loop, `AFK_MAX_MINUTES` default 720)
spends hours producing work whose verification is asymmetric today. The landing end is the
best-gated path in the repo — the shape gate (⓪, ADR-0042), the whole-tree gate (⓪′/③, ADR-0045)
and the deep gate (③′, ADR-0046) all refuse a landing — but the launch end proves only the host:
docker, the credential-proxy store, the image build and its smoke battery, the single-flight lock
(ADR-0044's scope boundary). Nothing verifies the environment the sessions will run in before the
first session starts, so a broken sandbox surfaces at that session's first suite run — or at dawn,
when the boundary refuses the batch the run spent the night producing. And when main moves
mid-run, the boundary's only landing path is a merge commit per landing — the gated reconcile
merge — for what is usually a clean, conflict-free divergence.

The design makes the invocation's verification symmetric at its two ends and cheaper in its
routine case:

- **Both ends run the landing form** — one executor at each end, each verdict platform-qualified;
- **The launch end gains a container probe** with named verdicts and container-only waivers, so a
  broken run fails in its first minutes instead of at dawn;
- **The landing end gains rebase-before-reconcile**, so a moved main costs a linear fast-forward
  when the rebase is clean and the proven reconcile machinery when it is not.

## The P0→P4 picture

One invocation meets five verification phases, ordered by when the run meets them. P0/P1 run once,
at the launch end; P2 runs per ticket; P3/P4 run once per landing — and the boundary syncs after
every session, so a multi-ticket invocation pays P3/P4 per ticket, exactly as it does today.

| Phase | End | When | What runs | Verdict and consequence | State |
|---|---|---|---|---|---|
| **P0 — launch preflight + host baseline** | host | once, before the container exists | `bin/afk.sh`'s preflight: docker + the credential-proxy store (the key gate's module), build-if-needed + the image smoke battery (the image is human-authored — no session edits it and no repair path rebuilds it, [ADR-0058](../adr/0058-the-image-is-human-authored.md)); then `startupGuard`'s git preflight + the single-flight lock; then **#601's host baseline** — `system-full`/`host-macos` at the host branch tip, before any session | the preflight refuses the launch — judges the host, not a diff (ADR-0044's scope boundary); the **baseline answers in four verdicts** — `green` / `red-suite` / `red-capability` / `unknown`, an `unknown` retried once — and any non-green stops the night before the first pick, with the record and captured output as evidence and the night still ending in a report; **a `red-suite` baseline files the repair its own issue and buys the invocation's one repair run (#606)** — its landing is the boundary's green run, and no re-baseline runs that night | the preflight exists today; **the baseline is new — #601; the repair run is new — #606** |
| **P1 — container probe** | container | once, after the sandbox exists, before the first session | **`system-full`** inside a throwaway probe container (`afk/probe-<stamp>-a<N>` from the judged tip, the sessions' setup hooks, torn down after the verdict) — the landing battery, whose `deps` step is the one provisioning definition; platform-qualified; container-only waivers read from `probe-waivers.json` | `green` / `green-modulo-waivers` / `red` / `unknown`; an `unknown` gets one retry and a second `unknown` is `red`; a `red` ends the invocation before the first session, with the captured output as evidence, the census-diffed **differential** (a container-only failure is reported container-only, never a ticket suite red), the record `.sandcastle/container-probe.json`, and one outbox artifact `.sandcastle/outbox/probe.md` carrying both platform-qualified verdicts and both durations; **a `red` whose failing steps include a `fail` files the repair its own issue and buys the invocation's one probe-red repair run (#627)** — a green landing on it is followed by exactly one re-probe of the repaired tree, and a second red stops the night | **landed — #602; the repair run and its one re-probe — #627** |
| **P2 — session verification** | container | per ticket, inside the session | the ladder, stated by the session contract (#603): rung 1 — the ticket's own tests (a change to a surface adds or updates its test — stated, not enforced: no gate or report line claims it); rung 2 — `npm run verify`, the change-scoped mirror: the touched domains' suites plus the always-run cross-domain contract group; gate — `npm run gate` after committing, with the shape-gate re-run duty (ADR-0042's session-contract layer). Whole-tree runs belong to the invocation, never the session | the session keeps committing fixes until green and records the verdict in the outbox note; the boundary re-judges everything at P3 | exists today (the session contract) |
| **P3 — landing-candidate test** | host | per landing, before any ref moves | the boundary's gates over the **landing candidate** — the tree that would publish: the staging tip (fast-forward path), the rebased tree (rebase path), the materialized merged tree (reconcile path). Shape ⓪; whole-tree ⓪′/③ (**`system-full`**, never waived); deep ③′ at the ticket threshold | a red refuses the landing — refusal kinds `shape` / `suite` / `deep` into the merge-blocked machinery, nothing published; on a **declared-red** launch (a probe still red after the one repair) one more check joins the sequence before any ref moves — the container's failing set on the exact candidate against the launch's recorded set, refusing with kind `container` when it grew (#627) | exists today (ADR-0042/0045/0046); this epic adds the rebased tree as one more candidate shape |
| **P4 — the landing** | host | per landing, after P3 is green | publish: fast-forward (routine), **rebase-then-fast-forward** (main moved, the rebase clean), or the gated reconcile merge (the fallback — ADR-0014's four gates); `onLanded` fires once; the staging branch is deleted only after the merge lands (#162) | main never moves for an unverified tree; every refusal leaves the tree exactly as the preflight found it | exists today; this epic adds the rebase path |

Both ends run the landing form: P1 runs `system-full` in the container (waivers allowed), P3 runs
`system-full` on the host (never waivable). The platform qualifier keeps the two verdicts from
being confused — the probe's green is launch evidence about the container, the boundary's green is
landing evidence about the host, and neither substitutes for the other. #601's host baseline is
the same landing form at a third point — `system-full` on the host at the launch end, over the
host tree itself. Its green is launch evidence about the tree the sessions share: the boundary's
whole-tree gate installs its own throwaway worktree, so a gate pass never proves the host tree the
sessions actually run in (a different runtime earns a different verdict — the qualifier rule).

## The vocabulary

**`system-min`** — the [system](../../GLOSSARY.md) rung's minimal executor: `npm test`, the whole
tree's offline suite, nothing else (ADR-0043 rung 3, named by ADR-0052). The cheapest whole-tree
claim a run can make — the form a residual repair proves (the absorb/repair path's "suite green"),
and the whole-tree check a session runs when the mirror's gates are out of its scope. It is **not**
the landing form and **not** a whole verification: no mirror gate runs inside it, so a green
`system-min` alone never authorizes a landing, a publish or a probe verdict.

**`system-full`** — the system rung's landing-form executor: `CI=true npm run verify -- --all
--strict` — every domain's suite plus the mirror's gates, a tool that cannot run failing its step
(ADR-0045's executor verbatim, ADR-0047's strictness). The one form both ends run. It is **not**
the working-edit form (an edit under development pays rung 2) and **not** waivable on the host —
the only waivers in the design are container-only, read by the P1 probe and never by P3/P4.

**The platform qualifier** — every verification verdict carries the runtime that earned it:
`@host` (the launcher host) or `@container` (the AFK sandbox), written `green@container`. A
verification claim without its qualifier is incomplete. No verdict transfers across the qualifier:
the same executor on a different runtime is a different check — the macOS host and the linux
container disagree about GNU and BSD, the divergence ADR-0033's macOS job exists to catch — so
`green@container` never implies `green@host`, and only the host's verdict lands anything.

**The probe verdicts** — the P1 probe answers in exactly four words:

- `green` — every step the executor ran passed; no waiver consumed.
- `green-modulo-waivers` — every step passed except steps an unexpired waiver excuses; the verdict
  names the waivers it consumed.
- `red` — a step failed that no unexpired waiver excuses; the invocation ends before the first
  session.
- `unknown` — the probe could not produce a verdict (a harness failure: a timeout, a crash, a lost
  capture); never read as a pass — **one retry**, and a second `unknown` is `red` (any other retry verdict stands).

**The baseline verdicts** — the P0 host baseline answers in its own four words (#601), the probe's
shape at the host runtime:

- `green` — every step the executor ran passed.
- `red-suite` — a step failed for real; the failing domain is parsed from the transcript and named
  on the baseline line.
- `red-capability` — a step cannot run on this host; #570's `capability` routing parses the
  anchored `install <hint>` line, so a missing tool is never a `red-suite`.
- `unknown` — the baseline was killed at the bound or could not spawn, with no named cause; **one
  retry**, and a second `unknown` stands as `unknown` — treated as red.

Any non-green verdict stops the night before the first pick: no ticket session starts on an
unchecked tree until the repair path has run. The classification is #570's, not a second system —
`red-suite` is session-repairable (`ready-for-agent`), `red-capability` and `unknown` are not
(`ready-for-human`) — carried by the merge-blocked machinery when a strand exists, and by the
record plus the baseline line when it does not.

**The main-red repair run (#606)** — a `red-suite` baseline does not merely stop the night; the
launcher files the repair its own dedicated issue (labeled per the failure area — `ready-for-agent`,
per #570's suite routing; a `red-capability` baseline files nothing agent-actionable, it reports
and stops) and buys exactly **one repair session per invocation**, before any pick. The session's
prompt is the baseline's failing evidence — the failing domain, the failing steps, the failing
tests with their reasons parsed from the captured transcript, and the install lines filtered out as
capability (a step that cannot run here is a host tool gap, never a suite failure to chase) — and
it pins the subject vocabulary: repair commits read `main-red: <what changed>`, never a `#<n>:`
subject, because closure derives from `#<n>:` prefixes and a borrowed number would silently close a
ticket the workaround only patched. The repair lands only through the boundary's whole-tree gate —
the same whole-tree gate as anything else, judged by the same run; it may change main and is judged
like any landing. No re-baseline runs tonight: the boundary's green run is the evidence, and the
next night's P0 baseline re-judges the tree anyway (P3 then runs labelled diagnostic). A repair
that does not go green lands nothing — no publish — and one comment on its own issue carries the
refusal; the issue stays open as an ordinary ticket.

**The probe-red repair run (#627)** — the P1 counterpart, and the same shape: a `red` probe whose
failing steps include a `fail` (never a `capability` — an image gap is a human's rebuild, not a
session's) files its own issue (`AFK container probe is red — <step>`, body tagged
`<!-- afk:probe-red -->`, `ready-for-agent`) and buys the invocation's **one** probe-red repair run,
outside the ticket budget and capped the same way: `probeRepairUsed` makes it unavailable to any
later red, and only the phase that saw it can spend it. The prompt carries the probe's own
comparison — the failing steps, each step's host-vs-container differential, the failing tests parsed
from the captured transcript, and the install lines filtered out as capability — and it pins the
same subject vocabulary: `probe-red: <what changed>`, never `#<n>:`. The repair lands only through
the boundary's whole-tree gate; a green landing counts as `landed`, and the repair issue stays open.
The re-probe is this phase's one exception to decision 3: after a green landing the container probe
runs **once more** on the repaired tree, because the container's verdict is the very claim the
repair exists for and only the container can make it. A green re-probe proceeds to the pick; a
second red stops the night naming both verdicts and the repair issue — the repair did not fix the
container, so no ticket session writes in it. A refused or empty repair stops the night with one
refusal comment on the repair issue. `capability` red, a misconfigured gate and an `unknown` treated
as red file nothing and spend no session — they stop as they did before.

**Waivers and the computed floor** — a waiver excuses one named step of the container probe, and
carries three fields: the **reason** (what cannot run there, and why), the **ticket** (the issue
that owns the debt), and the **expiry** (a date; an expired waiver is not a waiver — the step's
failure counts). Waivers are **container-only**: the host's P3/P4 never read one. The probe's
**floor is computed, not hardcoded**: at probe time, the floor is the executor's own step set minus
the steps unexpired waivers excuse. A hardcoded list would drift the moment the mirror's step set
changes — a gate joins, the probe never runs it, and the launch end greens what the landing end
refuses — while computing the floor from the executor keeps the probe's floor equal to the
landing's floor by construction, minus named waivers.

## The invocation deadline and the boundary floor (#607)

The wall clock (AFK_MAX_MINUTES) checked between sessions is only half the boundary condition. The
other half is that the boundary itself takes time — P3's gates over the landing candidate plus P4's
publish — and a night that spends its last minutes starting one more ticket session leaves that
session's landing to race the deadline. #607 makes the deadline the whole rule: the invocation
computes a **boundary floor** — the boundary's remaining worst case — and treats
`(deadline − floor)` as the last moment a ticket session may start.

**The floor is arithmetic over measurements, never a pinned number.** Its whole-tree term is the
worst host whole-tree run this invocation has actually measured (the P0 baseline's
`durationSecs`, or the candidate's fresh host run when one exists); when nothing has been measured
yet, the whole-tree gate's own bound stands in. P3's remaining worst case is the shape gate's
bound, plus one whole-tree run, plus the deep gate's bound **when the deep test is remaining** —
deepGateRequired at the loop's own threshold, counting landed tickets, pending staging subjects
and the session about to run, or an existing `.sandcastle/deepRequired` marker. P4's remaining
worst case is **exactly two whole-tree runs**: a rebase attempt that loses the race (the rebased
tree's publish run), then the reconcile fallback (the merged tree's publish run) — decision 11's
"one rebase attempt, then the reconcile merge" is what makes the number two rather than unbounded.
The floor's value and its full arithmetic are printed, not implied: the night report carries the
line (`floor: Ns = P3 ... + P4 ...`) and the sentence naming where the whole-tree measurement came
from.

**Two gates on the same clock.** P2's session-start check refuses to start a ticket session that
could not finish before `(deadline − floor)` — the stop names the floor and the seconds left, and
is a natural end (exit 0). The pre-existing between-sessions wall-clock check stands unchanged
behind it: once the deadline itself passes, the night ends the way #581 defined. A floor stop
first pays a pending resync (the boundary's own retry duty) before stopping, and names any queued
retry, repair or absorb session it is leaving unstarted. The same reserve covers the launch-end
phases: when the remaining budget cannot fit the floor, the landing-candidate phase — diagnostic
by charter — is skipped, never allowed to eat the boundary's reserve.

**One report per night.** Every invocation exit — deadline, floor, drained queue, refusal, crash —
writes `.sandcastle/outbox/night.md` (deterministic, one file per invocation, the outbox note
mechanism's directory): the deadline and the floor's arithmetic, each phase's verdict or skip
reason (P0 baseline, P1 probe, the landing candidate, P2's session counts, P3/P4's landings and
any inherited strand), the tickets landed with their landing shas, the probe differential,
the waivers applied, and the stop. Deadline expiry is a natural end whose summary line names which
phases ran and which were skipped; the report is where the differential and the waivers live for
the human who reads the morning after — ticket comments stay reserved for the moments a human must
act.

## The settled decisions — and the reason that settled each

| # | Decision | The reason that settled it |
|---|---|---|
| 1 | Both ends run the landing form (`system-full`): P1 in the container, P3 on the host. | One executor, one floor. Two verification vocabularies would drift apart in exactly the way the gates inventory exists to prevent (ADR-0034); the probe's job is to predict the landing verdict, and a weaker probe lets the run spend the night producing work the boundary refuses anyway. |
| 2 | Every verdict carries the platform qualifier (`@host` / `@container`). | The same commands verify different things on different runtimes — the GNU-vs-BSD lesson behind ADR-0033's macOS job. A container green is launch evidence, a host green is landing evidence; transferring either is the false-confidence case the design exists to kill. |
| 3 | The probe runs once per invocation, after the sandbox exists, before the first session — plus, and only, one re-probe of a tree a probe-red repair just landed. | The run's cheapest failure is its first minutes: the invocation's budget is hours (default 720), and an environment red at minute two must not be discovered by session one or at the boundary at dawn. Per-session re-runs would double the whole-tree cost per ticket for an environment that does not change between sessions. The single exception is the repaired tree (#627): the red verdict that bought the repair is a claim about the container, and only the container can withdraw it — a second red does not stop the night (decision 17), but it declares the night red, and only the boundary's own container check stands between that night's work and main. |
| 4 | The probe answers in four verdicts: `green`, `green-modulo-waivers`, `red`, `unknown`. | A binary verdict conflates "a check failed" with "the harness failed" — the launcher acts differently on each — and a waiver-covered pass must be visible as such, or waivers become silent skips (the #191 lesson: a verdict names what actually happened). |
| 5 | `unknown` → one retry → a second `unknown` is `red` (any other retry verdict stands). | `unknown` is usually transient (a startup race, a lost capture); one bounded retry separates flake from breakage. A retry ladder hides a systemic red — an environment that cannot answer twice will not answer for the sessions either — and burns the budget the probe exists to protect. |
| 6 | Waivers are container-only; the host end never reads one. | A waiver on the landing path would be a sanctioned skip exactly where no human is reading — ADR-0047 ruled that outcome a failure at a gate. The waiver exists to excuse what the container legitimately cannot run (the starting census #599 confirmed and recorded against the image: gitleaks, actionlint and repowise are all baked — each pinned, checksum-verified and PATH-asserted by the image's own build and smoke battery — so the probe's starting expectation is a waiver-free run, and a `workflows`-shaped waiver would mean the image build lost its actionlint, which the build itself refuses), never what the host must prove before publishing. |
| 7 | Each waiver carries reason + ticket + expiry. | A waiver without a reason is a silent skip; without a ticket it has no owner; without an expiry it is permanent debt posing as temporary. The expiry forces the debt back into view: an expired waiver turns the step's failure back into a `red`. |
| 8 | The probe's floor is computed: the executor's step set minus unexpired waivers, at probe time. | The mirror's step set is pinned to its wiring (ADR-0034) and changes; a hardcoded floor goes stale in exactly the change that matters — a gate joins, the probe never runs it, and the launch end greens what the landing end refuses. Computing the floor makes probe floor = landing floor by construction, minus named waivers. |
| 9 | P3 tests the landing candidate — the tree that would publish — never "the branch tip" in the abstract. | The landing's evidence must describe what lands. The candidate is the staging tip (fast-forward), the rebased tree (rebase path) or the merged tree (reconcile); base movement invalidates a tested tip — ADR-0045's re-probe rule, unchanged. |
| 10 | The boundary rebases first: rebase `afk/staging` onto the frozen main tip in a throwaway worktree, test the rebased tree detached, move the branch only on green, then fast-forward main. | The routine moved-main case is a clean divergence; a rebase lands it linearly at fast-forward cost, and the staging branch is host-local (never reaches origin — #267's directive 5), so re-branching it orphans nothing. Moving the branch only after the rebased tree passed keeps ADR-0045's invariant — main never moves for an unverified tree — and `afk/staging` only ever points at work whose landing form passed. |
| 11 | One rebase attempt, then the gated reconcile merge; stashing, resetting and force-merging stay forbidden. | A conflicting rebase is the case the reconcile's four gates already own (the read-only `merge-tree` pre-check, the suite gate on the merged tree, the hook-active merge) with refusal machinery wired; a rebase retry loop would re-derive that policy a second time. Stash/reset/force-merge touch host state the sync cannot account for — the preflight refuses a dirty tree instead (host-tree hygiene) — and main's published history is never rewritten. |
| 12 | The P0 baseline reuses #570's `capability`-vs-`suite` classification instead of a second vocabulary. | The launcher already routes every refusal by kind into the merge-blocked machinery; a second classification system would need its own repair path and would drift from it exactly when a host is red at dawn. (#601) |
| 13 | A red baseline stops ticket sessions but never refuses the launch: the night still ends with a report. | The baseline's job is to keep the night from writing on an unchecked tree, not to hide the night: the record, the one baseline line and (when a strand exists) the merge-blocked bug are the report, and the decision they ask for belongs to the human the labels name. (#601) |
| 14 | The baseline's 5-minute target reports and never refuses; two consecutive overruns open one issue. | The target is a cost budget, not a correctness gate — a slow-but-green host is still verified per landing. Counting keeps the cost visible (a nightly launch end that takes half an hour is a debt), and one issue per pair keeps it from becoming noise. (#601) |
| 15 | The invocation's deadline minus a computed boundary floor is the last moment a ticket session may start; the floor is P3's remaining worst case plus P4's two whole-tree runs, recomputed from this invocation's measurements. | The deadline alone lets a last-minute session eat the boundary's time and strand its own work past the deadline; the floor reserves the boundary's worst case first. Measuring the whole-tree term (the baseline's or candidate's host run) keeps the floor honest as the tree's cost changes — a pinned number would drift exactly when the suite grows — and P4's two comes from decision 11: one rebase attempt, then the reconcile fallback, never a retry loop. The arithmetic is printed in the night report so a human can audit the reserve, not trust it. (#607) |
| 16 | Every invocation exit writes one deterministic night report (`.sandcastle/outbox/night.md`); ticket comments stay reserved for human-action moments. | A night that ends early must still say what ran, what was skipped and why — the summary line is ephemeral, the report is the artifact the morning reads. One file per invocation (overwritten) stays deterministic; the differential and the waivers already had an artifact shape to follow (probe.md). (#607) |

| 17 | A repair that does not turn the container green does not end the night: the launcher **declares** the launch red (the failing steps and the parsed failing test names, recorded to `.sandcastle/known-container-red.json`) and the night keeps working — but the boundary runs the container gate on the exact landing candidate before any ref moves and **refuses the landing (kind `container`) when the failing set grows** beyond the declared one. | Ending the night spends no work on a container that is already known-bad; publishing silently spends main on it. The declared set is the only comparable thing the launch has, and it must be keyed on both steps and parsable test names — a step is coarse enough that a new failing test inside an already-red step would read as "not worse". The check is an *additional veto* on the exact candidate, never an authorization: the host whole-tree gate still decides publication (decision 1's platform qualifier — a container green is launch evidence, a host green is landing evidence), so a red host gate is never overruled and no waiver reaches the host path (decision 6). Anything the check cannot answer — no commit, no verdict, a crash, a missing baseline — refuses, because "I could not tell whether it got worse" is not "not worse". Refusals ride the ordinary merge-blocked machinery with kind `container` → `ready-for-agent` (#570's suite-shaped routing). (#627) |
| 19 | The landing candidate is an entry NOTE, not an entry block: a container-red candidate tree is declared red (the same `.sandcastle/known-container-red.json` set a probe-red repair leaves, #627), the sessions start, and a landing is refused only when the container's failing set grows beyond it — a host-only candidate failure has no container set to compare against and still refuses. | The launch phases exist to tell the night what it is working on, not to decide whether work happens at all: a red the boundary cannot compare is a red nothing can be judged against, and stopping on it spends the night with zero sessions. Keying the entry ledger on the candidate tree — the tree the strand actually publishes — is what makes an entry red comparable to a landing red; keying it on main makes every failure the strand introduces look brand new. The host whole-tree gate keeps deciding publication: the declared set is an additional veto, never an authorization. |
| 18 | The image is **human-authored**: no unattended session edits the Dockerfile, the install set or the smoke battery, and no repair path rebuilds the image on a session's verdict. A `capability` red keeps its routing — a `ready-for-human` bug carrying the probe's census, the night stopped — and the invocation's one repair session stays suite-shaped. | The definition is a program the **host** executes (a `docker build` whose `RUN` lines run as root with build-time egress), and ADR-0020's boundary trusts the host and not the container; an edit that adds a tool and an edit that un-pins a checksum are the same shape of diff, so the floor would be the session's own file; and a rebuild is a permanent upgrade every later night inherits, where a lost tool costs one night. Making the image session-editable to make a tool loss self-healing buys a bounded nightly failure for an unbounded trust change — the trade refused here, with the missing enforcement (a refusal naming the image paths) left to its own ticket rather than claimed. (#628, ADR-0058; the refusal filed as #651) |

## The landing-candidate pre-verification (#604)

The P3 boundary gates above run per landing, during the loop. #604 adds the launch-end counterpart:
once per invocation, after a green P0 baseline and a green P1 probe and before the first pick,
`runLandingCandidate` pre-verifies the whole tree the night's first landing would publish — the
**landing candidate** (decision 9's tree, at the launch end). The candidate is the staging tip when
main hasn't moved; when main has moved it is staging rebased onto main's frozen tip (decision 10's
rebase), computed on a detached HEAD in a throwaway worktree — the phase never moves a ref, and a
conflict skips it, named, leaving the merge to the boundary's reconcile path (decision 11). Both
ends run the landing form over the candidate, container first (cheap failures surface first): the
container run reuses the probe gate and sandbox provider; the host run is the boundary's own
executor (`runCandidateHostGate`), which reuses `.sandcastle/last-suite-pass.json` when the tested
tree and both tips are unchanged and records the pass on green — so the boundary's own gate reuses
the evidence, only for that exact tree. The night is bounded to 3 whole-tree executions (a
container red pre-empts the host run), and only failures absent from the P0/P1 censuses are
addressed — pre-existing failures ride the record, the launch's waivers own them. Every verdict is
labelled `diagnostic`: the candidate run predicts, never authorizes — the boundary's own pass stays
the authority — and a `container unverified` verdict (the P1 `unknown` shape at the candidate) is
recorded, never read as green.

## Parking an unlandable strand at the boundary (#710)

The landing unit is the strand, so one commit the launcher may not land blocks every ticket above it. After a refused boundary the queue judges the refusal with `refusalBlame` against the session's recorded start tip; an `own` verdict with kind `untraceable` or `capability` parks the session's commits on `afk/parked/<ticket>` and resets `afk/staging` to the start tip (or deletes it when none existed). Every other kind and verdict keeps today's path: coverage stays repairable in place, an `inherited` or `unattributed` verdict moves nothing. The ref move is journaled first and reconciled at startup. A parked branch re-enters the P3/P4 boundary against current main when landed, so its whole-tree, shape and coverage verdicts are never inherited from the session that produced it. Parking runs on the normal session boundary only; the failed-session cleanup path (`landFailedSessionWork`) still keeps the strand on staging.

## What lands with the wiring, and what cites this

This file and [ADR-0052](../adr/0052-the-launchers-verification-shape.md) land the design only: no
code changes — `bin/afk.sh`, `afk-run/src/afksync.mjs`, `domains.json` and the image are
untouched. The gates inventory's rows for the probe and the rebase path land with the tickets that
write their wiring, per ADR-0034's pinned-table rule and ADR-0043's ordering constraint (a
boundary gate ships before or with the per-ticket change). The vocabulary is pinned where the repo
pins vocabulary — `test/glossarystructure.test.mjs` gained `system-min` and `system-full` with this
ticket. Every later ticket in this epic cites this note's picture and decisions table instead of
restating them.

## The provider-set render and the preflight (#711)

A provider-set change makes `bin/init-repo.sh` rewrite the tracked `.sandcastle/main.mts` and `.sandcastle/tui.mts` (one `delete process.env.<KEY>;` per declared provider key). The render must stay live — discarding it exposes the key to the agent env — and it must not block the launch.

- **Recognition is by content, as a pair.** `afksync_preflight` passes a dirty tree only when the whole dirty tracked set is a subset of those two files (unstaged edits) and both files are byte-identical (`cmp`) to a fresh regeneration. Any extra dirty path, one differing byte, a render that matches only one file, or a regeneration error refuses with the unchanged "uncommitted changes" message.
- **The regeneration runs HEAD's renderer.** `git archive HEAD bin tui-run/src comment-gate` goes to a temp dir; the stock `sandcastle init` (the installed CLI, which must equal `package-lock.json`'s pinned version at HEAD) runs offline in another; `afkslice_parameterize_main`, `afkslice_wire_main` and `render_tui_entry` from the archive run in a throwaway git repo. A renderer edited in the working tree is never what judges the render. The model ref, thinking level and image tag come from HEAD's committed `main.mts`; the provider keys come from `~/.pi/agent/models.json` (host home, outside the repo mount and every session's reach; there is no override — tests point `HOME` at a fixture). A repo whose HEAD carries no renderer (a provisioned repo) recognises nothing.
- **Landing and commits.** Sessions work in worktrees cut from HEAD and never see the host-tree render; the end-of-run merge fails by git's own refusal only if a landing must rewrite those two files. The #270 regeneration guard, the service-folder twin guard and the tui render golden compare the **committed** bytes (`test/lib/committedbytes.mjs`, `git show HEAD:<path>`), so the recognised render never fails the landing suite. No AFK path stages the render; a manual commit is exempt by design (ADR-0016), and committing it needs the frozen-fixture pins updated first.
