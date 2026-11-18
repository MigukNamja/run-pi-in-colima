print_done_banner() {
  printf '\nSandbox ready — ONE provisioning, TWO launchers (the mode choice is run-time only).\n\n'
  printf '  cd %s\n' "$REPO"
  printf '%s\n' \
    '  bin/tui.sh                  # interactive: pi TUI bound to your working tree' \
    '  bin/tui.sh "fix the lint errors"   # with an initial prompt; -c resumes' \
    '  bin/afk.sh                  # AFK: build-if-needed + headless ticket-queue run' \
    '  npm run afk                 # alias for bin/afk.sh'
}
