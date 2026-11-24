shipmanifest_physical_root() {
  (cd -P "$1" 2>/dev/null && pwd -P)
}

shipmanifest_same_tree() {
  local src_bin="${1:-}" target_root="${2:-}" s t
  [[ -n "$src_bin" ]] || { printf 'ERROR: shipmanifest topology undecidable: no source directory (SCRIPT_DIR unset) — re-run bin/init-repo.sh.\n' >&2; return 2; }
  s="$(shipmanifest_physical_root "$src_bin/..")" \
    || { printf 'ERROR: shipmanifest topology undecidable: source root %s/.. does not resolve — re-pull (git pull) or re-clone, then re-run bin/init-repo.sh.\n' "$src_bin" >&2; return 2; }
  t="$(shipmanifest_physical_root "$target_root")" \
    || { printf 'ERROR: shipmanifest topology undecidable: target root %s does not resolve — check that it exists, then re-run bin/init-repo.sh.\n' "$target_root" >&2; return 2; }
  [[ "$s" == "$t" ]]
}

shipmanifest_topology() {
  local rc=0
  shipmanifest_same_tree "${2:-${SCRIPT_DIR:-}}" "$1" 2>/dev/null || rc=$?
  case "$rc" in 0) printf 'source tree' ;; 1) printf 'consumer' ;; *) printf 'unresolved' ;; esac
}

shipmanifest_required() {
  local target_root="$1" mode="${2:-required}" src_bin="${3:-${SCRIPT_DIR:-}}" rc=0
  shipmanifest_same_tree "$src_bin" "$target_root" || rc=$?
  case "$rc:$mode" in
    0:forbidden|1:required) printf '%s\n' ${SHIPMANIFEST_GENERATED[@]+"${SHIPMANIFEST_GENERATED[@]}"} ;;
    0:required|1:forbidden) : ;;
    *) return 1 ;;
  esac
}

shipmanifest_drop_forbidden() {
  local f
  for f in $1; do
    [[ -e "$f" ]] || continue
    if git ls-files --error-unmatch -- "$f" >/dev/null 2>&1; then
      printf 'ERROR: %s is tracked in the source tree — it is generated for consumers only (#691); run git rm --cached %s, then re-run bin/init-repo.sh.\n' "$f" "$f" >&2
      return 1
    fi
    rm -f "$f"
    info "removed stale $f (generated for consumers only; the source tree derives the stamps live)"
  done
}

shipmanifest_write_stamp() {
  local src_dir="$1" dest="$2" values
  mkdir -p "${dest%/*}"
  values="$(bash -c 'source "$1/lib/image/pimirror.sh" && pimirror_stamp_values_print' _ "$src_dir")" \
    || { printf 'ERROR: could not derive the render stamps from %s/lib/slice/tpl — re-pull (git pull) or re-clone, then re-run bin/init-repo.sh.\n' "$src_dir" >&2; return 1; }
  printf '%s\n' "$values" > "$dest.tmp" && mv -f "$dest.tmp" "$dest" || { rm -f "$dest.tmp"; return 1; }
}

shipmanifest_ship_generated() {
  local SRC_DIR="$1" dest forbidden required
  forbidden="$(shipmanifest_required "$PWD" forbidden "$SRC_DIR")" || return 1
  required="$(shipmanifest_required "$PWD" required "$SRC_DIR")" || return 1
  shipmanifest_drop_forbidden "$forbidden" || return 1
  for dest in $required; do
    shipmanifest_write_stamp "$SRC_DIR" "$dest" || return 1
  done
}

shipmanifest_verify_generated() {
  local f="$1" topo="$2" live have
  [[ -f $f ]] || die "provisioning incomplete: $f missing after the run (predicate: generated stamp file exists; topology: $topo) — re-run bin/init-repo.sh."
  have="$(cat "$f")"
  [[ "$have" =~ ^PIMIRROR_TPL_SHA_DOCKERFILE=\"[0-9a-f]{64}\"$'\n'PIMIRROR_TPL_SHA_DOCKERFILE_AFK=\"[0-9a-f]{64}\"$ ]] \
    || die "provisioning incomplete: $f is not two valid 64-hex stamp values (predicate: stamp values valid; topology: $topo) — re-run bin/init-repo.sh."
  live="$(bash -c 'source "$1/lib/image/pimirror.sh" && pimirror_stamp_values_print' _ "${SCRIPT_DIR:-}")" \
    || die "provisioning incomplete: the live stamps could not be derived from the installer checkout (predicate: stamp values derivable; topology: $topo) — re-pull (git pull), then re-run bin/init-repo.sh."
  [[ "$have" == "$live" ]] \
    || die "provisioning incomplete: $f is stale against the installer's templates (predicate: stamp values equal the live derivation; topology: $topo) — re-run bin/init-repo.sh."
}

shipmanifest_verify_all() {
  local f topo required forbidden
  topo="$(shipmanifest_topology "$PWD")"
  required="$(shipmanifest_required "$PWD" required)" || die "provisioning incomplete: cannot decide whether this is the source tree or a consumer (topology: $topo) — re-run bin/init-repo.sh."
  forbidden="$(shipmanifest_required "$PWD" forbidden)" || die "provisioning incomplete: cannot decide whether this is the source tree or a consumer (topology: $topo) — re-run bin/init-repo.sh."
  for f in ${SHIPMANIFEST_ENTRIES[@]+"${SHIPMANIFEST_ENTRIES[@]}"}; do
    [[ -f $f ]] || die "provisioning incomplete: $f missing after the run (bug in bin/init-repo.sh — please report)."
  done
  for f in $forbidden; do
    [[ ! -e $f ]] || die "provisioning incomplete: $f exists in the source tree (predicate: generated stamp file absent; topology: $topo) — delete it (rm $f) and re-run bin/init-repo.sh."
  done
  for f in $required; do
    shipmanifest_verify_generated "$f" "$topo"
  done
}
