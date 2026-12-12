deps_hint() {
  if [ -n "$DEPS_HINT" ]; then
    printf 'install %s\n' "$DEPS_HINT"
  else
    printf '%s\n' "install node (the deps step reads domains.json and runs the manifest's declared installs with it)"
  fi
}

repowise_hint() {
  local lib="$VL_DIR/../../bin/lib/repowisepin.sh"
  if [ -r "$lib" ]; then
    (source "$lib" && repowise_install_hint)
  else
    printf '%s\n' "uv tool install repowise"
  fi
}

hint_extra() {
  case "$1" in
    depgraph) printf '%s\n' "node_modules/.bin/depcruise is absent: this worktree was meant to be provisioned by bin/lib/worktreeprovision.sh, run it; install only when this ticket changes package-lock.json (the cycle gate never fetches)" ;;
    complexity) printf '%s\n' "INFRA ERROR in the echelon gate — no merge-base for VERIFY_BASE; fetch the base ref (an environment fault: it spends no iteration)" ;;
    agentsbudget) printf '%s\n' "install node (the AGENTS.md budget gate's runtime)" ;;
    docscope) printf '%s\n' "install node (the inventory gate's runtime)" ;;
    padding) printf '%s\n' "install node (the padding floor's runtime)" ;;
    prefixgroup) printf '%s\n' "install python3 (the prefix scan is python3 and its standard library only)" ;;
    *) printf '%s\n' "the step's tool is missing" ;;
  esac
}

hint_for() {
  case "$1" in
    deps) deps_hint ;;
    secrets) printf '%s\n' "install gitleaks: a checksummed release from https://github.com/gitleaks/gitleaks/releases (or brew install gitleaks)" ;;
    assertions) printf '%s\n' "install node (the assertion floor's runtime)" ;;
    health|reachability) printf '%s\n' "install repowise: $(repowise_hint) (the arm64 parser.h + CPATH recipe is in docs/architecture/gates.md)" ;;
    ccn) printf '%s\n' "install python3 (the census is python3 and its standard library only)" ;;
    filelength) printf '%s\n' "install python3 (the file census is python3 and its standard library only)" ;;
    zanity) printf '%s\n' "install zanity $(zanity_pinned): the release asset benomahony/zanity v$(zanity_pinned) (zanity-macos-aarch64 on a Mac), checksummed, onto PATH" ;;
    suite) printf '%s\n' "install node (the suite's runtime) and bash 4.2+: brew install bash (macOS ships 3.2 at /bin/bash; the tracer needs BASH_XTRACEFD); a domain's own toolchain is named on its SKIP line" ;;
    *) hint_extra "$1" ;;
  esac
}
