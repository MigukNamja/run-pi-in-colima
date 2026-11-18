
IBUILD_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$IBUILD_DIR/statsize.sh" || return 1
source "$IBUILD_DIR/imagebuild.sh" || return 1
source "$IBUILD_DIR/secretgate.sh" || return 1

smoke_stop_path() {
  HOLD_PROBE_CT="sandcastle-hold-probe-$$"
  HOLD_PROBE_T0=$(date +%s)
  if docker run -d --name "$HOLD_PROBE_CT" "$IMAGE" >/dev/null 2>&1 \
      && sleep 1 \
      && docker stop "$HOLD_PROBE_CT" >/dev/null 2>&1 \
      && [ "$(docker inspect --format='{{.State.ExitCode}}' "$HOLD_PROBE_CT" 2>/dev/null)" = "0" ] \
      && [ $(( $(date +%s) - HOLD_PROBE_T0 )) -lt 8 ]; then
    info "stop-path teardown verified in image (CMD holder traps SIGTERM, exits clean)."
  else
    docker rm -f "$HOLD_PROBE_CT" >/dev/null 2>&1 || true
    die "Stop-path smoke test failed — inspect with: cid=\$(docker run -d $IMAGE); sleep 1; time docker stop \$cid; docker inspect \$cid
  Steps: 1) read the probe's exit code (grep -A3 State) and elapsed time (0 + fast = the trap works; 137 or ~10s = the sandcastle-hold.sh TERM trap is broken); 2) fix the sandcastle-hold.sh block in the Dockerfile; 3) re-run bin/init-repo.sh.
  Evidence: the failing probe's output is printed above."
  fi
  docker rm "$HOLD_PROBE_CT" >/dev/null 2>&1 || true
}

loose_packaged_scan() {
  LOOSE_PACKAGED=()
  local ext_dir="${EXT_DIR:-.sandcastle/.pi/extensions}" item missing=""
  for item in ${LOOSE_EXTENSIONS[@]+"${LOOSE_EXTENSIONS[@]}"}; do
    if [[ -e "$ext_dir/$item" ]]; then
      LOOSE_PACKAGED+=("$item")
    else
      missing+="$item "
    fi
  done
  [[ -z "$missing" ]] || warn "loose extensions not packaged (absent from $ext_dir): $missing — the image will run pi without them"
}

REPO_EXTENSIONS=(prompt-history.ts subagent skill-tool.ts herdr-agent-state.ts)

repo_owned_scan() {
  REPO_PACKAGED=()
  local ext_dir="${EXT_DIR:-.sandcastle/.pi/extensions}" item missing=""
  for item in ${REPO_EXTENSIONS[@]+"${REPO_EXTENSIONS[@]}"}; do
    if [[ -e "$ext_dir/$item" ]]; then
      REPO_PACKAGED+=("$item")
    else
      missing+="$item "
    fi
  done
  [[ -z "$missing" ]] || warn "repo-owned extensions not packaged (absent from $ext_dir): $missing — provisioning sources them from the installer checkout (#374/#184/#185); the image will run pi without them"
}

smoke_interactive_entrypoint() {
  if docker run --rm --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE" \
      -c 'test -x /usr/local/bin/sandcastle-entrypoint.sh && test -w /home/agent/.pi/agent && test ! -e /home/agent/.pi/agent/models.json'; then
    info "entrypoint wrapper present, pi config dir writable, config not baked."
  else
    die "Entrypoint/permission check failed — inspect the image manually, e.g.:
  docker run --rm --entrypoint sh $IMAGE -c 'ls -la /usr/local/bin/sandcastle-entrypoint.sh /home/agent/.pi/agent'
  Steps: 1) read the probe output above; 2) fix the cause it names in the Dockerfile; 3) re-run bin/init-repo.sh.
  Evidence: the failing probe's full output is printed above."
  fi
}

smoke_interactive_pi_runs() {
  if docker run --rm --entrypoint pi --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE" --version; then
    info "pi runs inside the image as your UID."
  else
    warn "pi --version failed inside the image — inspect manually before the first TUI run."
  fi
}

smoke_interactive_config_writable() {
  if docker run --rm --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE" \
      -c 'test -w /home/agent/.pi/agent && test -w /home/agent/.sandcastle-config'; then
    info "pi config dir is writable by the runtime user."
  else
    die "pi config dir NOT writable in the image (ownership bug) — rebuild with the fixed Dockerfile.
  Steps: 1) check the Dockerfile's chown lines for /home/agent/.pi; 2) fix them; 3) re-run bin/init-repo.sh to rebuild.
  Evidence: the write probe's output is printed above."
  fi
}

