afkslice_ship_modules() {
  local mod src shared
  for mod in ${AFK_MODULES_SHIPPED[@]+"${AFK_MODULES_SHIPPED[@]}"}; do
    shared="$(shipmanifest_shared_source "$mod")"
    if [[ -n "$shared" ]]; then src="$SCRIPT_DIR/../$shared"; else src="$SCRIPT_DIR/../$(shipmanifest_afk_source "$mod")/src/$mod"; fi
    if [[ ! -f "$src" ]]; then
      die "the installer checkout has no AFK runtime module to provision: $src is missing.
    .sandcastle/$mod is imported by the generated main.mts (#218) — without it
    the first AFK run dies ERR_MODULE_NOT_FOUND before pi even starts. Restore
    the tracked file in the installer checkout, then re-run bin/init-repo.sh."
    fi
    mkdir -p ".sandcastle/$(dirname "$mod")"
    if ! shipmanifest_write_shared_reexport ".sandcastle/$mod" "$mod"; then
      [[ "$src" -ef ".sandcastle/$mod" ]] || cp "$src" ".sandcastle/$mod"
    fi
  done
}

afkslice_verify_main_imports() {
  local main="${1:-${AFK_MAIN:-.sandcastle/main.mts}}" spec rel
  [[ -f "$main" ]] || die "provisioning incomplete: $main missing after the run (bug in bin/init-repo.sh — please report) — re-run bin/init-repo.sh."
  while IFS= read -r spec; do
    [[ -n "$spec" ]] || continue
    rel="${spec#./}"
    if [[ ! -f ".sandcastle/$rel" ]]; then
      die "provisioning incomplete: $main imports \"$spec\" but .sandcastle/$rel is missing after the run — re-run bin/init-repo.sh to provision."
    fi
  done < <(grep -E "^[[:space:]]*(import|export)[[:space:]]|from[[:space:]]+[\"']" "$main" \
           | grep -oE "['\"]\.\.?/[^'\"]*['\"]" | tr -d "\"'" | sort -u)
}

afkslice_strip_comments() {
  local main="$1"
  node "$SCRIPT_DIR/../comment-gate/src/nocomments.mjs" fix "$main" \
    || { rm -rf "$AFK_TMP"; die "comment-strip post-pass (#279) refused $main — the generated artifact must be comment-free (rationale lives in afkslice.sh, not in the emission); resolve the refusal above, then re-run bin/init-repo.sh."; }
}

afkslice_verify_main_pins() {
  local main="$1"
  AFK_GUARD_PATS=()
  AFK_MAIN_PINS=()
  for GK in $PK_REQUIRED_LIST GH_TOKEN $AFK_EXCL_FWD; do AFK_GUARD_PATS+=("delete process.env.$GK"); done
  while IFS=$'\t' read -r _ PAT; do
    PAT="${PAT#"${PAT%%[![:space:]]*}"}"
    AFK_MAIN_PINS+=("$PAT")
  done < "$AFK_TMP/mainlits.tsv"
  for PAT in "const AFK_AGENT = pi(" "} finally {" \
             "imageName: \"$IMAGE_AFK\", mounts: [...configMounts" \
             "pi(process.env.AFK_MODEL || \"$MODEL_REF:$THINKING\")" \
             'if (!existsSync("'"$(seam_models_host_rel)"'"))' \
             ${AFK_MAIN_PINS[@]+"${AFK_MAIN_PINS[@]}"} ${AFK_GUARD_PATS[@]+"${AFK_GUARD_PATS[@]}"}; do
    grep -qF "$PAT" "$main" || { rm -rf "$AFK_TMP"; die "pass verification failed: missing '$PAT' in main.mts"; }
  done
}

afkslice_gate_paths() {
  local entries name
  entries="$(shipmanifest_afk_entries)" || die "secret-literal gate: shipmanifest_afk_entries failed, so no shipped module list to scan — refusing the build."
  [[ -n "$entries" ]] || die "secret-literal gate: shipmanifest_afk_entries answered empty, so the gate would scan no shipped module — refusing the build."
  while IFS= read -r name; do
    printf '.sandcastle/%s\n' "$name"
  done <<< "$entries"
  printf '.sandcastle/prompt.md\n'
}

afkslice_ship_and_gate() {
  local gate_out gate_path
  local -a gate_paths=()
  afkslice_verify_main_pins "$AFK_MAIN"
  mkdir -p bin
  shipmanifest_ship "$SCRIPT_DIR"
  afkslice_ship_modules
  afkslice_verify_main_imports
  gate_out="$(afkslice_gate_paths)" || die "secret-literal gate: could not derive the scanned file list — refusing the build."
  while IFS= read -r gate_path; do gate_paths+=("$gate_path"); done <<< "$gate_out"
  secret_literal_gate "$AFK_DF" "$AFK_MAIN" "${gate_paths[@]}"
}
