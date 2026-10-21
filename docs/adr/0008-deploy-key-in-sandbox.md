# ADR-0008: The sandbox holds this repo's read-write deploy key

**Status:** Superseded by [ADR-0012](0012-pat-is-the-sandbox-git-credential.md) · 2026-10-21 — the SSH deploy-key architecture this ADR introduced (`.sandcastle/ssh/` asset set, the `bin/lib/deploykey.sh` preflight, the SSH transport) is removed; the fine-grained PAT is the sandbox's only credential, over HTTPS. Retained below unmodified as the record of what shipped and why.
**Was:** Accepted · 2026-10-20 · supersedes [research `per-repo-deploy-key.md` §4](../research/per-repo-deploy-key.md) (which rejected the same option as "C"), the recommendation being reversed by owner decision the same day.
**Amends:** [ADR-0002](0002-env-single-source-no-inheritance.md) — a file carrier joins the `.env` carrier for exactly one secret.

## Context

Research §4 rejected an in-sandbox deploy key on the grounds that the absent credential *is* the integrity gate between untrusted issue text and the repo's history, and that removing it converts a structural boundary into a procedural one. That reasoning stands on its own terms; the owner has decided the trade the other way, for reasons the record should state plainly:

- The host's git access already rides a repo-scoped RW deploy key (research §6). Keeping the sandbox keyless meant the *agent* could not perform the git operations the same work needs — fetch before a run, push after a reviewed one — so every such step became a human round-trip on a machine that is already trusted to run the agent.
- The alternative credential in the picture was worse: a classic PAT with `repo` scope is capable of `gh api`-driven writes to every private repo the account can see (research §1). Replacing "no git credential + a wide PAT" with "one repo's RW deploy key + a repo-scoped fine-grained PAT" narrows the total blast radius even though it widens git access.
- The morning review gate survives as a **procedural** step (the human reviews before pushing, and `bin/afk.sh`'s guard still ends errored runs), not as an enforced one. This ADR records that the enforcement downgrade is deliberate and accepted, not overlooked.

## Decision

The sandbox receives **this repo's** read-write deploy key, mounted read-only, and nothing else:

1. **Carrier:** `.sandcastle/ssh/` on the host mounts read-only at `/home/agent/.ssh` in both slices. It holds three generated files:
   - `pi-deploy-key` — a copy of `~/.ssh/repos/<repo>_deploy_rw`, mode `0600`.
   - `config` — `Host github.com` **and** `Host <repo alias>` both resolving to `github.com`, `User git`, `IdentityFile /home/agent/.ssh/pi-deploy-key`, `IdentitiesOnly yes`, `UserKnownHostsFile /home/agent/.ssh/known_hosts`. The alias entry exists because the checkout's `origin` uses `github-run-pi-in-colima:` on the host (research §6.1) and must keep working unchanged inside the container.
   - `known_hosts` — GitHub's `github.com` host keys, pinned at install time via `ssh-keyscan`; never `StrictHostKeyChecking=no`.
2. **Generation, not commitment.** `.sandcastle/ssh/` is written by `bin/init-repo.sh` on every run and is **entirely gitignored**. Key material is never committed, never an image input, and never a build arg (the existing Dockerfile-leak rule applies unchanged).
3. **The key gate gains a file classification** (`bin/lib/deploykey.sh`, module-owned like `envcheck.sh`): file exists · mode `0600` · first line is the OpenSSH PEM header · path is not `PASTE_`-shaped. One refusal, naming the file and the fix. `bin/lib/secretgate.sh` gains the OpenSSH PEM shape so a committed private key dies at the generated-file gate.
4. **Host preflight before provisioning** (installer) and **file preflight before any image build** (both launchers): the key authenticates as the *repo* (`Hi <owner>/<repo>!`) and not as an account (`Hi <username>!` → refuse, naming the identity). This replaces the removed exit-128 tripwire with an explicit assertion — the failure mode research §6.2 documented now fails loudly instead of silently.
5. **`GH_TOKEN` stays required, scoped.** A deploy key cannot call the GitHub API (research §3.2), and the AFK slice's `github-issues` tracker is API-only. The token's recommended shape is a **fine-grained PAT** limited to this repo with `issues: write` + `contents: read` + `actions: read` (read-only, so a sandbox can read the workflow runs its own push started) — per research §4's "better lever", now the documented default rather than a hypothetical. The installer reports the token's **kind** from its prefix and cannot see this selection, so that line is a prompt to check the token page, not proof of scoping (#140).
6. **The sandbox's credential is this repo's, never the account's.** No `git config --global`, no agent forwarding, no `credential.helper` wired to a PAT, no second key. Anything broader is refused by the same preflight.

## Consequences

- **Push from inside the sandbox becomes ordinary.** `git push` no longer fails with exit 128; research §1's "[measured] push fails" evidence is obsolete by design. The boundary is now enforced by (a) the key being repo-scoped, (b) the preflight assertions, and (c) human review — not by absent plumbing.
- **Rotation matters more, not less.** A key that two machines share needs rotation more often than one that only the host holds; `docs/specs/deploy-key-rotation.md` is the procedure, and its multi-host title convention (`host-tag`) becomes load-bearing.
- **The container is no longer "keyless"** and the README posture text must stop saying it is. Any doc claiming "no push credential" is stale from this ADR forward.
- **A leak of `.sandcastle/ssh/pi-deploy-key` grants write to this repo only** — no other repo, no API. That is the entire argument for this decision over every alternative considered.
