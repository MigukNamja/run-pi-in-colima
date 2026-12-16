# comment-gate — the no-comments policy gate

One folder for the comment gate: its policy pointer (below), its implementation
(`src/`), its suites (`test/`), and the wiring inventory that names this folder
from every layer that calls it (`docs/architecture/gates.md`, row "comments").
Relocated from `bin/lib/` by #422 as the gate-scale relocation; it is the only top-level gate folder —
no shared `gates/` tree exists, and this folder must not become one
(a second gate needing its own folder would reopen that).

## What crosses the seam

Nothing is imported from this folder by host code: the gate is
installer-**private** (`bin/lib/slice/shipmanifest.sh`'s host-only census) — it is
present in the tree, never shipped to provisioned repos, and never a member of
`SHIPMANIFEST_ENTRIES` or the payload. Cross the seam by **invoking** the
entrypoint, never by importing its modules:

- `src/nocomments.mjs` — the only supported entrypoint.
- `.githooks/pre-commit` (and `pre-merge-commit` via exec) invoke it for
  agentic commits, behind the `PI_CODING_AGENT` marker.
- `.githooks/pre-push` invokes it — via
  `.github/scripts/verify-local.sh --strict` — over a pushed range.
- `bin/lib/slice/afkslicelib/shipgate.sh` runs its `fix` mode as a reviewed post-pass (the AFK scaffold's comment-strip over the generated runner).
- Manual terminal commits are exempt **by design** (the human's
  flow is intentionally ungated); the pre-push gate is the floor.

## Interface

Modes of `node comment-gate/src/nocomments.mjs` (exit `0` clean, `1`
findings/failure, `2` usage or internal error):

- `check [--staged | --base <ref>] [--json] [files...] [--all]`
  - `--staged` — findings only on lines added in the staged diff; content is
    read from the index, never the working tree.
  - `--base REF` — findings only on lines added since merge-base(REF, HEAD);
    content is read from the committed tree at HEAD, never the working tree
    or the index, so uncommitted dirt cannot move a finding off its line.
  - no flag — whole-file check over the named files, or `--all` tracked.
- `fix [--dry-run] [--all | files...]` — strips banned comments in place;
  full-line comments are removed, trailing comments are cut and the line
  re-trimmed; JSDoc, shebangs and parser directives survive. Verified per
  language before writing; any verification failure restores the original
  bytes. A reviewed convenience, never the enforcement.
- `scope` — prints the language resolution for every tracked in-scope file.

Banned forms: `//`, non-doc `/* */`, and prose `#` comments in
js/ts/mjs/mts/ts/tsx, sh/bash, py, awk, yaml, Dockerfile (and `*.tpl`
templates). Kept forms: JSDoc `/** ... */` (including `/** Seam: ... */` test
headers), shebangs, Dockerfile `# syntax=`/`# escape=` directives, and
`uses: owner/action@<sha> # vX.Y.Z` workflow pins. Only added/changed lines
are judged; restored kept-form comments load from the content-pinned allowlist
in `src/nocomments/allowlist.mjs`.

Scope resolves by path, and a path can carry no extension: `lang.mjs`'s
`SHELL_BY_PATH` names the scripts git and this repo invoke by name — the five
`.githooks/*` and `bin/lib/gitshim/git`. They ran the gate for its whole life
without being judged by it, and were full of comments. `nocomments-scope.test.mjs`
and `nocomments-hookscope.test.mjs` hold the line: a tracked file with a
shebang that resolves to no language and carries no documented exclusion fails
the suite, so the next extensionless script cannot arrive quietly.

## Invariants

- **Fail closed**: a missing tool, a missing file, or an internal error is a
  nonzero exit — never silence.
- **Byte-identity on refusal**: `fix` either produces verified-equivalent
  output or restores the original bytes.
- **Zero dependencies**: node stdlib plus the system interpreters
  (bash, awk, node, python3); offline and deterministic.
- **One folder, one gate**: the gate's policy, code, tests and contract live
  here and only here; the cross-gate inventory stays in
  `docs/architecture/gates.md`. No other gate may move into this folder.
- **Owner tests stay adjacent**: `src/nocomments.mjs` and `src/nocomments/`
  are pinned to `test/nocomments.test.mjs` by
  `guards/libcoveragemap.test.mjs` (coverage census), whose owner-test
  references must name the module.

## Error modes

- `2` — usage error (unknown flag, missing argument) or internal error
  (unreadable file, lexer invariant violated); stderr names the cause.
- `1` — findings reported (or `fix` refused a rewrite it could not verify);
  with `--json`, findings are the parsed array on stdout.
- Missing node or this file at hook time: the pre-commit hook prints its
  install line and blocks the agentic commit — fail closed, never pass.

## Index

- Entrypoint: [`src/nocomments.mjs`](src/nocomments.mjs) (thin CLI; modules in
  [`src/nocomments/`](src/nocomments/) — language map, per-language lexers,
  git plumbing, allowlist, findings, fix, commands).
- Suites: [`test/nocomments.test.mjs`](test/nocomments.test.mjs) (bash/awk
  differential fixtures — the spec; the `nocomments-*.test.mjs` siblings
  carry js/py/yaml/Dockerfile fixtures, scoping, cli, fix, allowlist and
  hook e2e, with the shared factory in
  [`harness/lib/gate-harness.mjs`](harness/lib/gate-harness.mjs)),
  [`test/commitgate.test.mjs`](test/commitgate.test.mjs) +
  [`test/commitgate-failures.test.mjs`](test/commitgate-failures.test.mjs)
  (hook failure classification), [`test/qualitygate.test.mjs`](test/qualitygate.test.mjs)
  (comment-gate slice of the quality gate).
- Policy: the `AGENTS.md` pointers block carries the one-line rule;
  enforcement inventory: [`docs/architecture/gates.md`](../docs/architecture/gates.md)
  (row "comments"); census: `bin/lib/slice/shipmanifest.sh` (host-only) +
  `guards/servicefolder.test.mjs`.
