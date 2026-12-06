afkslice_ensure_sandcastle_label() {
  local tracker="${1:-}" lbl_err
  [[ "$tracker" == "github-issues" ]] || return 0
  if gh api "repos/{owner}/{repo}/labels/Sandcastle" >/dev/null 2>&1; then
    info "GitHub label 'Sandcastle' already exists"
  elif lbl_err="$(gh label create "Sandcastle" --description "Issues for Sandcastle to work on" --color "F9A825" 2>&1)"; then
    info "created GitHub label 'Sandcastle' (the AFK issue commands filter on it)"
  else
    warn "could not create GitHub label 'Sandcastle': $lbl_err"
    warn "create it manually (Issues → Labels, name 'Sandcastle', color F9A825) or the AFK loop finds no issues; if GH_TOKEN is exported in this shell it overrides keyring auth — check with: env -u GH_TOKEN gh label list"
  fi
}

afkslice_stage_extras() {
  local STOCK_SC="$1" gl
  [[ -f .sandcastle/prompt.md ]] || cp "$STOCK_SC/prompt.md" .sandcastle/prompt.md
  if [[ -f "$STOCK_SC/SETUP_ISSUE_TRACKER.md" && ! -f .sandcastle/SETUP_ISSUE_TRACKER.md ]]; then
    cp "$STOCK_SC/SETUP_ISSUE_TRACKER.md" .sandcastle/SETUP_ISSUE_TRACKER.md
  fi
  for gl in 'logs' 'worktrees' 'outbox' '.gitleaks-release-check' '.gitleaks-release-check.lock' '.gitleaks-release-check.tmp.*' '.zanity-release-check' '.zanity-release-check.tmp.*'; do
    grep -qxF "$gl" .sandcastle/.gitignore 2>/dev/null || printf '%s\n' "$gl" >> .sandcastle/.gitignore
  done
  rm -rf "$2"

  afkslice_ensure_sandcastle_label "$TRACKER"
}

afkslice_add_npm_scripts() {
  node -e '
    const fs = require("fs");
    const p = JSON.parse(fs.readFileSync("package.json", "utf8"));
    p.scripts = p.scripts || {};
    let changed = false;
    if (!p.scripts.sandcastle) {
      p.scripts.sandcastle = "npx tsx .sandcastle/main.mts";
      changed = true;
      console.log("added npm script: sandcastle");
    }
    if (!p.scripts.afk) {
      p.scripts.afk = "bin/afk.sh";
      changed = true;
      console.log("added npm script: afk");
    }
    if (changed) fs.writeFileSync("package.json", JSON.stringify(p, null, 2) + "\n");
  '
}

afkslice_ensure_root_dockerignore() {
  ROOT_DI_NEW=0
  [[ -f .dockerignore ]] || ROOT_DI_NEW=1
  ensure_dockerignore .dockerignore $(dockerignore_entries root)
  if [[ "$ROOT_DI_NEW" -eq 1 ]]; then
    info "created .dockerignore (repo-root build context for Dockerfile.afk) — commit it"
  fi
}
