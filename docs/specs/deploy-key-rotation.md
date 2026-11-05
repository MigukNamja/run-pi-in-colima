# Spec: Host-side GitHub deploy-key rotation

**Status:** Superseded · 2026-10-21 — [ADR-0012](../adr/0012-pat-is-the-sandbox-git-credential.md) retires the SSH deploy-key architecture this spec rotates around: GitHub access is fine-grained PATs over HTTPS, exclusively, and the PAT rotates by value swap in the credential-proxy store's `forwards.env` (`~/.sandcastle-secrets/forwards.env` — #357 deleted `.sandcastle/.env`) — no key material, no registration ceremony. Retained below unmodified as the record of the hand rotation it documents.
**Was:** Draft for sign-off — written 2026-10-20 from a hand rotation performed that day (no ticket yet; `/to-tickets` once accepted).
**Scope:** decision-complete design for `bin/rotate-deploy-key.sh`. This document changes no code.
**Companions:** [`per-repo-deploy-key.md`](../research/per-repo-deploy-key.md) §4 (sandbox decision — **superseded 2026-10-20 by [ADR-0008](../adr/0008-deploy-key-in-sandbox.md)**, which puts the RW key in the sandbox under `/home/agent/.ssh`; this spec's rotation procedure is unchanged by that) and §6/§7 (the host-side key this spec rotates) · [ADR-0002](../adr/0002-env-single-source-no-inheritance.md) (the `.env` key gate, which deliberately does **not** cover this credential — amended with the file carrier) · [GLOSSARY.md](../../GLOSSARY.md)

## 1. Purpose

One command rotates the **host's** deploy key for a repo — new pair generated, registered on GitHub with the requested capability, verified end to end, the checkout repointed, and the old key revoked — with **no window in which git access breaks** and no human hand-editing `~/.ssh/config` or pasting multi-line commands.

Rotation today is a hand procedure that took an afternoon and failed repeatedly, each failure distinct and each invisible in the error text (research §6.2). That is the actual motivation: not that rotation is frequent, but that it is *forgotten* until something is compromised, and that every attempt at it is currently a fresh opportunity to break the host's only git credential.

## 2. Problem Statement

A deploy key is the narrowest git credential available — one repo, one capability, no API access — but its narrowness moves all the work to the operator. The 2026-10-20 rotation had to establish, by hand: which GitHub identity could register a key at all (repo admin, not the host's login); whether the key being tested was a deploy key or an account key (only the greeting distinguishes them); why an apparently correct `ssh -i` still authenticated as the wrong user (`IdentitiesOnly` does not suppress config-file identities); and why a fresh key produced `Repository not found` rather than a permission error. Each answer was cheap once known and expensive to discover, and none of it was discoverable from the error text.

Beyond discovery, the hand procedure has **no state invariant**. It permits, and on 2026-10-20 produced, an orphaned write-capable deploy key (`167094944`) with no corresponding private half anywhere — a credential that can never authenticate yet still counts as access. It also permits a rotation to delete the old key first, which converts a mistake into an outage.

So the problem is not "write a rotation script". It is: **give rotation an ordered algorithm with checked invariants, so that the destructive step is provably safe when it runs.**

## 3. Scope

**In scope:** the host-side SSH deploy key used by a git checkout of this repo (or any repo) to read and write over `git@github.com:<owner>/<repo>.git`; generation, registration, verification, repointing, revocation, and the reporting of all five; a `--check` mode that verifies without rotating.

**Out of scope:** the sandbox's *use* of the key (ADR-0008 mounts `.sandcastle/ssh/`; this spec still adds no key material to committed files — the copy is generated and gitignored); `GH_TOKEN` / PATs and any fine-grained-PAT migration (research §4's "better lever", tracked separately); SSH certificate authorities and org-level SSH keys; GitHub App tokens; rotating the *host's personal* account key (only repo-scoped keys are handled); `known_hosts` provisioning beyond a preflight assertion (§11.3).

**Hard non-goal:** making push possible from inside the container. `bin/rotate-deploy-key.sh` refuses to run in a sandbox (§11.5).

## 4. Model of the world

The design follows from five invariants; everything in §7 is one of them being enforced.

| # | Invariant | Why it must be structural |
| --- | --- | --- |
| I1 | **Steady state is exactly one live deploy key per (repo, host-tag, capability).** During rotation exactly two exist, and the overlap is always *old + new*, never *new + orphan*. | The orphan on 2026-10-20 was not a bug in any step; it was a state the hand procedure didn't forbid. |
| I2 | **Key material never leaves the host except the public half.** Fingerprints may be printed; private bytes may never reach stdout, a log, a temp file outside `~/.ssh`, or the repo. | The repo's gitleaks gate exists because this shape of accident is common; the script must not need the gate. |
| I3 | **GitHub is the source of truth for registered keys; the checkout's git config is the source of truth for which key is used.** There is no local state file. | A state file drifts from reality the first time someone edits a key by hand in the web UI — which is exactly how today's state arose. Rotation derives everything by reading both sources at startup (§7 R0). |
| I4 | **Registration requires an admin-capable GitHub identity, which may differ from the host's interactive identity.** | Measured on 2026-10-20: host logs in as one account, the repo's admin is another. Any design that assumes one identity produces a `gh` 403 mid-rotation. |
| I5 | **Capability is a property of the registration, never of the filename or the key.** | Files named `_ro`/`_rw` describe intent; only GitHub's `read_only` field grants anything. A file named `_rw` whose registration is read-only fails only at push time. |

## 5. Naming conventions (decision)

- **Key path:** `~/.ssh/repos/<repo>_deploy_<ro|rw>` — the host convention already in use (research §2). Rotation never writes in place: it writes `…_deploy_<cap>.<UTCSTAMP>` and only later renames (§7 R4).
- **Title:** `<repo> deploy <ro|rw> <host-tag> <YYYY-MM-DD> <fp8>`, e.g. `run-pi-in-colima deploy rw Davids-MBP 2026-10-20 a1b2c3d4`, where `fp8` is the first 8 hex characters of the key's `SHA256:` fingerprint. `host-tag` defaults to `scutil --get LocalHostName` on macOS and `hostname -s` elsewhere, overridable with `--host-tag`.
- **Why the title, not a state file:** the title is the only metadata carried by a registered key, and it is returned by the list API. Encoding capability, host, date and fingerprint there makes I1 checkable from GitHub alone, makes an orphan visible as a title whose fingerprint has no local private half, and keeps rotation idempotent without local state (I3).

## 6. Rotation triggers

| Trigger | Capability | Ordering constraint |
| --- | --- | --- |
| Scheduled hygiene (recommend 90 days) | ro and rw | none |
| Host rebuild / key file lost | rw | must complete before the host needs git, i.e. pre-provisioning |
| Suspected compromise | rw | **revoke first**: rotation ordering inverts (§7.6) |
| Capability change (ro→rw or rw→ro) | both | treat as rotation, never as an in-place edit |
| Host retired | rw | revoke only (`--revoke`) |

## 7. The rotation algorithm

Zero-downtime ordering is the whole content: **the new key is registered and verified before the old key is revoked, and the checkout is repointed only after the new key verifies.** An interruption at any phase leaves git working.

### R0 — Survey (read-only, no mutation)

- Read the checkout: `git remote get-url origin`, `git config --get core.sshCommand`.
- Read GitHub: `gh api repos/<owner>/<repo>` → assert `permissions.admin` is true; else refuse naming both identities (§11.4).
- List keys: `gh api repos/<owner>/<repo>/keys` → parse title into (repo, cap, host-tag, date, fp8).
- Classify: `live` = title host-tag matches and no `--keep-old`; `orphan` = a registered key whose `fp8` matches no `.pub` under `~/.ssh/repos`; `foreign` = another host-tag.
- **Refusal conditions:** no admin; origin is HTTPS (nothing to rotate — report and stop, per research §6.1's superseded state); the key file named by `core.sshCommand` is missing; more than one `live` key for this (repo, host-tag, capability) — that is I1 already violated, so stop and print the ids rather than guess which to keep.
- Prints a survey table. `--check` stops here (§9).

### R1 — Generate

- `ssh-keygen -t ed25519 -N "" -f ~/.ssh/repos/<repo>_deploy_<cap>.<UTCSTAMP> -C "<repo> deploy <cap> <host-tag> <date>"`.
- Refuse if the target path exists (a collision means a previous run is mid-flight, not a prompt to overwrite).
- `chmod 600` the private half, `chmod 700` the containing directory, and **assert** both, failing closed.
- Never reuse a stem that has ever held a personal key (research §6.2 trap 4). Fresh path every time; the `.<UTCSTAMP>` suffix makes reuse impossible by construction.

### R2 — Register

- `gh api -X POST repos/<owner>/<repo>/keys --input` with a JSON body `{title, key: <public half>, read_only: <cap == "ro">}`.
- Pass the body via `--input` (temp file, 0600, removed on exit) so the public key never appears in shell history or a process listing.
- Capture the returned `id`; assert the response echoes the requested `read_only` (I5).
- A `422 key is already in use` here is a hard failure with its own message: it means the generated key duplicated an existing account key, which should be impossible with a fresh pair — refuse rather than retry blindly.

### R3 — Verify (the gate; nothing destructive has happened yet)

All probes run with `-F /dev/null`, `-i <new key>`, `-o IdentitiesOnly=yes`, `-o IdentityAgent=none`, `-o BatchMode=yes`, and a timeout (§9). Three ordered assertions:

1. **Identity** — `ssh -T git@github.com` stdout matches `Hi <owner>/<repo>!`. `Hi <username>!` → the key is registered as an account key; `Permission denied (publickey)` → registration not live (propagation or wrong repo); timeout → network. Exit code is ignored (1 is success).
2. **Read** — `git -c core.sshCommand=… ls-remote origin HEAD` exits 0 with a non-empty SHA.
3. **Write** (rw only) — `git -c core.sshCommand=… push --dry-run origin HEAD:refs/heads/__deploykey_probe__` exits 0. Chosen over `push --dry-run origin <branch>` because it works from any branch state and never touches a real ref.

Any failure → §10 rollback. Success here is what makes R5 safe.

### R4 — Activate on the host

- `mv` the new pair onto the canonical path (`~/.ssh/repos/<repo>_deploy_<cap>`), keeping the previous pair as `<path>.<UTCSTAMP>.old` until R6 completes.
- Write the checkout plumbing through git's own API, never by echoing a command: `git config core.sshCommand "ssh -F /dev/null -i <canonical> -o IdentitiesOnly=yes"`, then **re-read it** and assert it is a single line with no newline (research §6.2, the wrapped-command trap).
- If R0 found the alias form (`github-run-pi-in-colima`), update the alias's `IdentityFile` in `~/.ssh/config` instead — a targeted line replacement, not an append, so re-runs cannot stack duplicate blocks.

### R5 — Repoint and re-verify

- Re-run all three R3 assertions **through the checkout's real plumbing** (no `-c` override): `git fetch origin` and, for rw, `git push --dry-run`.
- This is the only check that proves the host will actually work tomorrow; R3 proved the key, R5 proves the wiring (I3).

### R6 — Revoke

- `gh api -X DELETE repos/<owner>/<repo>/keys/<old id>`, for every key classified `live` in R0 **and** every `orphan` (§7 R0), unless `--keep-old`.
- Assert the list no longer contains those ids; assert exactly one key remains for this (repo, host-tag, capability) — that is I1 restored, checked rather than assumed.
- Only now delete `.old` files.

### R7 — Report

- Print: old id/fp/title, new id/fp/title, both verification outcomes, the checkout's new plumbing, any orphans revoked, and the recommended next rotation date. Never print key bytes (I2).

### §7.6 Inverted ordering for compromise

When the trigger is *suspected compromise*, deletion precedes generation: revoke every key for the repo (R6 first), then R1–R5. The zero-downtime property is deliberately sacrificed — a possibly-leaked credential must not stay valid for the duration of a generation and verification cycle. `--compromised` selects this order and requires `--yes`.

## 8. CLI surface

`bin/rotate-deploy-key.sh [flags]` — host-only, installer-private (never in `SHIPPED_FILES`, never provisioned).

| Flag | Default | Meaning |
| --- | --- | --- |
| `--repo <owner/name>` | derived from `origin` | target repo |
| `--capability ro\|rw` | `rw` | registration `read_only` is `cap == ro` |
| `--host-tag <tag>` | `scutil --get LocalHostName` / `hostname -s` | title metadata; identifies this host's key |
| `--key <path>` | `~/.ssh/repos/<repo>_deploy_<cap>` | canonical private-key path |
| `--check` | off | survey + verify the current key; no mutation; exit 1 on any failed assertion |
| `--list` | off | print the repo's keys classified live/foreign/orphan; no mutation |
| `--dry-run` | off | print every `ssh-keygen`/`gh api`/`git config` call that would run; no mutation, no key generation |
| `--compromised` | off | invert ordering (§7.6); implies `--yes` |
| `--keep-old` | off | skip R6 revocation (for a staggered multi-host rollover) |
| `--yes` | off | skip the single confirmation before the first mutation |
| `--revoke <id\|all>` | — | revocation only; no generation |

Exit codes: `0` rotated/verified · `1` verification failed (nothing destructive done, or rolled back) · `2` refusal (bad state, no admin, wrong environment) · `3` partially applied, operator action required (§10).

## 9. Verification contract

The contract exists because the 2026-10-20 failures were all *misread signals*, not broken keys.

| Observation | Meaning | Action |
| --- | --- | --- |
| `Hi <owner>/<repo>!` | deploy key, repo-scoped, correct | pass |
| `Hi <username>!` | **account key** — wrong registration, or config shadowing | fail, name the identity |
| `ERROR: Repository not found` on git | authenticated but unauthorized **or** masked private repo | re-run the greeting probe before anything else |
| `Permission denied (publickey)` | key not registered / not yet propagated | fail; do not retry blindly |
| `ERROR: The key you have registered on GitHub does not have write access` | registration is `read_only: true` while `--capability rw` was asked | fail (I5): re-register, never rename the file |
| `Could not resolve hostname <alias>` | ssh config not read | fail; assert `-F /dev/null` is present in the probe |
| `ssh: option requires an argument -- o` | a newline is embedded in `core.sshCommand` | fail; rewrite via `git config`, re-read |
| exit code 1 from `ssh -T` | **success** | ignored by design |

Rules: no assertion may be satisfied by an exit code alone except `ls-remote`; every probe carries a timeout (10s) and `BatchMode=yes` so a prompt cannot hang an unattended rotation; every assertion prints the observation it judged, so the operator reads the same evidence the script did.

## 10. Failure matrix and rollback

| Phase | Failure | State left behind | Automatic action | Operator action |
| --- | --- | --- | --- | --- |
| R0 | no admin | nothing | exit 2, name both identities and the fix | register as admin, or run with an admin `GH_TOKEN` |
| R0 | I1 violated (two live keys) | nothing | exit 2, print ids + titles | choose with `--revoke <id>` |
| R1 | path exists | nothing | exit 2 | inspect for an interrupted run; remove only if stale |
| R2 | API error | nothing (nothing registered) | exit 1 | sanity-check scopes; retry is safe (idempotent up to the new keypair) |
| R2 | `422 key already in use` | nothing | exit 1 | regenerate — never reuse the pair |
| R3 | greeting is a username | **new key registered, unused** | revoke the new id, exit 1 | investigate `~/.ssh/config` shadowing |
| R3 | read ok, write fails | new key registered, unused | revoke, exit 1 | registration was ro, or the trigger lacks write |
| R4 | `mv`/config write fails | new key registered; old still live and still wired | leave old in place, revoke new, exit 1 | nothing — git still works |
| R5 | wiring verification fails | both keys registered; old still valid | restore `.old`, keep both testimonies, exit 3 | manual: the checkout plumbing needs attention |
| R6 | delete fails | old key live alongside new | keep `.old`, exit 3 | revoke by hand; I1 is violated until then |

The invariant behind the matrix: **at no point does the host hold zero working keys, and at no point does an unverified key become the only key.**

## 11. Security constraints

1. **No private bytes on any output stream.** The script prints fingerprints, titles, ids, and paths only. A self-test asserts the PEM header `-----BEGIN OPENSSH PRIVATE KEY-----` never appears in stdout or stderr across every mode (CI-safe, no credentials needed).
2. **Fresh pair per rotation, nonce in the path.** No reuse, no overwrite prompt, no in-place edit — the only structural defence against trap 4 (§research 6.2).
3. **`known_hosts` preflight.** Assert `github.com` is already present; if not, print GitHub's published fingerprints and refuse. Never `StrictHostKeyChecking=no`.
4. **One admin refusal, both identities named.** Following the repo's one-refusal convention (`bin/lib/keygate.sh`): a single message naming the repo, the missing permission, the host identity, and the exact remedy, rather than a `gh` 403 surfacing mid-rotation.
5. **Refuses to run inside a sandbox.** Detect container markers (`/.dockerenv`, `/.containerenv`, or a `/home/agent` HOME with no `~/.ssh/repos`) and exit 2 with a pointer to ADR-0008. The container holds a **copy** for git; rotation — generate, register, revoke — stays a host act, because the revoke step is irreversible and must never be reachable from a sandboxed agent.
6. **No global git config writes.** `--global` is refused outright: a host-wide `core.sshCommand` would route every repo on the machine through one repo's deploy key — the same scope-widening §4 rejects for the sandbox, applied to the host.

## 12. Testing

Offline, per the repo's existing convention (`node --test test/*.test.mjs`), with fake `gh`, `ssh`, and `git` shims first on `PATH` — no network, no real keys, no Docker.

| Test | Asserts |
| --- | --- |
| registry parsing | title → (repo, cap, host-tag, date, fp8); malformed titles are `foreign`, never guessed |
| survey refusals | no admin / two live keys / HTTPS origin each exit 2 with the documented message |
| greeting classifier | `Hi owner/repo!` passes; `Hi user!` fails and names the identity |
| ordering | a fake registry records call order: no DELETE before the new key's POST+verify; `--compromised` inverts it |
| rollback | R3 failure revokes exactly the new id and leaves the old registration and `.old` file intact |
| dry-run purity | `--dry-run` performs zero mutating calls and generates no files |
| newline guard | a shim that returns a two-line `core.sshCommand` fails the re-read assertion |
| secret hygiene | PEM header absent from stdout/stderr in every mode |
| idempotency | re-running with a valid live key is a no-op report (exit 0, no new key) |

## 13. Idempotency and re-run semantics

Safe to re-run at any time: state is read from GitHub and git config (I3), so an interrupted rotation resumes as an ordinary rotation with the interrupted key classified `live` (or `orphan`, if generation completed but registration did not — the classifier's whole job). A run with a valid, verifying live key and no new `--capability` is **a report, not a rotation**, and exits 0. `--force` is deliberately absent: forcing a rotation is what `--keep-old` + re-run expresses, and a force flag is how a stray invocation destroys a working key.

## 14. Traceability

| Clause | Build ticket |
| --- | --- |
| §5 naming + title encoding | _to be filed_ |
| §7 R0–R3 (survey, generate, register, verify) | _to be filed_ |
| §7 R4–R7 (activate, repoint, revoke, report) | _to be filed_ |
| §7.6 compromised ordering | _to be filed_ |
| §8 CLI + exit codes | _to be filed_ |
| §10 rollback matrix | _to be filed_ |
| §12 offline test suite | _to be filed_ |

## 15. References

- [`docs/research/per-repo-deploy-key.md`](../research/per-repo-deploy-key.md) — §4 (superseded), §6 (the 2026-10-20 host rotation, the four traps, the orphan), §7 (the reversal).
- [`docs/specs/install-refactor.md`](install-refactor.md) §5/§6 — module ownership and the one-refusal convention this spec borrows.
- [ADR-0002](../adr/0002-env-single-source-no-inheritance.md) — the `.env` key gate, deliberately not extended to host keys (§3 out of scope).
- [ADR-0004](../adr/0004-launchers-live-in-bin.md) — why this script lives in `bin/` and why it is nonetheless installer-private.
- GitHub: [deploy keys API](https://docs.github.com/en/rest/deploy-keys), [SSH key fingerprints](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints), [`ssh_config(5)` `IdentitiesOnly`](https://man.openbsd.org/ssh_config#IdentitiesOnly).
