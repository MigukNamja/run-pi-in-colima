# afk-run

The AFK runner's host-side loop: what one `bin/afk.sh` invocation does between the launch gates and the host branch. This folder holds the loop's tracked sources in `src/` and suites in `test/`; provisioned repos receive the sources rendered at `.sandcastle/` (`main.mts` imports `./afkqueue.mjs`, `./afklock.mjs`, `./afksync.mjs` from beside itself) — ADR-0027, ADR-0028.

## What crosses the seam

- **Sandbox → host tree**: the session's commits land on `afk/staging` inside the run's worktree, which is the rw bind mount of the host main tree. The sync that brings them to the host branch runs host-side, after the session.
- **Host → tracker**, through `gh`: the pick (`pickNext`), the outbox post, close-on-merge closure, and the merge-blocked bug. The sandbox never reads or writes the tracker; the ticket body and comments arrive inside the generated prompt — labels stay host-side (they drive the pick filter, the merge-blocked relabel and the repair guard; they never enter the sandbox) — and `/home/agent/outbox/<n>.md` is the agent's only outbound channel (#356).
- **`GH_TOKEN`**: captured by `main.mts` from the store's forwards before the runner's env delete (ADR-0002) and passed to `runQueue` as a parameter — it rides only the spawned `gh` process's env object, never `process.env`, never the prompt, never the sandbox.
- **Runner → sync engine**: `afksync.mjs` runs the shared preflight (`bin/lib/afksync.sh --preflight`) and drives git in the host tree; refusal text is relayed from the launcher's own definitions, not re-derived.

## Interface

Three modules in `src/` — `afklock.mjs`, `afkqueue.mjs`, `afksync.mjs` — and no CLI: `bin/afk.sh` is the launcher, outside this folder. Two symbols are consumed outside it, both by the provisioned wiring `.sandcastle/main.mts` (tracked; rendered by `bin/lib/afkslice.sh`, which emits the import lines and the call sites): `startupGuard` and `runQueue`. `afksync.mjs` has no outside importer — `afkqueue.mjs` imports `endOfRunSync`, `mergeBlockedLabel` and `STAGING_BRANCH` from it — but the loop is unintelligible without the boundary it drives, so its contract is here too. The full narratives live in `GLOSSARY.md` (AFK queue loop, end-of-run sync, AFK single-flight lock, gated reconcile merge, merge-blocked bug, agent outbox); this section states the contracts, not the history.

**`startupGuard({ repoRoot, lockDir, afksyncPath, heartbeatMs, staleMs })`** (afklock.mjs) — the launch gate `main.mts` runs before any sandbox exists:

- Runs `bash bin/lib/afksync.sh --preflight` FIRST, then takes the lock. The preflight's refusals (not a git repository, detached HEAD, a merge/cherry-pick/revert/rebase in progress, `index.lock` held, uncommitted tracked changes) are the launcher's own named repairs, relayed verbatim. A lone `AUTO_MERGE` with no operation in progress is stale residue, not a refusal: the preflight drops that derived ref and proceeds with a one-line note, so a finished operation's leftovers can never brick an unattended launch.
- Defaults: `lockDir` = `.sandcastle/afk.lock` (a directory holding `holder.json`: hostname, ISO start, git HEAD, pid — the pid informational, liveness never inferred from it), `heartbeatMs` 5s, `staleMs` 30s (takeover only after ≥5× the heartbeat with no refresh, leaving a stale-note naming the previous holder).
- Refusal semantics: either refusal writes `AFK run refused: …` to stderr and `process.exit(1)` — the lock's message names the holder and its age. On success it installs the trap cleanup (exit / SIGINT→130 / SIGTERM→143 all release the lock) and returns the acquire result.

**`runQueue({ repoRoot, run, agent, sandbox, maxIterations, ghToken, env, … })`** (afkqueue.mjs) — the loop; returns `{ exitCode, summary, stopReason }`, and `main.mts` ends with `process.exit(queueResult.exitCode)`:

