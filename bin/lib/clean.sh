
clean_npm_scripts() {
  local file="$1" removed=""
  [[ -f "$file" ]] || return 0
  removed="$(SA_FILE="$file" node -e '
    const fs = require("fs");
    const p = JSON.parse(fs.readFileSync(process.env.SA_FILE, "utf8"));
    const removed = [];
    if (p.scripts) {
      for (const k of ["afk", "sandcastle"]) {
        if (p.scripts[k] !== undefined) { delete p.scripts[k]; removed.push(k); }
      }
    }
    if (removed.length) fs.writeFileSync(process.env.SA_FILE, JSON.stringify(p, null, 2) + "\n");
    process.stdout.write(removed.join(" "));
  ')" || return 1
  if [[ -n "$removed" ]]; then
    printf '%s\n' "$removed"
  fi
}

clean_dockerignore_is_installer_line() {
  local line="$1"; shift
  local entry
  for entry in "$@"; do
    [[ "$line" == "$entry" ]] && return 0
  done
  return 1
}

clean_dockerignore_strip() {
  local file="$1" tmp="$2"; shift 2
  local line installer_line_found=0
  while IFS= read -r line || [[ -n "$line" ]]; do
    if clean_dockerignore_is_installer_line "$line" "$@"; then
      installer_line_found=1
    else
      printf '%s\n' "$line" >> "$tmp"
    fi
  done < "$file"
  [[ $installer_line_found -eq 1 ]]
}

clean_dockerignore() {
  local file="$1"; shift
  [[ -f "$file" ]] || { printf 'absent\n'; return 0; }
  local tmp
  tmp="$(mktemp "${TMPDIR:-/tmp}/cleandi.XXXXXX")" || return 1
  if ! clean_dockerignore_strip "$file" "$tmp" "$@"; then
    rm -f "$tmp"
    printf 'untouched\n'
    return 0
  fi
  if ! grep -q '[^[:space:]]' "$tmp"; then
    rm -f "$tmp" "$file"
    printf 'removed\n'
    return 0
  fi
  mv "$tmp" "$file" || { rm -f "$tmp"; return 1; }
  printf 'trimmed\n'
}

clean_confirm() {
  local NEEDS_CONFIRM REPLY
  NEEDS_CONFIRM=0
  [[ -d .sandcastle ]] && NEEDS_CONFIRM=1
  shipmanifest_present && NEEDS_CONFIRM=1
  grep -q '@ai-hero/sandcastle' package.json 2>/dev/null && NEEDS_CONFIRM=1
  [[ "$NEEDS_CONFIRM" -eq 1 && "$YES" -ne 1 ]] || return 0
  if [[ -t 0 ]]; then
    warn "--clean deletes .sandcastle/ (including pi-sessions/ history — NOT recoverable)"
    warn "          and removes the @ai-hero/sandcastle, tsx, zod devDependencies."
    printf 'Type "uninstall" to proceed, anything else to abort: '
    read -r REPLY
    [[ "$REPLY" == "uninstall" ]] || { info "aborted — nothing was removed"; return 1; }
  else
    die "--clean without a TTY: re-run with --yes to confirm (deletes .sandcastle/ incl. pi-sessions/)."
  fi
}

clean_remove_scaffold() {
  if [[ -d .sandcastle ]]; then
    [[ -d .sandcastle/pi-sessions ]] && warn ".sandcastle/pi-sessions/ is being deleted — sandbox session history (-c / -r) is not recoverable."
    rm -rf .sandcastle
    info "removed .sandcastle/"
  else
    info "no .sandcastle/ directory — nothing to remove there"
  fi
}

clean_devdep_present() {
  SA_DEP="$1" node -e 'const fs=require("fs");const p=JSON.parse(fs.readFileSync("package.json","utf8"));process.exit(p.devDependencies&&p.devDependencies[process.env.SA_DEP]?0:1)'
}

clean_install_devdeps() {
  local REMOVED_DEPS="" dep
  for dep in "@ai-hero/sandcastle" "tsx" "zod"; do
    if clean_devdep_present "$dep"; then
      npm pkg delete "devDependencies.$dep" >/dev/null
      REMOVED_DEPS="$REMOVED_DEPS $dep"
    fi
  done
  [[ -n "$REMOVED_DEPS" ]] || return 0
  info "removing devDependencies:$REMOVED_DEPS (npm install syncs package-lock.json and prunes node_modules)…"
  bash "$SCRIPT_DIR/lib/safeinstall.sh" host install --no-fund --no-audit || { CLEAN_FAILED=1; warn "npm install failed — run it manually to sync package-lock.json and prune node_modules."; }
}

clean_remove_devdeps() {
  [[ -f package.json ]] || return 0
  if ! have node || ! have npm; then
    warn "node/npm not available — devDependencies (@ai-hero/sandcastle, tsx, zod) were NOT removed from package.json."
    return 0
  fi
  clean_install_devdeps
}

clean_remove_scripts() {
  local REMOVED_SCRIPTS
  if [[ -f package.json ]]; then
    REMOVED_SCRIPTS="$(clean_npm_scripts "package.json")" || CLEAN_FAILED=1
    if [[ -n "$REMOVED_SCRIPTS" ]]; then
      info "removed npm scripts:$REMOVED_SCRIPTS"
    fi
  fi
}

clean_trim_dockerignore() {
  local DI_STATUS
  DI_STATUS="$(clean_dockerignore ".dockerignore" $(dockerignore_entries root))" || CLEAN_FAILED=1
  case "$DI_STATUS" in
    removed)  info "removed .dockerignore (it only held installer-added entries)" ;;
    trimmed)  info "stripped installer-added entries from .dockerignore (your own lines are kept)" ;;
  esac
}

clean_image_notice() {
  local TAG
  for TAG in "$IMAGE" "$IMAGE_AFK"; do
    if have docker && docker image inspect "$TAG" >/dev/null 2>&1; then
      info "sandbox image left in place (outside this repo) — remove with: docker rmi $TAG"
    fi
  done
}

phase_clean() {
  local CLEAN_FAILED
  cd "$REPO" || die "cannot enter $REPO — check that it exists and is readable, then re-run bin/init-repo.sh --clean."
  clean_confirm || return 0
  info "Uninstalling the sandcastle scaffold from ${REPO}…"
  CLEAN_FAILED=0
  clean_remove_scaffold
  shipmanifest_remove
  clean_remove_devdeps
  clean_remove_scripts
  clean_trim_dockerignore
  clean_image_notice
  info "host-side files (~/.pi, ~/.agents) are never touched."
  if [[ "$CLEAN_FAILED" -eq 1 ]]; then
    warn "uninstall finished WITH WARNINGS — see above (scaffold is gone; fix the remaining issue manually)"
  else
    info "uninstall complete"
  fi
  return 0
}
