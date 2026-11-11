#!/usr/bin/env bash

ND_LOCK_BUDGET_DS="${ND_LOCK_BUDGET_DS:-100}"
ND_LOCK_STALE_S="${ND_LOCK_STALE_S:-60}"

nd_die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

nd_ok() {
  [[ -f "$1/bin/esbuild" ]]
}

nd_have() {
  local nm="$1" plat="$2" want="${3:-}" pj v
  nd_ok "$nm/@esbuild/$plat" || return 1
  [[ "$want" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || return 0
  pj="$nm/@esbuild/$plat/package.json"
  [[ -f "$pj" ]] || return 1
  v="$(node -e 'process.stdout.write(require(require("path").resolve(process.argv[1])).version||"")' "$pj" 2>/dev/null)" || v=""
  [[ "$v" == "$want" ]]
}

nd_found() {
  local nm="$1" out
  [[ -d "$nm/@esbuild" ]] || { printf 'none'; return 0; }
  out="$(ls -1 "$nm/@esbuild" 2>/dev/null | tr '\n' ' ')"
  printf '%s' "${out% }"
}

nd_bounded() {
  local budget="$1" i=0 pid rc=0
  shift
  "$@" &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    i=$((i + 1))
    if [[ $i -gt $budget ]]; then
      kill -TERM "$pid" 2>/dev/null
      sleep 0.2
      kill -KILL "$pid" 2>/dev/null
      wait "$pid" 2>/dev/null || true
      return 124
    fi
    sleep 0.1
  done
  wait "$pid" || rc=$?
  return $rc
}

nd_platform_arch() {
  case "$1" in
    aarch64|arm64) printf 'arm64' ;;
    x86_64|amd64|x64) printf 'x64' ;;
    armv7l|armv7) printf 'arm' ;;
    '') printf '' ;;
    *) printf '%s' "$1" ;;
  esac
}

nd_container_platform() {
  local arch
  if [[ -n "${RPI_CONTAINER_PLATFORM:-}" ]]; then
    printf '%s' "$RPI_CONTAINER_PLATFORM"
    return 0
  fi
  arch="$(nd_bounded "${ND_DOCKER_BUDGET_DS:-50}" docker info --format '{{.Architecture}}' 2>/dev/null)" || arch=""
  [[ -n "$arch" ]] || arch="$(node -p 'process.arch' 2>/dev/null)" || arch=""
  arch="$(nd_platform_arch "$arch")"
  [[ -n "$arch" ]] || return 1
  printf 'linux-%s' "$arch"
}

nd_esbuild_version() {
  local nm="$1" plat="$2" v=""
  if [[ -f "$nm/esbuild/package.json" ]]; then
    v="$(node -e 'const p=require(require("path").resolve(process.argv[1]));const d=(p.optionalDependencies||{})["@esbuild/"+process.argv[2]]||"";process.stdout.write(d.replace(/^[^0-9]*/,""))' "$nm/esbuild/package.json" "$plat" 2>/dev/null)" || v=""
  fi
  if [[ -z "$v" && -f package-lock.json ]]; then
    v="$(node -e 'const l=require(require("path").resolve(process.argv[1]));const e=(l.packages||{})["node_modules/@esbuild/"+process.argv[2]];process.stdout.write((e&&e.version)||"")' package-lock.json "$plat" 2>/dev/null)" || v=""
  fi
  printf '%s' "$v"
  [[ -n "$v" ]]
}

nd_lock_stale() {
  local d="$1" at now age
  [[ -d "$d" ]] || return 1
  [[ -f "$d/at" ]] || return 0
  at="$(cat "$d/at" 2>/dev/null)" || at=""
  [[ "$at" =~ ^[0-9]+$ ]] || return 0
  now="$(date +%s)" || return 1
  age=$((now - at))
  [[ $age -gt $ND_LOCK_STALE_S ]]
}

nd_lock() {
  local d="$1" tries=0
  mkdir "$d" 2>/dev/null && { date +%s >"$d/at" 2>/dev/null || true; return 0; }
  while [[ $tries -lt $ND_LOCK_BUDGET_DS ]]; do
    sleep 0.1
    mkdir "$d" 2>/dev/null && { date +%s >"$d/at" 2>/dev/null || true; return 0; }
    tries=$((tries + 1))
  done
  if nd_lock_stale "$d"; then
    rm -rf "$d"
    mkdir "$d" 2>/dev/null && { date +%s >"$d/at" 2>/dev/null || true; return 0; }
  fi
  return 1
}

