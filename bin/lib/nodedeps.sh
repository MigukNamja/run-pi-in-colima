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
#   Installer-side repair: rebuild the tree for this host, then prove it took.
#   Dies if the repair does not produce the platform binary — a silently
#   half-fixed tree is the failure this module exists to prevent.
nd_repair() {
  local nm="$1" plat="$2" ctx="${3:-install}" found
  found="$(nd_esbuild_mismatch "$nm" "$plat")" || return 0
  printf '==> node_modules holds another platform'"'"'s esbuild (found: %s) — reinstalling for %s …\n' "${found:-none}" "$plat" >&2
  rm -rf "$nm"
  npm ci --no-fund --no-audit >/dev/null 2>&1 || npm install --no-fund --no-audit >/dev/null 2>&1 || true
  found="$(nd_esbuild_mismatch "$nm" "$plat")" || return 0
  nd_die "${ctx}: node_modules still lacks @esbuild/${plat} after reinstalling (found: ${found:-none}).
  Run this by hand to see the error:
    rm -rf node_modules && npm ci"
}
