# ADR-0055: every function is at most CCN 10 and 100 lines

**Status:** Accepted · 2026-11-14 · issue #626 · amended 2026-11-14, #653: the five wiring sites are built, and decision 6's `LANDING_GATES` entry (with decision 7's second floor term) is withdrawn — the boundary inherits the step through its mandatory whole-tree gate, which runs every mirror step (see the amendment at the bottom) · relates ADR-0047 (a did-not-run gate outcome is a failure), ADR-0033 (the local mirror is the floor), ADR-0044 (the launcher is the fifth floor token), ADR-0045 (the whole-tree gate is mandatory before every landing), ADR-0041 (a floor cell is a falsifiable claim about this machine), #622's census · amends the cleanup tickets' touched-file semantics (#623–#625) to whole-tree.

The repo has a complexity rule nobody enforces. `bin/lib/ccnscan.py` (#622) measures it — every function's CCN and length — but reports only: afkqueue reached twenty-one over-ceiling functions while every gate stayed green, because the rule lived in ticket prose and the cleanup tickets (#623–#625) judged only the files a diff touched. A shape rule that nothing refuses decays exactly as fast as the next hot function lands. The ticket's title is the finding: nothing stopped a new function from being as complex as the ones being cleaned up.

## Decision

1. **The rule, stated once.** Every function in the tree's scanned sources is at most **CCN 10** and at most **100 lines**, counted by `bin/lib/ccnscan.py`. CCN is 1 plus the decision points the scanner counts: `if`/`else if`, `for`, `while`, `do`, `case`, `catch`/`except`, ternaries, short-circuit `&&`/`||` (and bash's `-a`/`-o`/`[[`-internals), default-parameter ternaries, comprehension `for`s — across `.mjs`/`.cjs`/`.js`/`.ts`, `.sh` and `.py`. Length is the function's extent in source lines. Deliberately **not** counted: nesting depth, parameter count, token count — they correlate too loosely to spend a ceiling on. The ceilings are inclusive: a function *at* the ceiling is not over it.

2. **The definition is ours, not a tool's.** No installable scanner parses bash, and the repo's gate languages are mjs, sh and py; repowise reports severity markers over changed files, not per-function counts over the tree; and this host cannot install a Python package at all (no pip, no ensurepip, no venv) — which would turn ADR-0047 into a hard pre-push failure for every committer the moment the tool went missing. So the counting standard is one tracked stdlib-python file with a pinned fixture corpus, and "cannot run" means python3 is missing — the scanner is python3 plus a file the tree already carries.

3. **The gate judges the whole tree, never a diff.** `npm run ccn -- --fail` scans from the root; a new file is covered the moment it exists; a function is judged by what it is, not by which commit last touched it. The touched-file semantics the cleanup tickets used were a transition device for working down #622's census — they cannot guard a rule against *new* complexity, which is precisely this ticket's title. The `--` is load-bearing: `npm run ccn --fail` makes npm swallow the flag and the census silently pass over an over-ceiling tree — the ADR-0047 shape (a run that looks green and checked nothing); the gate, the workflow and the repair guides all carry the `--` form, and `test/ccnscan.test.mjs` pins the trap.

4. **The exclusions are definition, not debt.** `node_modules/`, `tmp/`, `coverage/`, `dist/`, `.venv/`, `__pycache__/`, `.git/`, `.scratch/`, `.repowise*/`, the vendored `vito/front-end/`, the rendered `.sandcastle/` twins (ADR-0003), and — the #626 decision — **every path under a directory named `test`**: test doubles and test scaffolding are not the code that ships, and #622's hotspot list lives entirely there (afkqueue's `fakeGh`/`runQ`, herdrbroker's 1,936-line fake broker). An allowance list of named test functions was the alternative and is refused: it is a rebaseline by another name — each new double would earn an entry instead of a smaller function, and the list would grow exactly as fast as the debt it is supposed to prevent. A scan with an explicit root overrides the segment rule only for that root's own name: `ccnscan test/` audits the test code itself.

5. **No rebaseline command exists.** `complexity` has `--rebaseline` because graph budgets are relative to a committed baseline; the ccn ceilings are absolute, so there is nothing to re-record. The rule is the code: a function over the ceiling is split in the change that added it, and the census's worst-first list is the work order. Any future proposal to grandfather an exception is a deliberate edit to this ADR, never a flag.

6. **The wiring is the standard five layers, and a did-not-run is a failure.** The mirror's `ccn` step (`verify-local.sh --only ccn`, python3-missing → SKIP lax / FAIL `--strict`), `.githooks/pre-push`'s `GATE_STEPS`, `.github/workflows/test.yml`'s `ccn` step (fail-fast, before the suite), `npm run gate`, and the boundary: a `ccn` entry in `LANDING_GATES`'s publish phase — a throwaway worktree at the publishable tree (the whole-tree gate's mechanics, ADR-0045), the mirror's ccn step `--strict`, hard-bounded, stateless (no fresh-pass record: the scan is seconds, so every landing re-runs it and a repair commit is re-judged immediately). A skip line beside a zero exit refuses (ADR-0047), a misconfigured gate refuses fail-closed, and a timeout is a refusal, never a skip. The scanner's own exit `2` — a body it cannot parse — is never a guess (#136): the tree is broken until the extent is findable.

7. **The floor joins the invocation budget.** The ccn gate's bound (120s) joins `boundaryFloorSecs`'s P3 term beside the shape gate's — the floor arithmetic the night report prints (#607) names it, so a night never starts a ticket it cannot land. It is the launcher floor's second hook-shared gate: the pre-push hook judges every committer's whole tree, the boundary re-judges the publishable tree before a night lands.

## Consequences

- **The census's over-count is the gate's green state.** Today: 108 files, ~2,360 functions, over=0 — the twenty #622 hotspots were all test doubles, exempt by the segment rule. The next over-ceiling function is a push refusal, not a ticket.
- **The `test`-segment rule is a judgment call with a stated edge.** A production directory named `test` would silently leave the census; the rule's honest reading is "code lives outside dirs named test in this repo", and the ADR names that reading so a violation is a documented decision, not an accident. Auditing the doubles themselves stays available through the explicit-root form.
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