nd_publish() {
  local nm="$1" plat="$2" src="$3" dest="$nm/@esbuild/$plat" stage old lock="$nm/@esbuild/.nd-lock-$plat" rc=0
  if ! nd_lock "$lock"; then
    if nd_ok "$dest"; then return 0; fi
    return 1
  fi
  rm -rf "$nm"/@esbuild/.nd-stage-"$plat".* "$nm"/@esbuild/.nd-old-"$plat".*
  stage="$nm/@esbuild/.nd-stage-$plat.$$"
  old="$nm/@esbuild/.nd-old-$plat.$$"
  if ! cp -R "$src" "$stage"; then
    rm -rf "$stage" "$old" "$lock"
    return 1
  fi
  if [[ -e "$dest" ]]; then mv "$dest" "$old" || true; fi
  if ! mv "$stage" "$dest"; then
    rm -rf "$stage"
    if [[ -e "$old" && ! -e "$dest" ]]; then mv "$old" "$dest" || true; fi
  fi
  rm -rf "$old" "$lock"
  nd_ok "$dest" || rc=1
  return $rc
}

nd_topup() {
  local nm="$1" plat="$2" ver="${3:-}" tmp log rc
  [[ -n "$ver" ]] || return 2
  tmp="$(mktemp -d "${TMPDIR:-/tmp}/nd-topup.XXXXXX")" || return 1
  log="$tmp/npm.log"
  if ! nd_bounded "${ND_NPM_BUDGET_DS:-2400}" npm install --prefix "$tmp/nm" --no-save --ignore-scripts --force --no-audit --no-fund --offline "@esbuild/$plat@$ver" >"$log" 2>&1; then
    if ! nd_bounded "${ND_NPM_BUDGET_DS:-2400}" npm install --prefix "$tmp/nm" --no-save --ignore-scripts --force --no-audit --no-fund --prefer-offline "@esbuild/$plat@$ver" >>"$log" 2>&1; then
      tail -n 20 "$log" >&2
      rm -rf "$tmp"
      return 1
    fi
  fi
  if [[ ! -f "$tmp/nm/node_modules/@esbuild/$plat/bin/esbuild" ]]; then
    tail -n 20 "$log" >&2
    rm -rf "$tmp"
    return 1
  fi
  mkdir -p "$nm/@esbuild" || { rm -rf "$tmp"; return 1; }
  rc=0
  nd_publish "$nm" "$plat" "$tmp/nm/node_modules/@esbuild/$plat" || rc=$?
  rm -rf "$tmp"
  return $rc
}

nd_ensure() {
  local nm="$1" plat="$2" ctx="${3:-launch}" found ver="" rc
  if [[ ! -d "$nm/esbuild" ]]; then return 0; fi
  if nd_ok "$nm/@esbuild/$plat"; then
    ver="$(nd_esbuild_version "$nm" "$plat")" || ver=""
    if [[ -z "$ver" ]] || nd_have "$nm" "$plat" "$ver"; then return 0; fi
  fi
  found="$(nd_found "$nm")"
  printf '==> no current @esbuild/%s in node_modules (found: %s) — adding just that package; nothing else is touched …\n' "$plat" "${found:-none}" >&2
  [[ -n "$ver" ]] || { ver="$(nd_esbuild_version "$nm" "$plat")" || ver=""; }
  rc=0
  nd_topup "$nm" "$plat" "$ver" || rc=$?
  if [[ $rc -eq 0 ]]; then return 0; fi
  if [[ $rc -eq 2 ]]; then
    nd_die "${ctx}: @esbuild/${plat} is not in package-lock.json and node_modules/esbuild does not pin it, so the repair cannot know a version.
  Reinstall the dependency tree on the host (never inside the sandbox): rm -rf node_modules && npm ci
  then re-run bin/init-repo.sh."
  fi
  nd_die "${ctx}: could not add @esbuild/${plat} to node_modules (found: ${found:-none}).
  node_modules is shared with the sandbox through the bind mount, so it must carry
  every platform that reads it. Nothing was removed — the existing tree is intact.
  Run this on the host (npm's error tail is above):
    npm install --no-save --force --ignore-scripts @esbuild/${plat}${ver:+@$ver}
  Then re-run the launcher; if it still refuses, re-run bin/init-repo.sh."
}

nd_require_host_platform() {
  local nm="$1" host="$2" ctx="${3:-launch}" cp
  if [[ ! -d "$nm/esbuild" ]]; then return 0; fi
  nd_ensure "$nm" "$host" "$ctx"
  cp="$(nd_container_platform)" || return 0
  if [[ "$cp" == "$host" ]]; then return 0; fi
  nd_ensure "$nm" "$cp" "$ctx"
}
