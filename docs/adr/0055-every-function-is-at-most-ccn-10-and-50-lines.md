# ADR-0055: every function is at most CCN 10 and 50 lines

**Status:** Accepted · 2026-11-14 · issue #626 · amended 2026-11-14, #653: the five wiring sites are built, and decision 6's `LANDING_GATES` entry (with decision 7's second floor term) is withdrawn — the boundary inherits the step through its mandatory whole-tree gate, which runs every mirror step (see the #653 amendment at the bottom) · amended 2026-11-15, #658: the length ceiling is **50 lines**, decision 4's test-segment exemption is struck, and decision 5 carries one interim shrink-only ratchet that is deleted before #641 closes (see the #658 amendments at the bottom) · relates ADR-0047 (a did-not-run gate outcome is a failure), ADR-0033 (the local mirror is the floor), ADR-0044 (the launcher is the fifth floor token), ADR-0045 (the whole-tree gate is mandatory before every landing), ADR-0041 (a floor cell is a falsifiable claim about this machine), #622's census · amends the cleanup tickets' touched-file semantics (#623–#625) to whole-tree.

The repo has a complexity rule nobody enforces. `bin/lib/ccnscan.py` (#622) measures it — every function's CCN and length — but reports only: afkqueue reached twenty-one over-ceiling functions while every gate stayed green, because the rule lived in ticket prose and the cleanup tickets (#623–#625) judged only the files a diff touched. A shape rule that nothing refuses decays exactly as fast as the next hot function lands. The ticket's title is the finding: nothing stopped a new function from being as complex as the ones being cleaned up.

## Decision

1. **The rule, stated once.** Every function in the tree's scanned sources is at most **CCN 10** and at most **50 lines**, counted by `bin/lib/ccnscan.py`. CCN is 1 plus the decision points the scanner counts: `if`/`else if`, `for`, `while`, `do`, `case`, `catch`/`except`, ternaries, short-circuit `&&`/`||` (and bash's `-a`/`-o`/`[[`-internals), default-parameter ternaries, comprehension `for`s — across `.mjs`/`.cjs`/`.js`/`.ts`, `.sh` and `.py`. Length is the function's extent in source lines. Deliberately **not** counted: nesting depth, parameter count, token count — they correlate too loosely to spend a ceiling on. The ceilings are inclusive: a function *at* the ceiling is not over it.

2. **The definition is ours, not a tool's.** No installable scanner parses bash, and the repo's gate languages are mjs, sh and py; repowise reports severity markers over changed files, not per-function counts over the tree; and this host cannot install a Python package at all (no pip, no ensurepip, no venv) — which would turn ADR-0047 into a hard pre-push failure for every committer the moment the tool went missing. So the counting standard is one tracked stdlib-python file with a pinned fixture corpus, and "cannot run" means python3 is missing — the scanner is python3 plus a file the tree already carries.

3. **The gate judges the whole tree, never a diff.** `npm run ccn -- --fail` scans from the root; a new file is covered the moment it exists; a function is judged by what it is, not by which commit last touched it. The touched-file semantics the cleanup tickets used were a transition device for working down #622's census — they cannot guard a rule against *new* complexity, which is precisely this ticket's title. The `--` is load-bearing: `npm run ccn --fail` makes npm swallow the flag and the census silently pass over an over-ceiling tree — the ADR-0047 shape (a run that looks green and checked nothing); the gate, the workflow and the repair guides all carry the `--` form, and `test/ccnscan.test.mjs` pins the trap.

4. **The exclusions are definition, not debt.** `node_modules/`, `tmp/`, `coverage/`, `dist/`, `.venv/`, `__pycache__/`, `.git/`, `.scratch/`, `.repowise*/`, the vendored `vito/front-end/`, the rendered `.sandcastle/` twins (ADR-0003), and the fixtures under `test/fixtures/`. Tests are judged: a 90-line test double is the same failure as a 90-line production function, and the escape hatch a test-segment exemption offers is a hole the debt walks straight through — the scanner never implemented one, and #658 struck the ruling text that claimed it rather than build it (see the third amendment).

