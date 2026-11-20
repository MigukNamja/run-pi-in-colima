# These workflows are the definition, not the executor

Hosted Actions is account-usage-blocked on this private repo, so a job here may
not dispatch at all — and `main` carries no branch protection or rulesets. The
files in this directory therefore describe **what** is checked; they are not a
guarantee that anything ran.

The executor is [`../../.github/scripts/verify-local.sh`](../scripts/verify-local.sh)
(`npm run verify`), which runs the same commands on this machine over a commit
range. The blocking gates are hosted in `.githooks/pre-push`, which runs the
comment gate, the gitleaks scan, the ccn census, the file-length ceiling
, the complexity baseline and
the change-scoped suite with `--strict` over exactly the commits being pushed,
for every committer.

| Workflow | What it checks | Local equivalent |
|---|---|---|
| `comment-gate.yml` | banned comments on added lines | `npm run verify -- --only comments`, and the push gate |
| `secret-scan.yml` | gitleaks over the branch's commits | `npm run verify -- --only secrets`, and the push gate |
| `test.yml` | the deps step's provisioning, the ccn census, the file-length ceiling, `npm run complexity`, then `npm test` | `npm run verify -- --only deps` / `--only ccn` / `--only filelength` / `--only complexity` / `--only suite` |
| `macos.yml` | the deps step's provisioning, then the suite on macOS — GNU-vs-BSD divergence | the deps step; the suite: **none on Linux**, needs a Mac |
| `quality-gate.yml` | the repowise health ratchet plus the touched-file floor, through the mirror's health step | `npm run verify -- --only health`, and the push gate (advisory when the tool is absent) |
| `growth-audit.yml` | the weekly fan-out growth audit: files or updates one standing issue per flagged module | `npm run complexity:growth` (the report; filing is workflow only) |
| `workflow-lint.yml` | actionlint over this directory | `npm run verify -- --only workflows` |
| `e2e-smoke.yml` | a live end-to-end launch | `npm run verify -- --only suite` covers its offline part |

Deliberately not deleted: re-enabling a hosted run (allowance reset, plan change,
or a self-hosted runner) makes these files authoritative again with no rewrite.
The trade-off, and the residuals this leaves, are recorded in
`docs/architecture/gates.md`.

This table is per workflow **file**. The inventory per **gate** — one row across
all four wiring layers (extension, hooks, this directory, npm scripts), with the
executor command, the floor today, and the owning suite — is
[`../../docs/architecture/gates.md`](../../docs/architecture/gates.md)
. A workflow added here needs a row there; `guards/gatesmap.test.mjs`
enforces both directions.
