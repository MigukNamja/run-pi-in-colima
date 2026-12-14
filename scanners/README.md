# scanners — the code-scanner dev tooling

One folder for the three code scanners the CI gate runs: the per-function
complexity census (`ccnscan`), the shell module-graph scanner (`graphscan`) and
the prefix-grouping scanner (`prefixscan`), with their `*lib/` modules in
`src/` and their suites in `test/`. Relocated from `bin/lib/` by #992 along the
`comment-gate/` (#422) precedent. `gitleakspin.sh` and `statsize.sh` stay in
`bin/lib/`: the launcher and installer source them at runtime.

## What crosses the seam

Nothing is imported from this folder by host code: the scanners are
dev tooling — **invoked, never imported**, and **not shipped**: present in the
tree, never a member of `SHIPMANIFEST_ENTRIES` or the payload
(`bin/lib/slice/shipmanifest.sh`'s host-only census). Cross the seam by running the
entrypoints with `python3`:

- `.githooks/pre-commit` runs `graphscan.py --register` / `--gate` and
  `ccnscan.py --files` over the tree (the file ceiling is absolute, so it runs on every commit).
- `.github/scripts/verifylocallib/steps.sh` and `prefixgroup.sh` run the `ccn`,
  `filelength`, `soft` and `prefixgroup` steps.
- `afk-run/src/afkq/afkq-softlimit.mjs` runs `ccnscan.py --soft`.
- `.github/scripts/growth-audit.sh` runs `graphscan.py --growth`.
- `package.json` scripts `ccn`, `complexity:growth`, `complexity:rebaseline`.

## Interface

Entrypoints (exit `0` clean, `1` findings, `2` usage or infrastructure error):

- `src/ccnscan.py <root> [--fail | --files | --soft [--base REF] | --json | --rebaseline-functions ...]` —
  per-function CCN and length census, absolute file ceilings plus the cap-crossing
  rule, warn-only soft limit.
- `src/graphscan.py [--gate [--base REF] | --register | --growth | --rebaseline | --tamper-check]` —
  the module graph against `.complexity-echelons.json`.
- `src/prefixscan.py --check <root>` — five or more files sharing a hyphen
  prefix in a `src` or `test` folder, against `.prefixgroup-baseline.json`;
  `--fix` is a human tool and is never gated.

## Invariants

- **Stdlib only**: python3 and git; offline and deterministic.
- **Resolved from its own directory**: each entry imports its `*lib/` package
  from beside itself, so the tree under scan never has to hold the scanner.
- **Baselines are rebaselined, never hand-edited**: the JSON baselines at the
  repo root embed paths and move through the scanners' `--rebaseline` modes.
- **The file ceiling has no baseline**: `filelength` is absolute at 300 code and
  400 data lines, and a change that carries a code file past its ceiling has to
  land it at or under 200.
- **Owner tests stay adjacent**: the suites in `test/` pin the entries and
  libs; `guards/libcoveragemap.test.mjs` names them.

## Error modes

- `2` — usage error, an unresolvable base ref or a base checker that could not
  run; stderr names the cause. The runner treats it as an environment fault.
- `1` — findings; the output names the file, function or module.

## Index

- Entrypoints: [`src/ccnscan.py`](src/ccnscan.py),
  [`src/graphscan.py`](src/graphscan.py), [`src/prefixscan.py`](src/prefixscan.py);
  modules in `src/ccnscanlib/`, `src/graphscanlib/`, `src/prefixscanlib/`.
- Suites: `test/ccnscan/*.test.mjs`, `test/complexity*.test.mjs`,
  `test/prefixscan*.test.mjs`, `test/softwire.test.mjs`, `test/tuigraph.test.mjs`.
- Enforcement inventory: [`docs/architecture/gates.md`](../docs/architecture/gates.md)
  (rows "complexity", "ccn", "filelength", "prefixgroup", "soft").