smoke_interactive_gitleaks() {
  if docker run --rm --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent -e GITLEAKS_EXPECT="$GITLEAKS_VERSION" "$IMAGE" \
      -c 'case "$(gitleaks version 2>&1)" in "v$GITLEAKS_EXPECT"|"$GITLEAKS_EXPECT") ;; *) exit 1 ;; esac'; then
    info "gitleaks $GITLEAKS_VERSION verified in image (agent commits need no install)."
  else
    die "gitleaks smoke test failed — the image must carry the pinned gitleaks binary.
  Steps: 1) check the gitleaks block in the Dockerfile; 2) re-run bin/init-repo.sh to rebuild.
  Evidence: the probe's exit status is printed above."
  fi
}

smoke_interactive_repowise() {
  local rw_pin
  rw_pin="$(repowise_pin)"
  if docker run --rm --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent -e RW_EXPECT="$rw_pin" "$IMAGE" \
      -c 'command -v repowise >/dev/null && case "$(repowise --version 2>&1)" in *"version $RW_EXPECT"*) ;; *) exit 1 ;; esac'; then
    info "repowise $rw_pin verified in image (the health step runs in the TUI session)."
  else
    die "repowise smoke test failed — the image must carry the pinned repowise on PATH.
  Steps: 1) check the repowise block in the Dockerfile; 2) re-run bin/init-repo.sh to rebuild.
  Evidence: the probe's exit status is printed above."
  fi
}

smoke_interactive_lists() {
  NPM_IMG_LIST=$(printf '%s ' ${NPM_EXTENSIONS[@]+"${NPM_EXTENSIONS[@]}"})
  loose_packaged_scan
  LOOSE_IMG_LIST=$(printf '%s ' ${LOOSE_PACKAGED[@]+"${LOOSE_PACKAGED[@]}"})
  repo_owned_scan
  REPO_IMG_LIST=$(printf '%s ' ${REPO_PACKAGED[@]+"${REPO_PACKAGED[@]}"})
  PI_MD_IMG_LIST=""
  PI_MD_SIZES=""
  local item
  for item in ${PI_CONFIG_FILES[@]+"${PI_CONFIG_FILES[@]}"}; do
    if [[ -f "$HOME/.pi/agent/$item" ]]; then
      PI_MD_IMG_LIST+="$item "
      PI_MD_SIZES+="$item=$(stat_size "$HOME/.pi/agent/$item") "
    fi
  done
}

smoke_interactive_extensions() {
  if docker run --rm --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent \
      -e NPM_IMG_LIST="$NPM_IMG_LIST" -e LOOSE_IMG_LIST="$LOOSE_IMG_LIST" \
      -e REPO_IMG_LIST="$REPO_IMG_LIST" \
      -e PI_MD_IMG_LIST="$PI_MD_IMG_LIST" -e PI_MD_SIZES="$PI_MD_SIZES" "$IMAGE" \
      -c '
        set -e
        for p in $NPM_IMG_LIST; do
          test -d "/home/agent/.pi/agent/npm/node_modules/$p" || { echo "MISSING npm package: $p" >&2; exit 1; }
        done
        for f in $REPO_IMG_LIST; do
          test -e "/home/agent/.pi/agent/extensions/$f" || { echo "MISSING repo-owned extension: $f" >&2; exit 1; }
        done
        for f in $LOOSE_IMG_LIST; do
          test -e "/home/agent/.pi/agent/extensions/$f" || { echo "MISSING extension file: $f" >&2; exit 1; }
        done
        for f in $PI_MD_IMG_LIST; do
          test -f "/home/agent/.pi/agent/$f" || { echo "MISSING pi context file: $f" >&2; exit 1; }
        done
        for kv in $PI_MD_SIZES; do
          f=${kv%%=*}; want=${kv##*=}
          got=$(wc -c < "/home/agent/.pi/agent/$f" | tr -d " ")
          [ "$got" = "$want" ] || { echo "pi context file $f size mismatch: image=$got host=$want" >&2; exit 1; }
        done
        # Tools baked for pi (fd/rg short-circuit its runtime downloader; uv stays
        # for ad-hoc Python tooling). Must exist, be executable, and RUN.
        for t in fd rg uv uvx; do
          test -x "/home/agent/.pi/agent/bin/$t" || { echo "MISSING tool: $t" >&2; exit 1; }
          "/home/agent/.pi/agent/bin/$t" --version >/dev/null 2>&1 || { echo "tool $t does not run" >&2; exit 1; }
          test -x "/usr/local/bin/$t" || { echo "MISSING PATH symlink: /usr/local/bin/$t" >&2; exit 1; }
        done
        owner=$(stat -c %U /home/agent/.pi/agent/extensions 2>/dev/null)
        [ "$owner" = "agent" ] || { echo "extensions dir owner is $owner, expected agent" >&2; exit 1; }
      '; then
    info "extensions verified in image (${#NPM_EXTENSIONS[@]} npm packages + ${#REPO_PACKAGED[@]} repo-owned extensions + ${#LOOSE_PACKAGED[@]} loose items, agent-owned; fd/rg/uv tools run)."
  else
    die "Extension smoke test failed — inspect with: docker run --rm --entrypoint sh $IMAGE -c 'ls -la /home/agent/.pi/agent/extensions /home/agent/.pi/agent/npm/node_modules'
  Steps: 1) read the smoke-test output above; 2) fix the packaging it names; 3) re-run bin/init-repo.sh.
  Evidence: the smoke test's output is printed above."
  fi
}

