# Per-repo deploy key for .sandcastle — adopt or reject

**Status:** Research note resolving ticket [#64](https://github.com/MigukNamja/run-pi-in-colima/issues/64). Measured **from inside the running sandbox on 2026-10-19** at the point of claim — nothing carried from memory. Labels: **[measured]** (live probe this session), **[code]** (read from shipped source), **[repo]** (read from this repo), **[inference]** (reasoned from the above; said plainly where it is not proof). **Addendum 2026-10-20 (§6):** the *host-side* key named in §2 was made real and made to work; §4's sandbox decision is unchanged. §6 adds a **[reported]** label for host-side facts this session could not observe directly.

**Agent:** pi coding agent, running inside the colima sandbox (Docker container `3dfb136b1f6d`), as the resolver for ticket #64. This session runs on the branch an AFK/interactive run commits to — the note therefore lands as a local commit, pushed from the host by the human, per the README posture this note examines.

**LLM:** `greenpt/glm-5.3-flash` (the session model at time of writing).

**Prompt (verbatim, the ticket's four questions):**

> - Read-only vs read-write deploy key for the sandbox's git fetch/push (the AFK loop commits and merges to head, so likely RW).
> - What still needs the `GH_TOKEN` PAT regardless — deploy keys don't call the gh API, and the issue queue, labels, comments, and sub-issues all do.
> - Where the key material would live under the key gate (`bin/lib/envcheck.sh`), consistent with ADR-0002 (env single-source, no inheritance).
> - Rotation and blast radius vs the current PAT.

**Method:** live probes from inside the container — `gh auth status` (scopes only; the token itself was never printed or written), a `git push --dry-run` under `GIT_TERMINAL_PROMPT=0`, file-existence checks for every git credential surface, and a full read of the git config the sandbox shares with the host through the bind-mounted gitdir (`.git` → the host worktree's gitdir, so the *host repo's* config is readable here — this is the note's one genuinely host-side window). Cross-reads of the README security posture, `bin/init-repo.sh`, the launchers, `.sandcastle/main.mts`, `bin/lib/envcheck.sh`, `bin/lib/secretgate.sh`, and ADR-0002. No mutation of the tracker, the repo, or the credential state.

---

## 1. The premise, re-examined: the sandbox already holds a write-capable credential

The ticket (and the README) say the container has "no push credential". Re-measured today:

| Probe | Result | Evidence |
| --- | --- | --- |
| `gh auth status` scopes | `gist`, `read:org`, `repo`, `workflow` on a `gho_` token, account `MigukNamja` | **[measured]** |
| `~/.ssh`, `~/.git-credentials`, `~/.netrc` | all absent | **[measured]** |
| Repo-local `credential.helper` | `store` — set in the git config this sandbox shares with the host; nothing in `bin/` writes or removes it | **[measured]** |
| `gh`'s own git credential wiring (`gh auth setup-git`) | not configured — no `credential.<url>.helper` entries anywhere in the config | **[measured]** |
| `GIT_TERMINAL_PROMPT=0 git push --dry-run origin HEAD` | `remote: Repository not found.` / `fatal: Authentication failed`, exit **128** | **[measured]** |
| Repo visibility | **private** — so the `Repository not found` is the unauthenticated mask, not a missing remote | **[measured]** |

A classic PAT with `repo` scope includes **contents write on every private repo the account can see** [inference from documented scope semantics, on scopes measured above]. Nothing prevents `gh api`-driven commits from inside this container today. So the accurate statement is narrower than the README's: **the boundary is procedural friction, not capability** — git plumbing is absent (push fails, exit 128), while API-level write exists. A deploy-key decision has to be made against *that* landscape, because "give the sandbox a write path" is not what a deploy key would do — it would give the sandbox a *convenient, ordinary* write path where today only an awkward API-shaped one exists.

## 2. New evidence: the host already has a deploy key for this repo — on the SSH side

The host repo config (read through the bind-mounted gitdir) carries two credential-relevant lines **[measured]**:

```
core.sshcommand = ssh -F /dev/null -i /Users/davidharris/.ssh/repos/run-pi-in-colima_deploy_rw -o IdentitiesOnly=yes
credential.helper = store
```

- The `sshcommand` names a **read-write per-repo deploy key** (`run-pi-in-colima_deploy_rw`, `IdentitiesOnly`) — the exact mechanism this ticket asks about, already generated (or at least configured) host-side. Whether the key file itself exists is not verifiable from here [measured config; file existence an honest unknown].
- `remote.origin.url` is **HTTPS**, and there are **no `url.*.insteadOf` rewrites** [measured] — so for `origin`, the SSH command is inert and the live host push path is HTTPS via the `store` helper (credentials in the host's `~/.git-credentials`, outside this container's view) [inference].
- Inside the container the same `store` helper is **inert by absence**: it reads `$HOME/.git-credentials` = `/home/agent/.git-credentials`, which does not exist [measured]. That inertness is load-bearing for the boundary and is currently true by accident of packaging, not by any guard — a leftover-looking wiring that must stay a leftover.

So the question is not "build a deploy key from nothing" — the key half exists. The question is whether the *sandbox* should ever hold a copy.

## 3. The four questions

### 3.1 Read-only or read-write — and is either needed?

The premise deserves the first correction: **the shipped loop neither fetches nor pushes.** `merge-to-head` is the sandcastle runtime's *local* branch strategy (`.sandcastle/main.mts`: `branchStrategy: { type: "merge-to-head" }`) **[repo]**; a sweep of `bin/`, both launchers, `.sandcastle/main.mts` and `.sandcastle/prompt.md` finds no `git push`, `git fetch`, or `git pull` anywhere **[repo]**, and the push is the human's morning step by design (README security posture: "The container has NO push credential. You review the merged work in the morning and YOU push"; `bin/init-repo.sh:1179`: "no push credential and no SSH keys; YOU push") **[repo]**. Fetch is also unneeded: the working tree is bind-mounted, so origin-sync is a host-side `git pull` before launch **[repo + inference]**.

- **RW is the wrong answer even under the ticket's own framing.** An RW key makes `git push` an ordinary, unremarkable act for an agent whose input is untrusted issue text — it collapses the morning review gate, which is the one human step the AFK design retains. It adds *convenience*, not capability (§1: API write already exists) — and convenience is precisely the property the boundary exists to withhold **[inference]**.
- **RO has no consumer.** Nothing in the loop reads from origin; the host does sync better (it owns the worktree). An RO key would add a second guarded secret to buy nothing **[inference]**.
- **If ever adopted, RO-only, never RW** — recorded here so a future revisiter starts from the right floor.

### 3.2 What still needs `GH_TOKEN` regardless

Everything tracker-shaped: the issue queue, labels, comments, and sub-issues the AFK loop drives are REST calls through `gh` **[repo]**; a deploy key authenticates git-over-SSH only and cannot call the API [inference from GitHub's credential model]. `GH_TOKEN` therefore stays in `.env` and stays gated regardless of this decision. The corollary that matters: **`GH_TOKEN` must never be put on the git path** — `gh auth setup-git` would wire the wide PAT into every push, which is strictly worse than any deploy key (§3.4, option D) and silently deletes the "push fails" tripwire. It is measured *not* wired today **[measured]** and should stay that way.

### 3.3 Where the key material would live under the key gate (if ever adopted)

Not a `.env` line. `envcheck.sh`'s classifier is line-oriented — it greps `^KEY=` and classifies single-line values after quote-stripping **[code]** — while an OpenSSH private key is multi-line. Consistent-with-ADR-0002 shape:

- **A separate `.sandcastle/deploy_key`, 0600, gitignored, write-once** — the `.env` discipline applied to a file carrier. Delivered by the **existing working-tree bind mount** (README: the tree is mounted; nothing new to wire), and **never baked into an image** — the Dockerfile-leak rule (`bin/init-repo.sh:464`: a key in a Dockerfile is a leaked credential) **[repo]**.
- **Gate:** a new `envcheck`-style classification owning one canonical refusal — file exists · mode 0600 · first line `-----BEGIN OPENSSH PRIVATE KEY-----` · not `PASTE_`-shaped — thin adapters only, per the module's own rule **[code]**.
- **`secretgate.sh` gains the OpenSSH PEM shape**, so a committed private key dies at the generated-file gate like any other literal **[code]**.
- **Launcher preflights assert presence + mode** before any image build; the file never rides the environment (the launchers' `delete process.env` scrub is env-only, so an exported copy would escape every guard) **[code + inference]**.
- **SSH hygiene:** `IdentitiesOnly` (the host's own pattern, §2), pinned `github.com` host keys via a shipped read-only `known_hosts`, no agent forwarding **[inference]**.
- **ADR-0002 scopes itself to env vars** sourced from `.env` **[repo]** — a file-based secret needs one amendment clause (same rule — single source, no inheritance, gated — new carrier). Not a violation of the ADR; an amendment.

### 3.4 Rotation and blast radius vs the current PAT

| Credential held in the sandbox | Leak blast radius | Can push code? | Other repos? | API? | Rotation |
| --- | --- | --- | --- | --- | --- |
| Classic PAT, scopes `gist, read:org, repo, workflow` (today's `GH_TOKEN`) | **all** private repos + gists + workflow files + org read | yes — via API already | yes | yes | regenerate; update every consumer |
| RO deploy key | this repo, git read | no | no | no | regenerate pair; update one deploy-key entry |
| RW deploy key | this repo, git read-write | yes — git push | no | no | same |

On paper an RW deploy key is *narrower* than the incumbent PAT. But the incumbent's wide radius is already accepted and already in the container — so option C's real delta vs today is **not** capability (§1) but convenience and auditability: pushes become ordinary, unremarkable, and no longer fail loudly. The **failure is the feature**: today, any push attempt hits exit 128 **[measured]**, which makes an accidental push impossible and a deliberate push a host act — the tripwire that documents the boundary.

| Option | What it adds | What it costs | Verdict |
| --- | --- | --- | --- |
| **A. Status quo** — no key, push stays on the host | nothing | nothing | **adopt — keep** |
| B. RO deploy key | sandbox-side fetch nobody performs | second guarded secret, new gate surface, ADR amendment | reject |
| C. RW deploy key | frictionless push for untrusted-content-driven work | the morning review gate; the exit-128 tripwire | reject |
| D. `gh auth setup-git` — the PAT itself on the git path | zero new secrets | the *widest* credential on every push; tripwire gone, silently | reject — strictly worst |

## 4. The decision

**Reject the per-repo deploy key — both RO and RW — and keep push on the host.** The no-push rule is not an oversight waiting for a credential; it is the integrity gate between untrusted issue text and the repo's history, and it is currently enforced by the cheapest possible mechanism (absent plumbing, measured exit 128). Neither fetch (no consumer; host-side pull covers it) nor push (the human's morning step) justifies a second guarded secret.

**The better lever, if capability-level enforcement is ever wanted,** is not a deploy key but the token: a **fine-grained PAT scoped to this one repo with `issues: write` + `contents: read`** replaces the classic PAT's blanket `repo` scope. That converts the boundary from friction to impossibility (API commits stop working too), shrinks the leak radius to one repo, adds expiry-based rotation — and the sandbox sees nothing but a `GH_TOKEN`, so adoption is a host-side swap with no scaffold change [inference from GitHub's fine-grained PAT model]. Recorded as the recommendation *if* hardening is ever requested; not proposed as work now.

**Two loose ends this note leaves documented (not coded — implementation is explicitly out of scope for #64):**

1. The shared `credential.helper=store` is host plumbing (its credentials file lives in the host HOME); in-container it is inert only because `/home/agent/.git-credentials` is absent. That absence is load-bearing and must never be "fixed" — the README's posture bullet is the right home for one clarifying clause if the human wants it written down.
2. The README's "no push credential" stays true as written, but readers should not extend it to "no write capability" (§1); if the posture text is ever touched, that distinction is worth one sentence.

## 5. If ever revisited — the adoption map (so this note is the whole cost)

An RW key is pre-rejected (§3.1). For an RO key: generate the pair host-side (the `~/.ssh/repos/<repo>_deploy_rw` convention already exists, §2), register the public half as a read-only deploy key on the repo, place the private half at `.sandcastle/deploy_key` (0600, gitignored, write-once), extend `envcheck.sh` with the file-gate classification and `secretgate.sh` with the PEM shape, assert in both launcher preflights, ship a pinned `known_hosts`, amend ADR-0002 with the file-carrier clause, and add the offline tests for all of the above. Nothing here is hard; all of it exists only to serve a fetch no current code performs — which is why the answer stays no.

## 6. Resolution (2026-10-20): the host-side RW key works; the sandbox decision stands

Ticket #64 asked whether the *sandbox* should hold a deploy key. Answer: no (§4). Separately, the **host** already had an RW deploy key configured (§2) whose half-turn was broken — `remote.origin.url` was HTTPS and nothing exercised the key, so nobody noticed. On 2026-10-20 the host-side half was completed by hand. Nothing in this section reopens §3.1 or §4; it records the host credential that §4 keeps the sandbox away from, and the traps that make its rotation worth automating ([`../specs/deploy-key-rotation.md`](../specs/deploy-key-rotation.md)).

### 6.1 What is now true

| Fact | Value | Evidence |
| --- | --- | --- |
| Repo visibility | private; single collaborator `MigukNamja` | **[measured]** `gh repo view --json isPrivate`, `gh api …/collaborators` |
| Host interactive identity | `DavidHarrisTW` (one user SSH key, `SHA256:FZGQdz98OtotQ/ArzV8Kue5qkzqulvEtP3Ai1P/k3AY`, added 2026-10-09) | **[measured]** `gh api users/DavidHarrisTW/keys`; **[reported]** the greeting |
| Repo admin identity | `MigukNamja` — the only identity that can register a deploy key here | **[measured]** `viewerPermission: ADMIN` on the container token |
| Live deploy key | id `167096741`, title `host rw`, `read_only: false`, public half `…KZQIZ9H7JU394iNbJVFrESD`, added 2026-10-20T18:13Z | **[measured]** `gh api repos/…/keys` |
| Private half | `~/.ssh/repos/run-pi-in-colima_deploy_rw`, host-only, never in the tree | **[reported]** |
| Checkout plumbing | `core.sshCommand` = `ssh -F /dev/null -i ~/.ssh/repos/run-pi-in-colima_deploy_rw -o IdentitiesOnly=yes` (or the `github-run-pi-in-colima` alias, if §6.3's permanent form was adopted) | **[reported]** `git config --get core.sshCommand`; must be re-measured, the two forms are interchangeable |
| Read + write | `git clone` succeeded (2095 objects); `git push --dry-run` → `Everything up-to-date` | **[reported]** |

§2's measured `remote.origin.url = HTTPS` is **superseded** for this checkout: origin is now `git@github.com:MigukNamja/run-pi-in-colima.git` (or the alias form), so the SSH command is live rather than inert. The `credential.helper = store` line is untouched by this work and its post-change state was not re-measured **[honest unknown]**.

### 6.2 The four traps (each cost a failed attempt on 2026-10-20)

1. **A *user* key and a *deploy* key are distinguishable only by GitHub's greeting.** A deploy key greets `Hi MigukNamja/run-pi-in-colima!` — the **repo**. A user key greets `Hi DavidHarrisTW!` — an **account**. `ssh -T` still exits 1 on success, so the greeting is the assertion, not the exit code.
2. **`IdentitiesOnly=yes` does not mean "only the `-i` file".** Per `ssh_config(5)` it means "only identities explicitly configured in *config files* or on the command line" — so a stray `Host github.com` / `IdentityFile` block in `~/.ssh/config` keeps being offered, and GitHub accepts the account key first. Every probe in the working setup therefore carries **`-F /dev/null`**: read no config at all.
3. **"Repository not found" is the identity-mismatch mask, never a permissions error.** The repo is private, so an authenticated-but-unauthorized identity is told the repo does not exist. It says nothing about keys, networks, or paths — the first question is always *which identity greeted me*.
4. **A key already in use as an account key can never become a deploy key.** GitHub refuses the duplicate. Rotation must always allocate a **fresh** pair; a filename that once held a personal key is poisoned forever.

Two smaller ones, both shell-level rather than credential-level: a `GIT_SSH_COMMAND=` prefix is scoped to that single command (a following `git push` silently reverts to the broken path), and a long `core.sshCommand` pasted with a line break stores a literal newline that ssh reads as `-o` with no argument. Both are reasons the automation in the rotation spec writes config through `git config`/`gh api` and re-reads it rather than echoing commands for a human to paste.

### 6.3 Standing recommendations

- **Pin `known_hosts`** for the host's git traffic (`ssh -F /dev/null` bypasses the user config, not `known_hosts`); a first-run host-key prompt is acceptable for a human, not for a script.
- **Never widen the credential to make rotation easier.** The temptation — `git config --global core.sshCommand …` or adding `DavidHarrisTW` as a collaborator — trades a one-repo key for host-wide or account-wide access. §4's reasoning applies verbatim to the host.
- **Delete orphaned deploy keys.** `167094944` (public half `…IPSqdNXaa23OAJuS09kJ8rPG`, write access, added 2026-10-20T17:53Z) has no private half on any known host and can never authenticate; it survived as a write-capable credential on the repo for no reason. Rotation should make this state unreachable (spec §7).

## Sources

**Primary — live probes this session (2026-10-19, container `3dfb136b1f6d`):** `gh auth status` (scopes), `git push --dry-run` (exit 128), `git config --list --show-origin` (helper, sshcommand, no insteadOf rewrites), file-existence checks (`~/.ssh`, `~/.git-credentials`, `~/.netrc`), `gh repo view --json isPrivate`.

**Repo:** `README.md` (security posture, AFK mode, morning checklist) · `bin/init-repo.sh` (L464 Dockerfile-leak rule, L1179 no-push posture) · `.sandcastle/main.mts` (`branchStrategy: merge-to-head`, env scrub) · `bin/afk.sh`, `bin/tui.sh` (key-gate preflights, env-only scrub) · `bin/lib/envcheck.sh` (line-oriented classifier) · `bin/lib/secretgate.sh` (shape matchers) · `docs/adr/0002-env-single-source-no-inheritance.md` · `.sandcastle/prompt.md` (no push/fetch/merge instructions).

**Cross-references:** ticket [#64](https://github.com/MigukNamja/run-pi-in-colima/issues/64) (the four questions and the earlier in-container findings comment, re-verified here) · docs/research/sandbox-provider-reachability.md (the measurement conventions this note follows).
