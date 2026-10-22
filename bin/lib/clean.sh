# clean.sh — the `--clean` uninstall (issue #41, M5; the whole leg since
# #152 phase C2), extracted so tests can exercise it offline:
# test/clean.test.mjs. Uninstall removes everything bin/init-repo.sh put into
# the repo WITHOUT touching user-authored content:
#   - npm scripts: only the installer-added `afk` and `sandcastle` keys are
#     deleted; every other script (and the rest of the file) survives;
#   - root .dockerignore: the installer MERGED required entries into any
#     existing file (#35, append-only), so --clean strips exactly those lines;
#     the file is removed only when nothing else remains — user lines are kept.
#
# phase_clean — the uninstall CONTRACT in one entry function (the former
# inline leg of bin/init-repo.sh, relocated verbatim): non-TTY confirm →
# abort; --yes → .sandcastle/ → shipped files (shipmanifest_remove) →
# devDependencies → installer-added npm scripts → root .dockerignore → image
# rmi hints → done. The order is pinned by the characterization lock in
# test/clean.test.mjs — reorder it there first, never here alone.
#   Globals IN (read): REPO, YES, IMAGE, IMAGE_AFK.
#   Host helpers expected (the caller provides them, as everywhere in
#   bin/lib): die, info, warn, have; sibling modules expected sourced by the
#   caller before dispatch: shipmanifest.sh, dockerignore.sh.
#   RETURNS, never exits (#174 seam consistency — every bin/lib module
#   returns to its caller): 0 on completion and on TTY user-abort, `die` on
#   refusal (non-TTY without --yes) or any failed step. The installer's
#   branch under `if [[ "$CLEAN" -eq 1 ]]` owns the `exit 0` after the
#   dispatch — the no-fall-through guarantee that keeps provisioning
#   unreachable under --clean.

# clean_npm_scripts FILE
#   Deletes the scripts.afk and scripts.sandcastle keys from the package.json
#   at FILE (if present). Prints the removed names, space-separated (empty
#   output when nothing matched). Node-based (no npm run needed) and offline.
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
  # #151: print only on a match — empty output otherwise, and both paths stay exit 0.
  if [[ -n "$removed" ]]; then
    printf '%s\n' "$removed"
  fi
}

