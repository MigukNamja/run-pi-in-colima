GATECOPY_STEPS="health reachability complexity"
GATECOPY_MIN_KB=524288
GATECOPY_MOUNTS="${VERIFY_GATE_COPY_MOUNTS:-/proc/mounts}"
GATECOPY_DIR=""

gatecopy_mount_match() {
  local fs="$1" p="$2" mp best=""
  [ -r "$GATECOPY_MOUNTS" ] || return 0
  while read -r _ mp type _rest; do
    [ "$type" = "$fs" ] || continue
    case "$p" in
      "$mp"|"$mp"/*) [ "${#mp}" -ge "${#best}" ] && best="$mp" ;;
    esac
  done < "$GATECOPY_MOUNTS"
  printf '%s\n' "$best"
}

gatecopy_free_kb() {
  df -Pk "$1" 2>/dev/null | awk 'NR==2 {print $4}'
}

gatecopy_wanted() {
  local s
  for s in $GATECOPY_STEPS; do want "$s" && return 0; done
  return 1
}

gatecopy_judges() {
  local s
  for s in $GATECOPY_STEPS; do [ "$s" = "$1" ] && return 0; done
  return 1
}

gatecopy_mode_ok() {
  case "${VERIFY_GATE_COPY:-auto}" in
    auto|on|off) return 0 ;;
  esac
  printf 'verify-local: VERIFY_GATE_COPY=%s is not auto, on or off\n' "${VERIFY_GATE_COPY:-auto}" >&2
  return 1
}

gatecopy_sandbox_ok() {
  if [ -z "$(gatecopy_mount_match virtiofs "$ROOT")" ]; then
    [ "${VERIFY_GATE_COPY:-auto}" = on ] && printf 'verify-local: VERIFY_GATE_COPY=on but the worktree does not ride virtiofs; the gate steps judge the worktree\n' >&2
    return 1
  fi
  if [ -z "$(gatecopy_mount_match tmpfs /tmp)" ]; then
    printf 'verify-local: /tmp is not tmpfs here; the gate steps judge the worktree\n' >&2
    return 1
  fi
  return 0
}

gatecopy_free_ok() {
  local kb="${VERIFY_GATE_COPY_MIN_KB:-$GATECOPY_MIN_KB}" free
  case "$kb" in
    ''|*[!0-9]*) printf 'verify-local: VERIFY_GATE_COPY_MIN_KB=%s is not a number of kilobytes; the gate steps judge the worktree\n' "$kb" >&2; return 1 ;;
  esac
  free="$(gatecopy_free_kb /tmp)"
  case "$free" in
    ''|*[!0-9]*) printf 'verify-local: free space under /tmp cannot be measured; the gate steps judge the worktree\n' >&2; return 1 ;;
  esac
  if [ "$free" -lt "$kb" ]; then
    printf 'verify-local: /tmp has %sKB free, under the %sKB floor; the gate steps judge the worktree\n' "$free" "$kb" >&2
    return 1
  fi
  return 0
}

gatecopy_overlay() {
  local src="$1" dst="$2" p d
  while IFS= read -r -d '' p; do
    rm -rf -- "$dst/$p" || return 1
  done < <(git -C "$src" diff --name-only -z --no-renames --diff-filter=D HEAD)
  while IFS= read -r -d '' p; do
    [ -e "$src/$p" ] || continue
    if [ "$p" = "${p#*/}" ]; then d="$dst"; else d="$dst/${p%/*}"; fi
    mkdir -p -- "$d" || return 1
    cp -a -- "$src/$p" "$d/" || return 1
  done < <(git -C "$src" diff --name-only -z --no-renames --diff-filter=ACMRTU HEAD
           git -C "$src" ls-files --others --exclude-standard -z)
  return 0
}

gatecopy_clone() {
  local common="$1" head="$2" dst
  dst="$(mktemp -d /tmp/verify-local-gatecopy-XXXXXX)" || return 1
  if ! git clone --quiet --no-hardlinks "$common" "$dst" >/dev/null 2>&1 \
    || ! git -C "$dst" checkout --quiet --detach "$head" >/dev/null 2>&1 \
    || ! git -C "$dst" fetch --quiet "$common" '+refs/heads/*:refs/heads/*' '+refs/tags/*:refs/tags/*' '+refs/remotes/*:refs/remotes/*' >/dev/null 2>&1; then
    rm -rf -- "$dst"
    return 1
  fi
  printf '%s\n' "$dst"
}

gatecopy_build() {
  local src="$1" common head dst
  common="$(git -C "$src" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" || return 1
  [ -d "$common" ] || return 1
  head="$(git -C "$src" rev-parse --verify --quiet HEAD 2>/dev/null)" || return 1
  dst="$(gatecopy_clone "$common" "$head")" || return 1
  if [ -f "$common/info/exclude" ]; then
    cp "$common/info/exclude" "$dst/.git/info/exclude" || { rm -rf -- "$dst"; return 1; }
  fi
  gatecopy_overlay "$src" "$dst" || { rm -rf -- "$dst"; return 1; }
  printf '%s\n' "$dst"
}

gatecopy_setup() {
  gatecopy_mode_ok || exit 2
  [ "${VERIFY_GATE_COPY:-auto}" = off ] && return 0
  gatecopy_wanted || return 0
  gatecopy_sandbox_ok || return 0
  gatecopy_free_ok || return 0
  GATECOPY_DIR="$(gatecopy_build "$ROOT")" || GATECOPY_DIR=""
  if [ -z "$GATECOPY_DIR" ]; then
    printf 'verify-local: the gate copy failed to build; the gate steps judge the worktree\n' >&2
  else
    printf '   gate copy: %s — %s judge it, off the shared tree\n' "$GATECOPY_DIR" "$GATECOPY_STEPS"
  fi
}

gatecopy_teardown() {
  if [ -n "${GATECOPY_DIR:-}" ]; then
    rm -rf -- "$GATECOPY_DIR"
  fi
}