- **Options**: `repoRoot` (the host tree; default the provisioning root), `run` (the runner's session fn, injected), `agent`/`sandbox` (the model handle and the docker sandbox), `maxIterations` (per session; 20 in the wiring), `ghToken` (captured from the store's forwards before the runner's env delete — it rides only the spawned `gh` process's env, never `process.env`, ADR-0002), `env` (the forwarded env the sandbox launches with), `hooks` (the sandcastle `run()` hooks forwarded to every session; defaults to the module's sandbox setup hook — #508's in-sandbox provisioning, below). `AFK_MAX_TICKETS` bounds the invocation's ticket sessions (default 10, `0` = unlimited; a value that is not a plain non-negative integer — `1e3`, `3.9`, negative, garbage — falls back to 10). Only ticket sessions consume the budget: absorb and repair sessions ride outside it, each capped at one per invocation by its own guard; the remaining options (`gh`, `ghBin`, `maxTickets`, `outboxDir`, `promptFileFallback`, `suiteGate`, `shapeGate`, `out`, `errOut`) are the test-injection seams, defaulted.
- **Control flow**: one ticket per session — pick → prompt (ticket context + `.sandcastle/prompt.md`) → run → outbox post → boundary sync (`endOfRunSync`, one per session). A session that lands nothing is a SKIP: no sync, no close, the ticket stays open with the outbox note the launcher posts, the invocation moves on without re-picking (the tried set). A pick failure is fatal — queue state is unknowable. Every end prints the one-line summary (`landed/skipped/absorbed/failed · stop: <reason>`) and sweeps the merge-blocked bugs.
- **Sandbox setup provisioning (#508, reshaped #524)**: every session's `run()` carries `hooks.sandbox.onSandboxReady` — the stock hook seam, executing inside the container with cwd = the session worktree. The hook's command is the single line `bash afk-run/src/sandbox-setup.sh || true` — one line, because sandcastle echoes the command verbatim into the raw run log before running it (#524), and a missing or failing script must not abort setup (the worst case is the status-unavailable line below). The script body is the tracked, comment-free `afk-run/src/sandbox-setup.sh`, read from the worktree (never rendered into `.sandcastle/`): it runs `timeout 240 npm ci --no-audit --no-fund --loglevel=error --fetch-retries=3` under the hook's outer `timeoutMs: 300_000` (the inner bound is strictly shorter — the ordering that keeps fail-soft fail-soft, pinned by the suite); the script captures the exit code (124 = the inner timeout) and always exits 0, so a failed install never aborts setup. Its one sanitized line lands in `.sandcastle/outbox/setup-status.txt` (the outbox mount, never the worktree): `ok in <Ns>`, `failed after <Ns>: <cause>`, or `failed after <Ns>: install timed out`. `runQueue` clears a stale marker before each session (unconditionally — absorb and repair sessions too) and surfaces the line after the session, on the returned and the rejected path, as one `AFK setup: …` log line — the one diagnostic in the run log's setup section; no marker reads `AFK setup: status unavailable — the sandbox recorded no install outcome`. The install runs in-sandbox because a darwin-built host tree cannot serve a linux container (ADR-0003, amended 2026-11-09).
- **Absorb and repair sessions**: a stranded startup first drives the boundary sync itself — the same `endOfRunSync` fast-forward or gated reconcile merge a session end gets — and a landing there counts as a landed session (`summary.landed++`), no absorb needed; only when that startup sync refuses does the first session ABSORB (merge main INTO `afk/staging`, or rebase — suite green). The one-attempt-per-invocation cap applies to the absorb session, not to the startup sync attempt; a non-ff boundary during the loop absorbs directly. A ready-for-agent-classified refusal, or an open ready-for-agent merge-blocked bug found at a drained queue, buys exactly one REPAIR session per invocation. A still-refused boundary files or updates the merge-blocked bug — deduped by stranded tip, labeled by cause (`mergeBlockedLabel(kind)`: `non-ff`/`suite`/`shape`/`hook` → `ready-for-agent`; `preflight`/`capability`/`plumbing`/`merge`/unknown → `ready-for-human`): the update goes to the open bug whose body already records an unlanded tip of this strand — the stranded tip itself or an ancestor of it; a strand no open bug records reports on the lowest-numbered open bug (the one open bug carries every refusal, #267), and with no open bug a fresh one is filed. The bug carries a failure budget (#267): every failed repair attempt increments the `repair attempts failed: N` count in the bug body, and once the accumulated count reaches 2 on a `ready-for-agent`-labelled bug the sweep (startup and every exit) relabels it `ready-for-human`, posts the self-contained `REPAIR_RUNBOOK` comment, and logs the transition — once per bug: the relabel is the guard, so a later sweep at or past the threshold updates the bug without re-posting.

**`endOfRunSync({ repoRoot, branch, base, deleteOnSuccess, onLanded, suiteGate, shapeGate, out })`** (afksync.mjs) — the per-ticket boundary, driven by `runQueue` with `deleteOnSuccess: true`:

- Preflight → branch existence (`STAGING_BRANCH` = `afk/staging`, host-local, never reaches origin) → **the shape gate** (commits ahead only; ADR-0042) → `git merge --ff-only`; on success `branch -d` only after the merge landed (#162's ordering), then the closure hook `onLanded` (close-implies-merged — the only place the merge result is known). A REJECTED `run()` reconciles instead: commits ahead of the launcher's pinned base still sync, `deleteOnSuccess: false`, the branch never deleted on the catch path.
- **The shape gate** runs before the fast-forward attempt on either path — a landing that later reconcile-merges does not re-run it — exactly once per landing, over `merge-base(host branch, afk/staging)...afk/staging` so only the branch's own changes are judged (a multi-ticket invocation never re-judges landed tickets). It executes `bash .github/scripts/verify-local.sh --only health` with `VERIFY_BASE`/`VERIFY_HEAD` pinned to that range — the mirror's health step carries the ADR-0032 flags, so the ratchet's threshold lives in exactly one place. The mirror's own non-strict semantics apply: repowise missing → the step's loud `SKIP health` line is relayed on a console-visible line and the landing proceeds; any other non-zero exit (including a timeout and a misconfigured gate) refuses, kind `shape`, host `HEAD` unchanged, the commits stay on `afk/staging`, `onLanded` never called, the merge-blocked machinery takes over. The captured finding lines ride the refusal guide and the bug body; the repair names the finding fix, never a bare re-run.
- A non-ff classification is not terminal — the **gated reconcile merge** runs four gates, failing closed at each; the shape gate above precedes the fast-forward attempt on either path (row ⓪), outside the reconcile:

  | Gate | What it does | Refusal kind on failure |
  |---|---|---|
  | ⓪ shape gate (before the fast-forward, both paths) | the repowise health ratchet over `merge-base(host, branch)...branch` via the local mirror's `--only health` with `VERIFY_BASE`/`VERIFY_HEAD` pinned; once per landing, commits-ahead only (ADR-0042) | `shape` |
  | ① capability probe | git ≥ 2.38 (`RECONCILE_MIN_GIT`; `merge-tree --write-tree` needs it) | `capability` |
  | ② read-only pre-check | `git merge-tree --write-tree`: exit 0 = the merged-tree oid, exit 1 = a true conflict | `non-ff` (the absorb path) / `plumbing` |
  | ③ suite gate on the merged tree | the merged tree materialized as a throwaway probe commit (`commit-tree`, no ref) + temp worktree under `tmp/` | `suite` |
  | ④ the real merge | `git merge --no-ff`, hooks and the gitleaks pre-merge gate active, never `--no-verify` | `hook` (post-start, aborted) / `merge` (pre-start, tree unchanged) |

- **`defaultSuiteGate(env)`** — the gate ③ runs by (`endOfRunSync`'s default; `runQueue` forwards its `suiteGate` option, null → the default): install `npm ci --no-audit --no-fund --loglevel=error`, then `npm test`, under the hard bound `AFK_TEST_TIMEOUT_SECS` (default 600s). A timeout is a refusal, never a silent skip, and the bound is never raised to wave the gate.
- **`defaultShapeGate()`** — the gate ⓪ runs by (`endOfRunSync`'s default; `runQueue` forwards its `shapeGate` option, null → the default): `bash .github/scripts/verify-local.sh --only health` under a hard 120s bound, env `VERIFY_BASE` = the merge-base and `VERIFY_HEAD` = the staging branch. A timeout is a refusal, never a silent skip, and the bound is never raised to wave the gate.
- **`AFKREPORT_BASE`** — written by the launcher (`bin/afk.sh` pins it via `afkreport_pin_base` and exports it BEFORE the child starts): it feeds the run-end report's attribution (`bin/lib/afkreport.sh`) and `endOfRunSync`'s `base` — the catch path reconciles against the launch-time pin, HEAD the direct-invocation fallback.

**The pick order** — `pickNext(gh, { repoRoot, tried })`, the answer to "why did it pick that ticket?":

| Order | Rule |
|---|---|
| 1 | OPEN issues labeled `ready-for-agent` (limit 100), sorted ascending by number |
| 2 | skip: already tried this invocation, or a `#<n>:` subject already on the host branch (`landedIssueNumbers` — that ticket is the push-straggler check's job) |
| 3 | skip: `issue_dependencies_summary.blocked_by` > 0 (one `gh api` per surviving candidate); a missing `issue_dependencies_summary` (gh shape drift) throws — a pick failure like any other |
| 4 | pick: the first survivor — the lowest-numbered OPEN `ready-for-agent` issue that is unblocked, untried, unlanded |
| 5 | none: natural end (exit 0) — except one repair session may first be spent on an open, ready-for-agent merge-blocked bug (outside the ticket budget) |

**Exit codes** — `startupGuard` exits directly; `runQueue` returns `{exitCode}` for `main.mts`'s `process.exit`:

| Exit | Meaning |
|---|---|
| `0` | natural end — queue drained, or `AFK_MAX_TICKETS` reached (an empty or all-skipped queue is a natural end, never a spin) |
| `1` | fatal — preflight refusal, lock refusal, pick failure, run rejected, errored final turn, a failed absorb/repair, a terminal sync refusal, loop crash |
| `130` / `143` | SIGINT/SIGTERM — the trap releases the lock, then exits with the signal's code (a SIGKILL is the one uncovered path, recovered by lock staleness) |

The closing summary line — `AFK queue summary — landed N · skipped N · absorbed N · failed N[ · stranded N · bug #N <status>] · stop: <reason>`, the bracketed strand piece present only when commits stayed stranded and always before `stop:` — is the parseable artifact of every run; the tokens its `stop:` position carries:

| `stop:` token | Exit |
|---|---|
| `queue drained` / `no unblocked, untried ticket` (the pick's natural end) | 0 |
| `AFK_MAX_TICKETS reached (N ticket sessions this invocation)` | 0 |
| `queue query failed` | 1 |
| `run rejected` | 1 |
| `errored final turn` | 1 |
| `absorb failed — the staging branch still refuses to fast-forward; the repair guide is above` | 1 |
| `absorb failed — the session produced no commits` / `repair failed — the session produced no commits` | 1 |
| `sync refused (<kind>) — this session's commits are safe on afk/staging; the repair guide is above` | 1 |
| `queue loop crashed` | 1 |

**State the service owns**

- `.sandcastle/afk.lock/` (+ `holder.json`, sibling `.stale-note.json`) — gitignored, machine-local; written only by `afklock.mjs` (acquire, takeover, release — atomic renames). A reader concludes: it exists → a run claims the single-flight boundary; `holder.json` → who started, when, at what HEAD; the stale-note → a takeover happened, the previous holder named inside.
- `.sandcastle/prompt.md` — tracked; written once by provisioning, then by the human ("edit it, then commit"); read-only to the loop: its body is appended to every generated session prompt (absent or empty → the module's fallback body). The task description and the label filter live here.
- `.sandcastle/outbox/` — gitignored; the agent's ONLY outbound channel (#356). The agent writes `<n>.md` inside the sandbox (rw bind mount at `/home/agent/outbox`); `runQueue` posts it as the ticket comment after the session and deletes it — a stale note is removed before the pick, a failed post keeps the file. The setup hook's `setup-status.txt` (#508) shares the mount: written by the sandbox, read and consumed by the queue after the session.
- `afk/staging` (inside the host tree) — written by the sandbox sessions (the branch strategy) and the sync (deleted only after a landing; a stale-but-merged branch is cleaned at startup). Commits ahead of main = stranded work awaiting a boundary; the refusal record `.sandcastle/last-sync-refused` (written by the launcher, `bin/lib/afkreport.sh`) caches the last refusal — the bug, not the file, is the dedupe key.
- `.sandcastle/logs/*` — gitignored; written by the launcher (`afk.log`, the `afk-<ts>.log` archives, `titles.tsv`), the runner (`main-sandcastle-*.log`, one per run) and the container resource guard (`vmguard.log` — the JSONL cap/stats trail `vmguard/` writes; the wiring in `main.mts` starts the guard beside the proxy lifecycle and stops it in the same `finally`). A reader concludes freshness (the doctor's last-log signal) and post-mortem evidence; the run-end report appends to `afk.log`.

## Invariants

- One ticket per session; an invocation's ticket sessions are bounded by `AFK_MAX_TICKETS` (default 10, 0 = unlimited, a value that is not a plain non-negative integer falls back to 10) — absorb and repair sessions ride outside the budget, one each per invocation.
- A session that lands nothing is a SKIP — no sync, no close, no re-pick. An empty or all-skipped queue is a natural end (exit 0), never a spin; a pick failure is fatal, because queue state is unknowable.
- The sync never stashes, resets, rebases or force-pushes; `afk/staging` is host-local and never reaches origin, and `branch -d` runs only after the merge landed (#162's ordering).
- A non-ff is classified, never forced: the gated reconcile merge's four gates fail closed, the boundary's shape gate refuses an unratified tree before the fast-forward (ADR-0042), a true conflict becomes the absorb protocol, and a still-refused boundary files or updates the merge-blocked bug labeled by cause (ADR-0014).
- The single-flight lock is a directory taken atomically, with an mtime heartbeat; liveness is never inferred from the holder pid, and both takeover and release are one atomic rename.
- `afkqueue.mjs` imports `afksync.mjs` by relative path — the boundary moved inside the loop (#260), so `runQueue` calls `endOfRunSync` per ticket.
- The tracked `.sandcastle/afkqueue.mjs`, `.sandcastle/afksync.mjs` and `.sandcastle/afklock.mjs` are rendered copies of this folder: edit here and re-provision (`bin/init-repo.sh`); `test/servicefolder.test.mjs` refuses drift byte-for-byte.

## Error modes

- Pick failure → fatal invocation, non-zero exit (queue state is unknowable).
- Preflight refusal (dirty tracked host tree, mid-merge/cherry-pick/revert/rebase, locked, detached) → the named repair relayed verbatim; the runner never stashes, aborts or resets on its own. A stale `AUTO_MERGE` left by a finished operation is not a refusal — the preflight clears it (a derived tree ref, repairable by no `--abort`) and the launch proceeds; only one whose operation is still in progress or whose tree is dirty is kept and refuses.
- Non-ff boundary → gated reconcile merge; a true conflict → the absorb session; a still-refused boundary → the merge-blocked bug, deduped by stranded tip (the open bug recording an unlanded tip of the strand; otherwise the lowest-numbered open bug) and labeled by cause — two failed repair attempts have the sweep relabel it `ready-for-human` with the self-contained runbook, once (#267).
- Failed outbox post → the file is kept and the failure warned, so the evidence survives to the next pick.
- Second concurrent AFK run → the lock refuses, naming the holder and the age; a stale lock is recovered by takeover after ≥5× the heartbeat interval, leaving a stale-note.
- Suite-gate timeout → a refusal, never a silent skip; the bound is never raised to wave the gate. Same for the shape gate's 120s bound (ADR-0042): a red or wedged health verdict leaves the commits on `afk/staging`, labeled `ready-for-agent`, the bug body's repair naming the finding fix.

## Index

- **ADRs**: 0002 (env single source, token capture order), 0003 (AFK scaffold posture), 0014 (gated non-ff reconcile merge), 0023 (the doctor that answers "will it fire"), 0027 (this folder), 0028 (`src/` + `test/`), 0042 (the boundary's shape gate).
- **Map**: `docs/architecture/domain-map.md` seam 2 (Mac host → AFK sandbox container) — the seam's contract of record; this README carries the runner-side detail.
- **Suites**: `node --test "afk-run/test/*.test.mjs"` from the repo root (the root sweep `npm test` includes the same glob; `test/testglob.test.mjs` guards the glob list).
- **Tests**: `test/afkqueue.test.mjs` (pick, boundary, closure, outbox, merge-blocked bugs), `test/afksyncrunner.test.mjs` (end-of-run sync, the boundary's shape gate and the four reconcile gates), `test/afklock.test.mjs` (the single-flight lock); guards `test/servicefolder.test.mjs` and `test/testglob.test.mjs`; consumers `test/afkslice.test.mjs` (wiring ↔ module lockstep), `test/afkdoctor.test.mjs`, `test/regenerationparity.test.mjs`, `test/e2esmoke.test.mjs`.
- **Code, other side of the seam**: launcher `bin/afk.sh`, wiring `.sandcastle/main.mts` (vendored stock runner, parameterized at provision — it deliberately stays in the scaffold tree), shared engine and preflight `bin/lib/afksync.sh`, doctor `bin/afk-doctor.sh`; container `bin/lib/tpl/Dockerfile.afk.tpl` + `bin/lib/tpl/entrypoint.sh.tpl`.