smoke_interactive_tailscale() {
  if docker run --rm --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE" \
      -c '
        set -e
        for b in tailscale tailscaled ts-trial; do
          test -x "/usr/local/bin/$b" || { echo "MISSING tailscale binary: $b" >&2; exit 1; }
        done
        ts-trial start >/dev/null
        ts-trial start >/dev/null
        n=0
        for d in /proc/[0-9]*; do
          if [ "$(cat "$d/comm" 2>/dev/null)" = "tailscaled" ]; then n=$((n+1)); fi
        done
        [ "$n" = 1 ] || { echo "expected exactly one tailscaled after a double start, found $n" >&2; exit 1; }
        ts-trial status >/dev/null
        ts-trial stop >/dev/null
      '; then
    info "tailscale verified in image (binaries + pidfile-guarded single daemon)."
  else
    die "Tailscale smoke test failed — inspect with: docker run --rm --entrypoint sh $IMAGE -c 'ts-trial status; tail -n 40 /home/agent/.tailscale/tailscaled.log'
  Steps: 1) read the smoke-test output above; 2) fix the tailscale block it names in the Dockerfile; 3) re-run bin/init-repo.sh.
  Evidence: the smoke test's output is printed above."
  fi
}

smoke_interactive_pi_list() {
  local pi_list_out
  pi_list_out="$(mktemp "${TMPDIR:-/tmp}/init-pi-list.XXXXXX")" || die "mktemp failed — cannot probe the image. Check TMPDIR and disk space, then re-run bin/init-repo.sh."
  if docker run --rm --entrypoint pi --user "$(id -u):$(id -g)" -e HOME=/home/agent -w /home/agent "$IMAGE" list >"$pi_list_out" 2>&1; then
    info "pi list inside the image:"
    sed 's/^/    /' "$pi_list_out" | head -12
  else
    warn "pi list failed inside the image — extensions may not load; check /home/agent/.pi/agent/settings.json."
  fi
  rm -f "$pi_list_out"
}

smoke_interactive() {
  info "Smoke test: pi + entrypoint wrapper inside ${IMAGE}…"
  smoke_interactive_entrypoint
  smoke_interactive_pi_runs
  smoke_interactive_config_writable
  smoke_interactive_gitleaks
  smoke_interactive_repowise
  smoke_interactive_lists
  smoke_interactive_extensions
  smoke_interactive_tailscale
  smoke_stop_path
  smoke_interactive_pi_list
  info "Egress note: the image reaches the copied providers' endpoints at run time using the env keys in $ENV_FILE (loopback addresses were translated to host.docker.internal — see the README's Host prerequisites)."
}

phase_interactive_build() {
  secret_literal_gate "$DF" .sandcastle/tui.mts
  if [[ "$SKIP_BUILD" -eq 1 ]]; then
    info "--skip-build: skipping the interactive image build — bin/tui.sh builds it on first launch if missing or stale (build-if-needed), or build now with:"
    info "  npx @ai-hero/sandcastle docker build-image"
    return 0
  fi
  IMAGE_SMOKE=smoke_interactive image_ensure "$IMAGE" "$DF" .sandcastle/entrypoint.sh .sandcastle/.image-build-hash .sandcastle/.pi-state 0 ""
}
