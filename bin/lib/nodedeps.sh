#!/usr/bin/env bash

nd_die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

nd_esbuild_mismatch() {
  local nm="$1" plat="$2"
  [[ -d "$nm/esbuild" ]] || return 1
  [[ -d "$nm/@esbuild" ]] || return 1
  [[ -d "$nm/@esbuild/$plat" ]] && return 1
  ls "$nm/@esbuild" 2>/dev/null | paste -sd ' ' -
}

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
  if [[ ! -d "$nm/@esbuild/$plat" ]]; then
    found="$(nd_esbuild_mismatch "$nm" "$plat")" || found=""
    nd_die "${ctx}: node_modules still lacks @esbuild/${plat} after reinstalling (found: ${found:-none}).
  Run this by hand to see the error:
    rm -rf node_modules && npm ci"
  fi
}