# clean_dockerignore FILE ENTRY...
#   Strips exactly the given lines from FILE (whole-line match — mirrors the
#   append-only, exact-line semantics of ensure_dockerignore in
#   bin/lib/dockerignore.sh, so only installer-added lines are removed).
#   Prints one status token: "absent" (no file), "untouched" (no entry
#   matched — pure user file), "removed" (file stripped empty → deleted), or
#   "trimmed" (user lines kept, installer lines stripped).
clean_dockerignore() {
  local file="$1"; shift
  [[ -f "$file" ]] || { printf 'absent\n'; return 0; }
  local tmp line entry keep changed=0
  tmp="$(mktemp "${TMPDIR:-/tmp}/cleandi.XXXXXX")" || return 1
  while IFS= read -r line || [[ -n "$line" ]]; do
    keep=1
    for entry in "$@"; do
      if [[ "$line" == "$entry" ]]; then keep=0; changed=1; break; fi
    done
    [[ $keep -eq 1 ]] && printf '%s\n' "$line" >> "$tmp"
  done < "$file"
  if [[ $changed -eq 0 ]]; then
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

# phase_clean — the --clean uninstall leg, verbatim from bin/init-repo.sh
# (#152 phase C2). See the module header for the contract, globals and
# dependencies; the order is lock-pinned (test/clean.test.mjs).
phase_clean() {
  local NEEDS_CONFIRM REPLY CLEAN_FAILED REMOVED_DEPS dep REMOVED_SCRIPTS DI_STATUS TAG
  cd "$REPO" || die "cannot enter $REPO — check that it exists and is readable, then re-run bin/init-repo.sh --clean."
  # Destructive: gate behind an explicit confirmation (skippable with --yes;
  # non-interactive callers must pass --yes so a scripted typo can't wipe
  # .env secrets / session history silently).
  NEEDS_CONFIRM=0
  [[ -d .sandcastle ]] && NEEDS_CONFIRM=1
  shipmanifest_present && NEEDS_CONFIRM=1
  grep -q '@ai-hero/sandcastle' package.json 2>/dev/null && NEEDS_CONFIRM=1
  if [[ "$NEEDS_CONFIRM" -eq 1 && "$YES" -ne 1 ]]; then
    if [[ -t 0 ]]; then
      warn "--clean deletes .sandcastle/ (including .env keys and pi-sessions/ history — NOT recoverable)"
      warn "          and removes the @ai-hero/sandcastle, tsx, zod devDependencies."
      printf 'Type "uninstall" to proceed, anything else to abort: '
      read -r REPLY
      [[ "$REPLY" == "uninstall" ]] || { info "aborted — nothing was removed"; return 0; }
    else
      die "--clean without a TTY: re-run with --yes to confirm (deletes .sandcastle/ incl. .env + pi-sessions/)."
    fi
  fi
  info "Uninstalling the sandcastle scaffold from ${REPO}…"
  CLEAN_FAILED=0
  if [[ -d .sandcastle ]]; then
    [[ -s .sandcastle/.env ]] && warn ".sandcastle/.env is being deleted — if you pasted a dedicated GreenPT key into it, it is gone (retrieve it from your records)."
    [[ -d .sandcastle/pi-sessions ]] && warn ".sandcastle/pi-sessions/ is being deleted — sandbox session history (-c / -r) is not recoverable."
    rm -rf .sandcastle
    info "removed .sandcastle/"
  else
    info "no .sandcastle/ directory — nothing to remove there"
  fi
  # Shipped-files manifest, consumer 2 of 3 (#59): the removal list is the
  # module's — every file the installer installs outside .sandcastle/ goes
  # (bin/lib/herdrrelease.sh used to survive this leg's hand-copied
  # predecessor); an emptied bin/lib does not linger. The module owns the
  # iteration and its reporting (#152 phase C1).
  shipmanifest_remove
  if [[ -f package.json ]] && have node && have npm; then
    REMOVED_DEPS=""
    for dep in "@ai-hero/sandcastle" "tsx" "zod"; do
      # bash 3.2-safe dep check via env var (the dep name contains a slash)
      if SA_DEP="$dep" node -e 'const fs=require("fs");const p=JSON.parse(fs.readFileSync("package.json","utf8"));process.exit(p.devDependencies&&p.devDependencies[process.env.SA_DEP]?0:1)'; then
        npm pkg delete "devDependencies.$dep" >/dev/null
        REMOVED_DEPS="$REMOVED_DEPS $dep"
      fi
    done
    if [[ -n "$REMOVED_DEPS" ]]; then
      info "removing devDependencies:$REMOVED_DEPS (npm install syncs package-lock.json and prunes node_modules)…"
      npm install --no-fund --no-audit || { CLEAN_FAILED=1; warn "npm install failed — run it manually to sync package-lock.json and prune node_modules."; }
    fi
  elif [[ -f package.json ]]; then
    warn "node/npm not available — devDependencies (@ai-hero/sandcastle, tsx, zod) were NOT removed from package.json."
  fi
  # Installer-added npm scripts (spec §4 invocation, #41): remove only the
  # two keys the installer added — user-authored scripts survive.
  if [[ -f package.json ]]; then
    REMOVED_SCRIPTS="$(clean_npm_scripts "package.json")" || CLEAN_FAILED=1
    if [[ -n "$REMOVED_SCRIPTS" ]]; then
      info "removed npm scripts:$REMOVED_SCRIPTS"
    fi
  fi
  # Root .dockerignore (#41): the installer MERGED required entries into it
  # (#35), so strip exactly those lines; the file goes away only when
  # nothing user-authored remains.
  DI_STATUS="$(clean_dockerignore ".dockerignore" $(dockerignore_entries root))" || CLEAN_FAILED=1
  case "$DI_STATUS" in
    removed)  info "removed .dockerignore (it only held installer-added entries)" ;;
    trimmed)  info "stripped installer-added entries from .dockerignore (your own lines are kept)" ;;
  esac
  for TAG in "$IMAGE" "$IMAGE_AFK"; do
    if have docker && docker image inspect "$TAG" >/dev/null 2>&1; then
      info "sandbox image left in place (outside this repo) — remove with: docker rmi $TAG"
    fi
  done
  info "host-side files (~/.pi, ~/.agents) are never touched."
  if [[ "$CLEAN_FAILED" -eq 1 ]]; then
    warn "uninstall finished WITH WARNINGS — see above (scaffold is gone; fix the remaining issue manually)"
  else
    info "uninstall complete"
  fi
  return 0
}
