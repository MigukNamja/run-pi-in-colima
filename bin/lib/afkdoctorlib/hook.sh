afkdoctor_hook_paths() {
  ZSHRC="$HOME/.zshrc"
  ZSHRC_BAK="$HOME/.zshrc.afk-doctor.bak"
}

afkdoctor_hook_block() {
  printf '%s\n' \
    "# afk-doctor #355 — BEGIN (managed by bin/afk-doctor.sh wire; wire --unwire removes this block)" \
    "afk_doctor_prompt() { $AFKDOCTOR_SELF/afk-doctor.sh check }" \
    "precmd_functions+=(afk_doctor_prompt)" \
    "# afk-doctor #355 — END"
}

afkdoctor_unwire() {
  afkdoctor_hook_paths
  if [[ ! -f "$ZSHRC" ]] || ! grep -qF "# afk-doctor #355 — BEGIN" "$ZSHRC"; then
    printf '%s\n' "no afk-doctor hook block in the zshrc — nothing to remove — re-run: bin/afk-doctor.sh wire to add one."
    return 0
  fi
  cp "$ZSHRC" "$ZSHRC_BAK" || afkdoctor_die "backup failed — not touching the zshrc — check permissions, then re-run: bin/afk-doctor.sh wire --unwire."
  awk 'BEGIN { skip = 0 } /# afk-doctor #355 — BEGIN/ { skip = 1; next } /# afk-doctor #355 — END/ { skip = 0; next } skip == 0 { print }' "$ZSHRC" > "$ZSHRC.unwire.$$" && mv -f "$ZSHRC.unwire.$$" "$ZSHRC"
  printf '%s\n' "prompt hook removed — the zshrc is back to its pre-wire content (backup kept) — open a fresh terminal for it to take effect."
}

afkdoctor_runbook() {
  printf '%s\n' \
"evidence runbook — paste one comment per step on ticket #355:" \
"" \
"  bin/afk-doctor.sh check" \
"      expect: AFK QUEUE DOWN — … the line names the exact re-enable command" \
"" \
"  <the re-enable command the DOWN line named>" \
"      expect: the scheduler comes back; nothing else to verify yet" \
"" \
"  bin/afk-doctor.sh check" \
"      expect: AFK queue OK — … preflight passes … (this run writes the OK cache;" \
"      a re-run within the TTL serves the same line verbatim)" \
"" \
"  f=$HOME/.sandcastle-secrets/forwards.env && printf 'ZZPROBE_CANARY=dummy\\n' >> \$f && bin/afk-doctor.sh check && grep -v '^ZZPROBE_CANARY=' \$f > \$f.undo && chmod 600 \$f.undo && mv \$f.undo \$f && bin/afk-doctor.sh check" \
"      expect: AFK QUEUE BLOCKED — … ZZPROBE_CANARY …, then AFK queue OK again" \
"" \
"  open a fresh terminal" \
"      expect: the hook prints the line on every zsh prompt"
}

afkdoctor_wire_hook() {
  local reply
  afkdoctor_hook_paths
  if [[ -f "$ZSHRC" ]] && grep -qF "# afk-doctor #355 — BEGIN" "$ZSHRC"; then
    printf '%s\n' "prompt hook already present — leaving it as is."
    return 0
  fi
  printf '%s\n' "Add the zsh prompt hook now? [y/N]"
  read -r reply || reply=""
  case "$reply" in
    y|Y|yes|YES)
      if [[ -f "$ZSHRC" ]]; then
        cp "$ZSHRC" "$ZSHRC_BAK" || afkdoctor_die "backup failed — not touching the zshrc — check permissions, then re-run: bin/afk-doctor.sh wire."
        printf '%s\n' "backed up the zshrc (kept while wired)."
      fi
      afkdoctor_hook_block >> "$ZSHRC"
      printf '%s\n' "prompt hook added — every zsh prompt now prints the doctor line."
      ;;
    *)
      printf '%s\n' "prompt hook skipped — re-run: bin/afk-doctor.sh wire to add it later."
      ;;
  esac
}
