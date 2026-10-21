#!/usr/bin/env bash
# nodedeps.sh — the shared-node_modules platform guard (issue #138), module-owned.
#
# The repo's working tree is bind-mounted into the sandbox, so `node_modules/`
# is ONE directory seen by TWO platforms: the host (darwin-arm64 here) and the
# container (linux-arm64). esbuild ships a native binary per platform, and npm
# installs only the one matching the platform that ran it — so whichever side
# last ran `npm install` wins, and the other side dies at startup with:
#
#   You installed esbuild for another platform than the one you're currently using.
#
# That failure is pure noise to a reader (the message talks about copying
# node_modules between Windows and WSL) and it arrives AFTER the image check,
# looking like a sandcastle problem. The installer repairs it; the launchers
# refuse with the fix, because a launcher is the wrong place to rewrite a
# dependency tree.
#
# Contract: `esbuild` absent, or `@esbuild/<platform>` present → not a
# mismatch. Only "esbuild installed, host platform's binary missing" trips —
# that is the exact state, so a never-installed tree never blocks a first run.
#
# Functions take the directory and platform as arguments (no globals, no node
# call) so the offline tests can pin all three states without a dependency
# tree: test/nodedeps.test.mjs.

nd_die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

# nd_esbuild_mismatch NODE_MODULES PLATFORM
#   Prints the platform dirs that ARE installed and exits 0 on mismatch;
#   exits 1 when the tree is fine or esbuild was never installed.
nd_esbuild_mismatch() {
  local nm="$1" plat="$2"
  [[ -d "$nm/esbuild" ]] || return 1
  # No @esbuild/ tree at all means esbuild's optional platform packages were
  # never installed (or this is esbuild-wasm, which has none) — not this bug,
  # and not something a launcher should block on.
  [[ -d "$nm/@esbuild" ]] || return 1
  [[ -d "$nm/@esbuild/$plat" ]] && return 1
  ls "$nm/@esbuild" 2>/dev/null | paste -sd ' ' -
}

# nd_require_host_platform NODE_MODULES PLATFORM [CONTEXT]
#   Launcher-side refusal. `npm ci` (lockfile) is preferred over `npm install`:
#   it is what the lockfile already pins, and it cannot silently rewrite it.
nd_require_host_platform() {
  local nm="$1" plat="$2" ctx="${3:-launch}" found
  found="$(nd_esbuild_mismatch "$nm" "$plat")" || return 0
  nd_die "${ctx}: node_modules holds another platform's esbuild (found: ${found:-none}; this host needs @esbuild/${plat}).
  node_modules/ is shared with the sandbox through the bind mount, so an
  npm install run INSIDE the sandbox leaves native binaries your host cannot
  load. Repair on the host (not in the sandbox):
    rm -rf node_modules && npm ci
  Never run npm install inside the sandbox — it poisons this shared directory."
}

# nd_repair NODE_MODULES PLATFORM [CONTEXT]
#   Installer-side repair: rebuild the tree for this host, then prove it
#   took. Dies if the repair does not produce the platform binary — a
#   silently half-fixed tree is the failure this module exists to prevent.
#   npm's own output is captured to a temp log, not discarded (#178): when
#   both npm ci and npm install fail, the log tail is printed and the repair
#   dies — the old code swallowed both failures with `|| true` and its
#   post-check treated the vanished tree as "fine" (the never-installed
#   state), so the installer sailed on with NO node_modules and died much
#   later with an unrelated error. After any successful install, the
#   platform binary must EXIST — absent is fine only for a tree that was
#   never installed, never for one this function just rebuilt.
nd_repair() {
  local nm="$1" plat="$2" ctx="${3:-install}" found log
  found="$(nd_esbuild_mismatch "$nm" "$plat")" || return 0
  printf '==> node_modules holds another platform'"'"'s esbuild (found: %s) — reinstalling for %s …\n' "${found:-none}" "$plat" >&2
  rm -rf "$nm"
  log="$(mktemp "${TMPDIR:-/tmp}/nd-repair.XXXXXX")"
  if ! npm ci --no-fund --no-audit >"$log" 2>&1; then
    printf '==> npm ci failed — falling back to npm install\n' >&2
    if ! npm install --no-fund --no-audit >>"$log" 2>&1; then
      tail -n 20 "$log" >&2
      rm -f "$log"
      nd_die "${ctx}: npm ci and npm install both failed — node_modules was removed and NOT rebuilt (npm's error tail is above).
  Fix the cause (network, or package-lock.json out of sync with package.json), then re-run bin/init-repo.sh."
    fi
  fi
  rm -f "$log"
  # Proof, not hope: the host platform's binary must be present now. The
  # "absent tree is fine" rule above applies only BEFORE a repair — after
  # one, absent (or still the wrong platform) is the failed-repair state.
  if [[ ! -d "$nm/@esbuild/$plat" ]]; then
    found="$(nd_esbuild_mismatch "$nm" "$plat")" || found=""
    nd_die "${ctx}: node_modules still lacks @esbuild/${plat} after reinstalling (found: ${found:-none}).
  Run this by hand to see the error:
    rm -rf node_modules && npm ci"
  fi
}
