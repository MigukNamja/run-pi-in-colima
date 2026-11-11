# Observation note — the shared node_modules is a dynamic-runtime dependency, and one stall is unexplained (#563)

Status: **evidence and a ledger, not a decision.** The decisions live in
[ADR-0049](../adr/0049-the-shared-node-modules-carries-every-platform.md); this note keeps the two
things an ADR should not carry — an incident this repo cannot explain, and the list of fragility
this design *accepts* rather than removes.

## Q1 — What actually happened during the ten-minute stall?

**Observed.** On 2026-11-11 the first host run of the repair guard (macOS arm64, bash 3.2.57, node
v26.13.0, colima) hung for more than ten minutes and wrote **0 bytes** to its log, after having
already deleted `node_modules/@esbuild/darwin-arm64`. No `.nd-stage-*`, `.nd-old-*` or `.nd-lock-*`
existed — those are created only after `npm install` returns, so the tree's state could not
distinguish "npm is still fetching" from "the guard never reached the fetch". The blank log was the
only evidence that it was the latter.

**Eliminated.** The next host run, traced with `set -x` into `tmp/563-b.log`, shows every step of
that same guard completing in milliseconds: `nd_esbuild_version` (`node -e` on the installed
esbuild's `package.json`), `nd_have` (`node -e` on the platform package), the offline `npm install`
(served from npm's cache, no network), the staged publish, and the `docker info` probe. So the
`node` calls and `docker info` are not plausible blockers on this host, and the fetch path never
needed a network.

**Hypothesis, not finding.** The one step that sat between the first `node` call and the announce —
i.e. the only place a silent block could have been — was `ls -1 … | paste -sd ' ' -` in the old
`nd_found`, formatting the "found:" list. BSD `paste` and GNU `paste` disagree about `-`. It is now
`tr` only, so the question cannot be re-asked on the same code. Nobody took a trace of the original
run, so this remains unproven, and ADR-0049 claims only what is true by construction: no external
call on the launch path is unbounded, and no step on it is silent.

**What would settle it.** A trace. Any future stall of the repair path is diagnosed from the
launch's own `set -x` output — the first artifact to collect — never by re-reading this note.

## Q2 — Why does this class of failure keep recurring?

Because the dependency is **resolved at runtime, on a platform that is not necessarily the one that
installed it**. `node_modules/esbuild/lib/main.js` picks `@esbuild/<platform>-<arch>/bin/esbuild`
from `process.platform`/`process.arch` at `require` time, while npm installs only the running
platform's optional package and prunes the rest. One tree read by two runtimes (host + container)
therefore has a per-install flip built into it, and every flip used to be a full re-download.

This is structural, not bad luck. The ledger of the surfaces that remain:

| failure surface | why it exists | guarded now by | removed entirely by |
| --- | --- | --- | --- |
| install on either side prunes the other platform's binary | npm installs only `process.platform`'s optional dep | additive ensure at both launch gates; installer banner forbids `npm install`/`npm ci` inside the sandbox | vendoring both binaries and pointing `ESBUILD_BINARY_PATH` at them |
| one tree, two runtimes | the repo is bind-mounted into the container | one platform package per platform that reads the tree (ADR-0049) | running esbuild only inside the container |
| require-time resolution makes a half-written package a load error | esbuild resolves its binary from the package directory | staged publish: `.nd-stage-*` → rename, `.nd-lock-*` serialization, existence check as the last word | the same vendored-binary path |
| `--offline` can miss | npm's cache is keyed by the registry URL, so a registry change invalidates it | one `--prefer-offline` escalation, then a refusal naming the exact by-hand command | no npm on the launch path |
| a container-side `npm ci` still flips the tree | that is `npm ci`'s documented contract | the next host launch re-adds the package from cache in under a second | one runtime, or a per-platform tree |
| an emulated VM installs the *other* arch | the container reports the VM's arch, not the host's | `RPI_CONTAINER_PLATFORM` override over the `docker info` read | — (accepted) |

The escape hatch in that last column is real but unused: esbuild honours `ESBUILD_BINARY_PATH`
(`node_modules/esbuild/lib/main.js`, `isValidBinaryPath`), and this repo sets it nowhere. Vendoring
both platform binaries and setting it would take npm off the launch path for esbuild entirely —
tracked as its own ticket rather than folded into #563.

## Ledger after #564 — what the vendoring ticket took off the table

#564 (2026-11-11) built the escape hatch: both launch gates, the installer and the container's
`entrypoint.sh` now export `ESBUILD_BINARY_PATH` to a binary resolved per runtime — cache first,
then the npm-installed package when its version equals the pin — and a missing platform is fetched
once with one lockfile-verified `curl` into `.sandcastle/esbuild-cache/<version>/<platform>/`
(gitignored, dockerignored, never committed). npm is off the launch path entirely. The ledger's
"removed entirely by" column is now history for four of six rows:

- *install prunes the other platform's binary* — removed: the resolution does not need the platform
  packages at all when `ESBUILD_BINARY_PATH` is set, so a prune costs nothing until a gate re-resolves.
- *require-time half-written package* — removed: the published artifact is a staged rename under a
  publish lock, and the consumer reads the env path, not the package directory.
- *`--offline` can miss* — removed: no npm anywhere on the path; the one fetch is a plain `curl`
  whose integrity is checked against the lockfile before publication.
- *container-side `npm ci` flips the tree* — removed: the container's entrypoint sets the same env
  from the same version pin, so it reads whatever the host resolved; nothing flips.

What remains accepted: *one tree, two runtimes* (structural — the repo is bind-mounted), and the
emulated-VM arch case (`RPI_CONTAINER_PLATFORM` override stays). The `paste` stall of Q1 stays
equally unexplained — #564 rewrote the module around it without reproducing it; a future stall is
still diagnosed from the launch's own trace, never from this note.

**Scope.** ADR-0049's contract is esbuild's platform packages only. A compiled addon in the same
tree (`better-sqlite3`, `sharp`, rollup's native set) would have its own version of every row above
and needs its own audit; nothing here implies the shared tree is dual-platform in general.
