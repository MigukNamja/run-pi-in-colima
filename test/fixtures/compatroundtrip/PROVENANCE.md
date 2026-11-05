# compatroundtrip fixture provenance

Pinned fixture of the rendered artifacts this repo's installer wrote at an
older version of itself, consumed by `test/compatroundtrip.test.mjs`: the
current installer (`bin/init-repo.sh --skip-build`, fully offline) is re-run
over this scaffold and the result must be consumable.

## The pin (the version axis)

- Pinned commit: `066e1e5c61a79365496a62b7a9b812f4c43aba6d`
- Subject: `#92: spec pass on the parameterization contract (§4.1–§4.7 …)`
- The repo has no tags; this commit sha is the version axis. The era is
  post-`#92` (baked `MODEL_REF` is qualified as `greenpt/glm-5.3-flash`)
  and pre-ADR-0007/ADR-0010: `models.json` + `advisor.json` are still
  tracked and baked into the images via `COPY`, `Dockerfile`/`Dockerfile.afk`
  carry no render stamp, and `.sandcastle/entrypoint.sh` does not exist yet
  (that wrapper arrived with ADR-0007's config staging).

## Authoring method (byte-exact extraction, reviewable in the PR)

Every file under `scaffold/` was extracted from the pinned commit itself:

    git archive 066e1e5c61a79365496a62b7a9b812f4c43aba6d \
      -- .sandcastle bin/afk.sh bin/tui.sh bin/init-repo.sh bin/lib \
         package.json .gitignore .dockerignore | tar -x -C scaffold/

Two deliberate deviations from a byte-faithful historical checkout, neither
reachable by the installer:

1. `scaffold/bin/lib/tpl/` is pruned — provisioned repos never receive
   templates (#61); this repo carries them only because it is also the
   installer repo.
2. Files a provisioned host keeps untracked are NOT under `scaffold/` (which
   models exactly what the pin's tree tracked). They live under
   `host-state/` as authored artifacts and are placed by the harness.

## Authored host-state artifacts (`host-state/`)

- `sandcastle.env` → `.sandcastle/.env` (mode 0600 applied by the harness):
  the era's canonical template with key values pasted, plus — as the
  harness appends just before the re-run — a `COMPAT_CANARY=keep-me` line
  proving the write-once rule (the file is byte-preserved across the run).
  All values are the short synthetic dummy `dummy` — deliberately not
  secret-shaped and shorter than any credential token class — so this file
  can be committed.
- `image-build-hash` / `image-build-hash-afk` → `.sandcastle/.image-build-hash{,-afk}`:
  zero-filled hex, i.e. a stale hash from an old build. After the re-run the
  recomputed inputs differ, which offline (`--skip-build`, no docker daemon)
  surfaces as the expected "image does not exist yet" warning.

## Host context the harness synthesizes at run time (not stored here)

- Fake `$HOME/.pi/agent/models.json` — byte-identical to
  `scaffold/.sandcastle/models.json`: the host kept the same provider set
  (greenpt + splash + tensorx), so the copied baseline and the fresh
  regeneration agree and the models-baseline verdict must be "unchanged".
- Fake `$HOME/.pi/agent/npm/node_modules/<pkg>/package.json` for the seven
  NPM_EXTENSIONS, all at version 9.9.9 — the same synthetic pin the golden
  suite uses for render determinism.
- A scrubbed PATH (only the tools the installer needs, plus shims: `docker`
  answers only `info`, `gh` fails, `npm` fails loudly if ever invoked, `pi`
  echoes 1.2.3 so the re-render pins `@earendil-works/pi-coding-agent@1.2.3`).
- `node_modules` — a symlink to the checkout's installed devDependencies
  (created after the initial commit so it never enters the fixture repo).
- `bin/lib/tpl` absence, `node_modules` provenance, and the synthetic pins
  are all recorded here rather than in code comments (ADR-0016).

## What the consumer must hold

`scaffold/` = the tracked artifact set of a provisioned host at the pin
(launchers `bin/afk.sh` + `bin/tui.sh`, runner files `main.mts`/`tui.mts`/
`prompt.md`/`herdr-*.mjs`, both Dockerfiles, `models.json` + `advisor.json`,
`package.json`, gitignores, `.dockerignore`, era-`bin/lib` modules, the old
`bin/init-repo.sh` hosts keep). The suite re-runs the current installer over
a materialized copy of this set and asserts the round trip: the upgrade
succeeds offline, the preflight matrix passes against the post-upgrade
fixture, the `.env` is byte-preserved, the models baseline is read not
clobbered, shipped libraries are current, and the old Dockerfile/launcher
shapes upgrade in place — and that an old-version mutation (a `MODEL_REF`
naming a provider no longer in the copied set) fails with that reason named.

#357 note: the pin predates the `.env` deletion, so the fixture still
carries era-`.env` files (and its own `bin/lib/envexample.sh`). They are
deliberately NOT modernized: the pin is the version axis. The round-trip
suite asserts the upgrade consumes the old set as-is and that a live
`.sandcastle/.env` in the post-upgrade tree is refused by name.
