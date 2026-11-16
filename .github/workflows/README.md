# These workflows are the definition, not the executor

Hosted Actions is account-usage-blocked on this private repo, so a job here may
not dispatch at all — and `main` carries no branch protection or rulesets. The
files in this directory therefore describe **what** is checked; they are not a
guarantee that anything ran.

The executor is [`../../.github/scripts/verify-local.sh`](../scripts/verify-local.sh)
(`npm run verify`), which runs the same commands on this machine over a commit
range. The blocking gates are hosted in `.githooks/pre-push`, which runs the
comment gate, the gitleaks scan, the ccn census, the file-length ceiling
(ADR-0059), the complexity baseline and
the change-scoped suite with `--strict` over exactly the commits being pushed,
for every committer.

| Workflow | What it checks | Local equivalent |
|---|---|---|
| `comment-gate.yml` | banned comments on added lines (ADR-0016) | `npm run verify -- --only comments`, and the push gate |
| `secret-scan.yml` | gitleaks over the branch's commits | `npm run verify -- --only secrets`, and the push gate |
| `test.yml` | the deps step's provisioning, the ccn census (ADR-0055), the file-length ceiling (ADR-0059), `npm run complexity`, then `npm test` | `npm run verify -- --only deps` / `--only ccn` / `--only filelength` / `--only complexity` / `--only suite` |
| `macos.yml` | the deps step's provisioning, then the suite on macOS — GNU-vs-BSD divergence | the deps step; the suite: **none on Linux**, needs a Mac |
| `quality-gate.yml` | the repowise health ratchet plus the touched-file floor, through the mirror's health step (ADR-0032, ADR-0056) | `npm run verify -- --only health`, and the push gate (advisory when the tool is absent) |
| `workflow-lint.yml` | actionlint over this directory | `npm run verify -- --only workflows` |
| `e2e-smoke.yml` | a live end-to-end launch | `npm run verify -- --only suite` covers its offline part |

Deliberately not deleted: re-enabling a hosted run (allowance reset, plan change,
or a self-hosted runner) makes these files authoritative again with no rewrite.
The trade-off, and the residuals this leaves, are recorded in
[ADR-0033](../../docs/adr/0033-local-ci-mirror-is-the-floor.md).

This table is per workflow **file**. The inventory per **gate** — one row across
all four wiring layers (extension, hooks, this directory, npm scripts), with the
executor command, the floor today, and the owning suite — is
[`../../docs/architecture/gates.md`](../../docs/architecture/gates.md)
(ADR-0034). A workflow added here needs a row there; `test/gatesmap.test.mjs`
enforces both directions.