5. **The ceilings are absolute, and the single rebaseline that exists is interim.** `complexity` has `--rebaseline` because graph budgets are relative to a committed baseline; the ccn ceilings are absolute, so there is nothing to re-record. The rule is the code: a function over the ceiling is split in the change that added it, and the census's worst-first list is the work order. Any proposal to grandfather an exception is a deliberate edit to this ADR, never a flag. The one exception this ADR ever granted is the interim over-count ratchet of the third amendment — a count, not a list of exceptions, that exists only while the cleave wave pays the debt down and is deleted (with the ceiling going absolute) before #641 closes.

6. **The wiring is the standard five layers, and a did-not-run is a failure.** The mirror's `ccn` step (`verify-local.sh --only ccn`, python3-missing → SKIP lax / FAIL `--strict`), `.githooks/pre-push`'s `GATE_STEPS`, `.github/workflows/test.yml`'s `ccn` step (fail-fast, before the suite), `npm run gate`, and the boundary: a `ccn` entry in `LANDING_GATES`'s publish phase — a throwaway worktree at the publishable tree (the whole-tree gate's mechanics, ADR-0045), the mirror's ccn step `--strict`, hard-bounded, stateless (no fresh-pass record: the scan is seconds, so every landing re-runs it and a repair commit is re-judged immediately). A skip line beside a zero exit refuses (ADR-0047), a misconfigured gate refuses fail-closed, and a timeout is a refusal, never a skip. The scanner's own exit `2` — a body it cannot parse — is never a guess (#136): the tree is broken until the extent is findable.

7. **The floor joins the invocation budget.** The ccn gate's bound (120s) joins `boundaryFloorSecs`'s P3 term beside the shape gate's — the floor arithmetic the night report prints (#607) names it, so a night never starts a ticket it cannot land. It is the launcher floor's second hook-shared gate: the pre-push hook judges every committer's whole tree, the boundary re-judges the publishable tree before a night lands.

## Consequences

- **The census's over-count is the gate's green state.** Today: 108 files, ~2,360 functions, over=0 — the twenty #622 hotspots were all test doubles, and #658 struck decision 4's claim that they were exempt by a `test`-segment rule the scanner never implemented. The next over-ceiling function is a push refusal, not a ticket — or, while the ratchet of the third amendment stands, a rise past the recorded count.
- **The test-segment exemption was text, never code, and it is now struck rather than built.** The #622 scanner's skip set never contained `test`, so the ruling exempted 37 of the 53 functions its own gate refused — a divergence between an ADR and its executor that lasted from #626 to #658. Decision 4 now says what the scanner does, and ADR-0059's tests-are-judged ruling for files is the same reading for functions: a long test double is a long function, and the file ceiling will judge its file anyway.
- **The hook now runs four strict gates.** Push cost grows by one python spawn (~1s); the mirror's `--list` and the gates row carry the step, and `test/gatesmap.test.mjs` holds the row to the wiring both ways.
- **The npm flag trap is a standing hazard** for every hand-run of the gate command; the repair guides and the ADR pin the `--` form, and the owning suite proves both spellings over a hot fixture.

## Amendment (#653, 2026-11-14): the wiring is built, and the boundary inherits the step instead of carrying a fourth landing gate

Decision 6's five wiring sites were never built. #653 found the rule still prose: `verify-local.sh`'s
`STEPS` had no `ccn`, `GATE_STEPS` had no `ccn`, `test.yml` ran no `ccn` step, `npm run gate` named
none, and `LANDING_GATES` carried no `ccn` entry — `git log -S"ccn"` over those files returned
nothing. Meanwhile the census at the tip had seven over-ceiling functions in one file,
`.github/scripts/assertions-gate.mjs` (`maskJs` 24, `run` 12, `stepLexer` 12,
`regexAllowedAfter` 12, `resolveDeclaration` 11, `parseHunks` 11, `blockTitle` 11). The rule's decay
is the ADR's own prediction reproduced: no gate, seven new hotspots.

**What was built.** Split in two commits: the seven functions first, with the tree held to its own
judgment (the assertions suite green, the gate's CLI byte-identical over a 25-commit window, the
census at `over=0`) before any gate existed to judge it; the wiring second — the mirror's `ccn` step,
`GATE_STEPS`, `test.yml`'s fail-fast step, `npm run gate`, and the `ccn` row in
[`docs/architecture/gates.md`](../../docs/architecture/gates.md) whose owning suite is
`test/ccnscan.test.mjs`. The step runs `python3 bin/lib/ccnscan.py . --fail` from the root, whole
tree, never a diff (decision 3). The census is now 263 files, 7,917 functions, over=0.

**Decision 6's `LANDING_GATES` entry is withdrawn, and decision 7's second floor term with it.** The
boundary already runs this step: its whole-tree gate executes `CI=true npm run verify -- --all
--strict` — the mirror with no `--only`, hence every step in `STEPS` — in a throwaway worktree at the
publishable tree, on all three landing paths (fast-forward, throwaway rebase, reconcile merge), and
that gate is mandatory before every landing (ADR-0045). A fourth registry entry would open a second
worktree to scan the same tree twice and cost a second 120s slot for a scan that takes a second,
which is ADR-0033's one-executor rule read backwards. Two consequences are recorded rather than
papered over:

- **The verdict rides the whole-tree gate's fresh-pass record** (`.sandcastle/last-suite-pass.json`),
  keyed on the tested tree oid plus both tips. So a landing either scans the exact tree it lands or
  runs the whole tree again first — a landed tree is never unscanned. What the dedicated entry would
  have bought is re-running the *scan* on an unchanged tree, at the price of also re-running
  everything else it was already reusing evidence for; the tree-keyed record is the stronger judge of
  the two, because a CCN is a pure function of the tree's bytes.
- **A fourth entry would also need a refusal kind, and the kind routing is the argument against it.**
  `mergeBlockedLabel` sends every unrecognized kind to `ready-for-human`; a `ccn` kind would have to
  be added to the switch to keep the routing right, and the repair — split an over-ceiling function
  in the change that added it — is exactly the `ready-for-agent` shape the shape and suite gates
  carry. Not creating the entry means not risking a mechanically fixable split landing in a human's
  queue.

Decision 7's arithmetic is unchanged because nothing new runs at the boundary: the whole-tree term
already covers the scan, so a separate `shapeSecs`-style term would double-count a cost the boundary
pays once. The floor's named gates stay the shape, whole-tree and deep gates.

**The census's over-count is still the gate's green state, and it is now enforced rather than
reported.** The hook's `GATE_STEPS` carries six steps; push cost grows by one python spawn (~1s) over
the whole tree, which is the cheapest step in the list.

## Amendment (#658, 2026-11-15): the length ceiling is 50 lines, and decision 4's test-segment exemption is struck

**50, not 100, and the same unit as the file ceiling.** ADR-0059 set the per-file ceiling at 150
physical lines; decision 1's function ceiling was 100, so the two shape ceilings of the same tree read
in two different sizes. #641 ruled them into one unit and this amendment carries it: a function's
extent in source lines, at most **50**. Everything else in decision 1 is unchanged — the unit, the
inclusivity of the edge (a function *at* 50 is not over it), and the deliberate refusal to count
nesting, parameters or tokens.

**Why it could not simply flip, and what was measured.** At `7247e2b`,
`python3 bin/lib/ccnscan.py . --lines 50 --fail` reports `over=53` across 38 files (the four longest:
`bin/lib/afkslice.sh:49 afkslice_write_wiring_awk_queue_loop` 97, `bin/init-repo.sh:340
print_done_banner` 95, `test/keygate.test.mjs:63 sandbox` 95, `test/afklive.test.mjs:112 harness` 91). Decision 5's absolute gate with no state would have
red every committer's tree and refused every landing until the cleave wave finished — the failure this
amendment's second half exists to avoid. 51 of the 53 sit inside files already over ADR-0059's ceiling,
so they ride the cleave children (#659–#668) rather than needing work of their own; the two in files
already under 150 are `test/regenerationparity.test.mjs:41 regenerateMain` (82) and
`herdr/src/herdr-broker-context.mjs:40 createContext` (77).

**Decision 4's test-segment exemption is struck, because it was never code.** Decision 4 claimed
"every path under a directory named `test`" leaves the census, and this ADR's own consequences claimed
the twenty #622 hotspots were exempt by that rule. The scanner never implemented it: `SKIP_DIR_NAMES`
has carried no `test` entry since #622, and a 122-line function in `test/double.mjs` is refused by the
shipping gate today. The divergence is resolved toward the scanner and toward ADR-0059's
tests-are-judged ruling for files, for three reasons. A test file is judged at 150 lines, so a
90-line function inside one is legal only until the file is split — the exemption would have bought a
single cleave's worth of deferral. An exemption keyed on a directory name is a grandfather list by
another name, which is decision 5's own argument against named allowances. And the tickets that sized
this wave (#641, #658, #659) all assumed tests are judged. `test/ccnscan.test.mjs` now pins both
halves: a `test/` source is in the census, and an over-ceiling function in one is refused.

## Amendment (#658, 2026-11-15): the interim ratchet — a count, deleted before #641 closes

While the cleave wave runs, decision 5's absolute ceiling is enforced through a **shrink-only
over-count ratchet**. `.functionlength-baseline.json` at the root records one integer, `{"total": N}`,
the number of functions the landing tree carried over the ceiling; the scan refuses when that count
*rises* past it and passes while it holds or falls. `--rebaseline-functions` rewrites it and can only
lower it — a raise needs the explicit `--rebaseline-functions --reset --grew-because "<why>"` pair,
which prints the totals it accepts, exactly the ceremony ADR-0059 decision 4 and ADR-0061 define for
the file baseline. **CCN 10 is never ratcheted.** The record holds length debt only: a function over CCN 10 is refused
whatever the total says, so the interim count cannot launder a complexity offender. The census line
says which is which — `files=… functions=… ccn-over=K length-over=L recorded=M` — because the two
counts are judged differently: K is absolute and M never covers it, L is what the ratchet holds. The
founding total is **53**, recorded at the landing tree (`7247e2b`, ADR-0063) in that ceremony's own
form; the reason printed with it names the wave.

**Why a count and not a list.** The file baseline keys on a path because a file's path is stable
across the split that pays it down. A function's identity is not: the landing that fixes a 90-line
function *is* the landing that removes it, renames its pieces, or moves them to another file, so an
entry keyed on a name or a starting line would go stale on the very landing it exists to record, and
every cleave child would spend its rebaseline diff replacing stale entries. The count cannot go stale,
and it is sufficient for the hazard this ratchet is for: the tree cannot acquire a long function
without the count rising, while `ccn` ≤ 10 stays absolute over every function and ADR-0059's 150-line
ceiling stays absolute over every *new* file — so a new 300-line function in a new module is refused
twice before the count is ever consulted.

**The missing-baseline rule is not a hole.** A baseline that is absent is no refusal while the tree is
clean — there is no debt for it to hold — and it is an exit `2` refusal, never a pass, when functions
are over the ceiling and no recorded total holds them. A provisioned repo or a fixture tree therefore
needs no seeded baseline to pass, and deleting the baseline cannot be a way to raise the ceiling
(ADR-0061's amendment, applied here).

**The sunset is a condition, not a wish.** The ratchet and `.functionlength-baseline.json` are deleted,
and the ceiling goes absolute at 50, when the census reports `length-over=0` — the last act of the cleave
wave, before #641 closes. A baseline that outlived the wave would be a permanent grandfather list,
which is the one thing decision 5 forbids; the ticket that deletes it is a blocker on #641 so the
condition cannot be dropped.

**One landing cost, recorded.** The mechanism lives in the gate's own scanner, and
`bin/lib/ccnscan.py` grew from 1,322 to 1,390 lines to hold it — refused by ADR-0059's file ratchet
until the landing recorded it with `--rebaseline --reset --grew-because`, raising the file baseline's
total from 76,577 to 76,645. #659 cleaves that file; the growth is a down payment it pays off.
