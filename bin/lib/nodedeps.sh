#!/usr/bin/env bash
source "$(dirname "${BASH_SOURCE[0]}")/platform.sh"
ND_FETCH_BUDGET_DS="${ND_FETCH_BUDGET_DS:-2400}"

nd_die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

nd_ok() {
  [[ -f "$1/bin/esbuild" ]] && si_binary_ok "$1/bin/esbuild" "$2"
}

nd_have() {
  local nm="$1" plat="$2" want="${3:-}" pj v
  nd_ok "$nm/@esbuild/$plat" "$plat" || return 1
  [[ "$want" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || return 0
  pj="$nm/@esbuild/$plat/package.json"
  [[ -f "$pj" ]] || return 1
  v="$(node -e 'process.stdout.write(require(require("path").resolve(process.argv[1])).version||"")' "$pj" 2>/dev/null)" || v=""
  [[ "$v" == "$want" ]]
}

nd_bounded() {
  local budget="$1" i=0 pid rc=0 cap
  shift
  cap="$(mktemp "${TMPDIR:-/tmp}/ndbounded.XXXXXX")" || return 124
  "$@" >"$cap" &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    i=$((i + 1)); [[ $i -gt $budget ]] && break
    sleep 0.1
  done
  if [[ $i -gt $budget ]]; then
    kill -TERM "$pid" 2>/dev/null; sleep 0.2; kill -KILL "$pid" 2>/dev/null
    wait "$pid" 2>/dev/null || true; rc=124
  else
    wait "$pid" || rc=$?
  fi
  cat "$cap" 2>/dev/null || true; rm -f "$cap" 2>/dev/null || true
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

nd_cache_root() {
  printf '%s' "${ND_CACHE_DIR:-.sandcastle/esbuild-cache}"
}

nd_cache_bin() {
  printf '%s/%s/%s/bin/esbuild' "$(nd_cache_root)" "$1" "$2"
}

nd_lock_field() {
  local out
  [[ -f package-lock.json ]] || return 1
  out="$(node -e 'const l=require(require("path").resolve(process.argv[1]));const e=(l.packages||{})["node_modules/@esbuild/"+process.argv[2]]||{};process.stdout.write(String(e[process.argv[3]]||""))' package-lock.json "$1" "$2" 2>/dev/null)" || out=""
  [[ -n "$out" ]] || return 1
  printf '%s' "$out"
}

nd_tgz_integrity() {
  node -e 'const c=require("crypto"),f=require("fs");const h=c.createHash("sha512");h.update(f.readFileSync(process.argv[1]));process.stdout.write("sha512-"+h.digest("base64"))' "$1" 2>/dev/null
}

nd_abspath() {
  case "$1" in
    /*) printf '%s' "$1" ;;
    *) printf '%s' "$PWD/$1" ;;
  esac
}

nd_resolved() {
  local cache
  cache="$(nd_cache_bin "$3" "$2")"
  [[ -x "$cache" ]] && si_binary_ok "$cache" "$2" && { nd_abspath "$cache"; return 0; }
  if nd_have "$1" "$2" "$3"; then
    nd_abspath "$1/@esbuild/$2/bin/esbuild"
    return 0
  fi
  return 1
}

nd_fetch_download() {
  local root="$1" plat="$2" ver="$3" url="$4" integrity="$5" ctx="$6" tgz log actual
  tgz="$root/.fetch-${plat}.$$.tgz"
  log="$root/.fetch-${plat}.$$.log"
  printf '==> no esbuild binary for %s@%s in the cache or node_modules — fetching it once into %s (one curl; npm is not involved) …\n' "$plat" "$ver" "$root" >&2
  if ! nd_bounded "$ND_FETCH_BUDGET_DS" si_curl host "${ctx}: curl fetch of @esbuild/${plat}@${ver}" -fsSL --retry 2 --retry-delay 1 -o "$tgz" "$url" >"$log" 2>&1; then
    tail -n 5 "$log" >&2
    rm -rf "$tgz" "$log"
    nd_die "${ctx}: could not fetch the @esbuild/${plat}@${ver} binary into the esbuild cache (${root}) — curl's output tail is above.
  Nothing was removed: node_modules and the cache are intact, and the launch stays refused until a binary resolves.
  Check connectivity and re-run ${ctx}; the fetch is one curl per platform per version, cached under the version it was verified for.
  By hand on the host (never inside the sandbox): bash bin/lib/safeinstall.sh host install --no-save --force --ignore-scripts @esbuild/${plat}@${ver} — then re-run ${ctx}."
  fi
  rm -f "$log"
  actual="$(nd_tgz_integrity "$tgz")" || actual=""
  if [[ "$actual" != "$integrity" ]]; then
    rm -rf "$tgz"
    nd_die "${ctx}: the @esbuild/${plat}@${ver} tarball's sha512 does not match package-lock.json's integrity — nothing was cached or installed.
  Re-run ${ctx} to retry the download; if it repeats, verify the network path before trusting it.
  Nothing was removed: node_modules and the cache are intact."
  fi
  printf '%s' "$tgz"
}

nd_fetch_unpack() {
  local root="$1" plat="$2" ver="$3" tgz="$4" ctx="$5" stage="$root/.fetch-stage-${plat}.$$"
  if ! mkdir -p "$stage" 2>/dev/null || ! tar -xzf "$tgz" -C "$stage" 2>/dev/null; then
    rm -rf "$stage" "$tgz"
    nd_die "${ctx}: the @esbuild/${plat}@${ver} download did not unpack into the expected package shape — nothing was cached.
  Re-run ${ctx} to retry; nothing was removed: node_modules and the cache are intact."
  fi
  rm -f "$tgz"
  if ! si_binary_ok "$stage/package/bin/esbuild" "$plat"; then
    rm -rf "$stage"
    nd_die "${ctx}: the @esbuild/${plat}@${ver} tarball carries no ${plat} bin/esbuild binary — nothing was cached.
  Re-run ${ctx} to retry; nothing was removed: node_modules and the cache are intact."
  fi
  printf '%s' "$stage"
}

nd_publish_lock() {
  local lock="$1" tries=0
  until mkdir "$lock" 2>/dev/null; do
    sleep 0.1
    tries=$((tries + 1))
    if [[ $tries -ge 100 ]]; then
      rm -rf "$lock"
      mkdir "$lock" 2>/dev/null || true
      break
    fi
  done
}

nd_fetch_publish() {
  local root="$1" plat="$2" ver="$3" tgz="$4" ctx="$5" stage dest lock
  stage="$(nd_fetch_unpack "$root" "$plat" "$ver" "$tgz" "$ctx")"
  chmod +x "$stage/package/bin/esbuild" 2>/dev/null || true
  mkdir -p "$root/$ver" 2>/dev/null || true
  dest="$root/$ver/$plat"
  lock="$root/.publish-$plat.lock"
  nd_publish_lock "$lock"
  if [[ -e "$dest" ]]; then
    rm -rf "$stage"
  elif mv "$stage/package" "$dest" 2>/dev/null; then
    :
  else
    rm -rf "$stage" "$lock"
    nd_die "${ctx}: could not publish the @esbuild/${plat}@${ver} binary into ${dest} — nothing was cached.
  Check the write permissions on ${root}, then re-run ${ctx}.
  Nothing was removed: node_modules and the cache are intact."
  fi
  rm -rf "$stage" "$lock"
  [[ -x "$(nd_cache_bin "$ver" "$plat")" ]] || nd_die "${ctx}: the @esbuild/${plat}@${ver} cache entry is missing after publish (bug — please report).
  Nothing was removed: node_modules and the cache are intact."
  nd_abspath "$(nd_cache_bin "$ver" "$plat")"
}

nd_fetch() {
  local nm="$1" plat="$2" ctx="${3:-launch}" ver="${4:-}" root url integrity tgz
  [[ -n "$ver" ]] || { ver="$(nd_esbuild_version "$nm" "$plat")" || ver=""; }
  if [[ -z "$ver" ]]; then
    nd_die "${ctx}: @esbuild/${plat} is not in package-lock.json and node_modules/esbuild does not pin it, so the repair cannot know a version.
  Reinstall the dependency tree on the host (never inside the sandbox): rm -rf node_modules && bash bin/lib/safeinstall.sh host ci
  then re-run ${ctx}."
  fi
  root="$(nd_cache_root)"
  url="$(nd_lock_field "$plat" resolved)" || url=""
  [[ -n "$url" ]] || url="https://registry.npmjs.org/@esbuild/${plat}/-/${plat}-${ver}.tgz"
  integrity="$(nd_lock_field "$plat" integrity)" || integrity=""
  if [[ -z "$integrity" ]]; then
    nd_die "${ctx}: package-lock.json carries no @esbuild/${plat} entry, so the ${ver} download cannot be verified against a known checksum.
  Refresh the lockfile on the host (never inside the sandbox): bash bin/lib/safeinstall.sh host install
  then re-run ${ctx}."
  fi
  mkdir -p "$root" 2>/dev/null || true
  tgz="$(nd_fetch_download "$root" "$plat" "$ver" "$url" "$integrity" "$ctx")"
  nd_fetch_publish "$root" "$plat" "$ver" "$tgz" "$ctx"
}

nd_ensure() {
  local nm="$1" plat="$2" ctx="${3:-launch}" ver="" bin=""
  [[ -d "$nm/esbuild" ]] || return 0
  ver="$(nd_esbuild_version "$nm" "$plat")" || ver=""
  if [[ -z "$ver" ]]; then
    nd_die "${ctx}: @esbuild/${plat} is not in package-lock.json and node_modules/esbuild does not pin it, so the repair cannot know a version.
  Reinstall the dependency tree on the host (never inside the sandbox): rm -rf node_modules && bash bin/lib/safeinstall.sh host ci
  then re-run ${ctx}."
  fi
  if bin="$(nd_resolved "$nm" "$plat" "$ver")"; then
    printf '%s' "$bin"
    return 0
  fi
  nd_fetch "$nm" "$plat" "$ctx" "$ver"
}

nd_require_host_platform() {
  local nm="$1" host="$2" ctx="${3:-launch}" cp bin=""
  unset ESBUILD_BINARY_PATH; [[ -d "$nm/esbuild" ]] || return 0
  if ! bin="$(nd_ensure "$nm" "$host" "$ctx")"; then
    exit 1
  fi
  export ESBUILD_BINARY_PATH="$bin"
  cp="$(nd_container_platform)" || return 0
  if [[ "$cp" == "$host" ]]; then return 0; fi
  nd_ensure "$nm" "$cp" "$ctx" >/dev/null
}
