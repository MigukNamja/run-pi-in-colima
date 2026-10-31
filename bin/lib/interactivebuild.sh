# interactivebuild.sh — the installer's interactive build + smoke battery
# (#152 phase C4; formerly the inline "6) build + smoke test" leg of
# bin/init-repo.sh, relocated verbatim), extracted per the installer-split
# phase-module shape (#127/#128/#129/#131): ONE entry function, zero args,
# installer-private (never shipped, never in the shipped-files manifest).
#
#   phase_interactive_build
#
#   Config globals IN (the caller sets them, pk_parse style — documented,
#   read-only here): DF (the rendered Dockerfile), IMAGE, SKIP_BUILD,
#   NPM_EXTENSIONS, LOOSE_EXTENSIONS, PI_CONFIG_FILES (host config arrays),
#   ENV_FILE (the §6 env path — named in the egress note).
#   Host helpers consumed, NOT defined here (the caller provides them, as
#   everywhere in bin/lib): die, info, warn. errtrap_phase is deliberately
#   NOT called here — call sites name their phases (#160); the dispatch in
#   bin/init-repo.sh carries `errtrap_phase "image build + smoke"`.
#   Artifacts written: .sandcastle/.image-build-hash and
#   .sandcastle/.pi-state — ONLY after a fully verified build (hash written
#   last, so a failed build or probe retries next run; the afk-side twin of
#   this discipline lives in bin/lib/afkslice.sh).
#
# The battery's ORDER is the contract, pinned by the characterization suite
# (test/interactivebuild.test.mjs, written red before this module existed):
# interactive secret-literal gate (spec §8) BEFORE any build or probe →
# build-if-needed (hash + pi-state freshness, #60/#153; matching hash skips
# everything; pi-state drift forces the cache-defeating path) → probes in
# the documented order (wrapper/permissions → pi --version → writability →
# extensions+tools → tailscale binaries + double-start guard → stop-path
# teardown (#225) → pi list) →
# egress note → hash write → state write.
# Reorder the probes there first, never here alone.
#
# The module carries its own library dependencies (#142 convention — a phase
# never reaches back into the installer that sources it):

IBUILD_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$IBUILD_DIR/statsize.sh" || return 1     # stat_size (host-side sizes for the pi-context probe)
source "$IBUILD_DIR/imagebuild.sh" || return 1   # hash/freshness/build/pi-state functions (#60, #153)
source "$IBUILD_DIR/secretgate.sh" || return 1   # secret_literal_gate (spec §8 — a phase carries the gate it calls, #142)

# phase_interactive_build — the interactive build + smoke battery, verbatim
# from bin/init-repo.sh (#152 phase C4). See the module header for the
# contract, globals and probe order; the sequence is suite-pinned
# (test/interactivebuild.test.mjs).
# Stop-path smoke (issue #225, ADR-0013): the image CMD is the PID-1 holder
# (sandcastle-hold.sh) — a real docker stop must trap TERM, run the (keyless
# no-op: no daemon, the pidfile/socket guard skips logout) teardown, and
# exit 0 well inside the runner's bare docker stop (10s grace). A broken
# trap would ride the grace and die 137 (SIGKILL) — both assertions catch
# it. No authkey here: the entrypoint's tailscale block is inert; the TRAP
# is what's under test, not the control plane (a real key never exists at
# build time). The 1s settle is not a guess against unknown work: the
# entrypoint's tailscale block is key-guarded FIRST (no TAILSCALE_AUTHKEY →
# block skipped), the probe container mounts nothing, so the pre-exec window
# — before `exec "$@"` makes the holder PID 1 — is mkdir + two [ -f ] tests,
# single-digit ms; sleep 1 is ~100x margin. A stop landing in that window
# would default-die 143 and red the assertions LOUDLY (never silently pass).
# Exec-polling for readiness was rejected: it would make the docker-call
# sequence nondeterministic, and this battery's value is its exact pin.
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

phase_interactive_build() {
  local HASH_FILE HASH_INPUTS IMAGE_HASH PISTATE PI_MANIFEST PI_DRIFTED FORCE
  local pi_list_out NPM_IMG_LIST LOOSE_IMG_LIST PI_MD_IMG_LIST PI_MD_SIZES item

  # --- secret-literal gate over the interactive-generated files (spec §8)
  secret_literal_gate "$DF" .sandcastle/tui.mts

  # --- 6) build + smoke test ------------------------------------------------------
# IMAGE / IMAGE_AFK are defined right after flag parsing (single source).
HASH_FILE=".sandcastle/.image-build-hash"
# Image inputs are the Dockerfile + the entrypoint script (ADR-0007: config
# is mounted at container start — never an image input, so a provider or
# advisor edit never triggers a rebuild). If none changed since the last
# SUCCESSFUL build, a re-run skips the build entirely — re-running this
# script to change --model/--thinking (tui.mts-only) never needs a rebuild.
HASH_INPUTS=("$DF" .sandcastle/entrypoint.sh)
# #160: guarded explicitly — the known-fragile substitution: if the hash
# compute dies, set -e alone would exit near-silent; die names the remedy.
IMAGE_HASH="$(image_hash_compute "${HASH_INPUTS[@]}")" \
  || die "image hash compute failed on ${HASH_INPUTS[*]} — cannot decide rebuild freshness; re-run bin/init-repo.sh"
# pi-state gate (#153): pi and the npm pi-packages float at BUILD time and
# docker's layer cache keys on the command string — never the registry — so a
# drift-triggered rebuild must DEFEAT the cache or it replays the frozen
# `pi install` layer. The manifest (host pi version + the baked packages'
# host-installed versions) is recorded after a verified build; a host
# `pi update` / `pi update --extensions` forces the rebuild at the next
# launcher launch (and this install-time gate keeps a re-run consistent).
PISTATE=.sandcastle/.pi-state
PI_MANIFEST="$(pi_state_manifest "$DF")"
PI_DRIFTED=0
pi_state_fresh "$PISTATE" "$PI_MANIFEST" || PI_DRIFTED=1
if [[ "$SKIP_BUILD" -eq 1 ]]; then
  info "--skip-build: skipping the interactive image build — bin/tui.sh builds it on first launch if missing or stale (build-if-needed), or build now with:"
  info "  npx @ai-hero/sandcastle docker build-image"
elif image_up_to_date "$IMAGE" "$HASH_FILE" "$IMAGE_HASH" && pi_state_fresh "$PISTATE" "$PI_MANIFEST"; then
  info "Sandbox image ${IMAGE} is up to date — skipping build + smoke tests."
  info "(Force a rebuild: rm $HASH_FILE && npx @ai-hero/sandcastle docker build-image)"
else
  FORCE=0
  if [[ "$PI_DRIFTED" -eq 1 ]]; then
    FORCE=1
    info "Host pi state changed since the last build — forcing a cache-defeating rebuild (#153):"
    pi_state_diff "$PISTATE" "$PI_MANIFEST"
  fi
  info "Building sandbox image ${IMAGE} (context: .sandcastle/)…"
  image_build_maybe_forced "$IMAGE" "$FORCE"

  # Smoke test: pi + the entrypoint wrapper inside ${IMAGE}… (the image sets
  # ENTRYPOINT [sandcastle-entrypoint.sh, sandcastle-hold.sh] — override it for
  # the probes below.)
  info "Smoke test: pi + entrypoint wrapper inside ${IMAGE}…"
  # Config is NOT baked (ADR-0007) — the container gets it from the run-time
  # mount via the entrypoint wrapper, so the image checks cover the wrapper
  # and the empty config dir only. (No byte-compare: the mount is trusted.)
  if docker run --rm --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE" \
      -c 'test -x /usr/local/bin/sandcastle-entrypoint.sh && test -w /home/agent/.pi/agent && test ! -e /home/agent/.pi/agent/models.json'; then
    info "entrypoint wrapper present, pi config dir writable, config not baked."
  else
    die "Entrypoint/permission check failed — inspect the image manually, e.g.:
  docker run --rm --entrypoint sh $IMAGE -c 'ls -la /usr/local/bin/sandcastle-entrypoint.sh /home/agent/.pi/agent'
  Steps: 1) read the probe output above; 2) fix the cause it names in the Dockerfile; 3) re-run bin/init-repo.sh.
  Evidence: the failing probe's full output is printed above."
  fi
  if docker run --rm --entrypoint pi --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE" --version; then
    info "pi runs inside the image as your UID."
  else
    warn "pi --version failed inside the image — inspect manually before the first TUI run."
  fi
  # Regression guard: a root-owned /home/agent/.pi/agent makes pi fail to load
  # models.json at startup (auth.json write denied) — provider silently gone.
  if docker run --rm --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE" \
      -c 'test -w /home/agent/.pi/agent && test -w /home/agent/.sandcastle-config'; then
    info "pi config dir is writable by the runtime user."
  else
    die "pi config dir NOT writable in the image (ownership bug) — rebuild with the fixed Dockerfile.
  Steps: 1) check the Dockerfile's chown lines for /home/agent/.pi; 2) fix them; 3) re-run bin/init-repo.sh to rebuild.
  Evidence: the write probe's output is printed above."
  fi
  # Extensions: npm packages installed into pi's package root, loose files +
  # agent-owned dirs (the runtime hook rm+cps into extensions/, which requires
  # agent ownership of both the dir and its existing content). Also asserts
  # the pi context files (APPEND_SYSTEM.md / AGENTS.md) that exist on the host
  # landed at pi user scope.
  NPM_IMG_LIST=$(printf '%s ' ${NPM_EXTENSIONS[@]+"${NPM_EXTENSIONS[@]}"})
  LOOSE_IMG_LIST=$(printf '%s ' ${LOOSE_EXTENSIONS[@]+"${LOOSE_EXTENSIONS[@]}"})
  PI_MD_IMG_LIST=""
  PI_MD_SIZES=""
  for item in ${PI_CONFIG_FILES[@]+"${PI_CONFIG_FILES[@]}"}; do
    if [[ -f "$HOME/.pi/agent/$item" ]]; then
      PI_MD_IMG_LIST+="$item "
      PI_MD_SIZES+="$item=$(stat_size "$HOME/.pi/agent/$item") "
    fi
  done
  if docker run --rm --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent \
      -e NPM_IMG_LIST="$NPM_IMG_LIST" -e LOOSE_IMG_LIST="$LOOSE_IMG_LIST" \
      -e PI_MD_IMG_LIST="$PI_MD_IMG_LIST" -e PI_MD_SIZES="$PI_MD_SIZES" "$IMAGE" \
      -c '
        set -e
        for p in $NPM_IMG_LIST; do
          test -d "/home/agent/.pi/agent/npm/node_modules/$p" || { echo "MISSING npm package: $p" >&2; exit 1; }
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
        # Tools baked for pi (fd/rg short-circuit its runtime downloader; uv is
        # the web_fetch Python runner). Must exist, be executable, and RUN.
        for t in fd rg uv uvx; do
          test -x "/home/agent/.pi/agent/bin/$t" || { echo "MISSING tool: $t" >&2; exit 1; }
          "/home/agent/.pi/agent/bin/$t" --version >/dev/null 2>&1 || { echo "tool $t does not run" >&2; exit 1; }
          test -x "/usr/local/bin/$t" || { echo "MISSING PATH symlink: /usr/local/bin/$t" >&2; exit 1; }
        done
        owner=$(stat -c %U /home/agent/.pi/agent/extensions 2>/dev/null)
        [ "$owner" = "agent" ] || { echo "extensions dir owner is $owner, expected agent" >&2; exit 1; }
      '; then
    info "extensions verified in image (${#NPM_EXTENSIONS[@]} npm packages + ${#LOOSE_EXTENSIONS[@]} loose items, agent-owned; fd/rg/uv tools run)."
  else
    die "Extension smoke test failed — inspect with: docker run --rm --entrypoint sh $IMAGE -c 'ls -la /home/agent/.pi/agent/extensions /home/agent/.pi/agent/npm/node_modules'
  Steps: 1) read the smoke-test output above; 2) fix the packaging it names; 3) re-run bin/init-repo.sh.
  Evidence: the smoke test's output is printed above."
  fi
  # Tailscale smoke (issue #219): the interactive image bakes the official
  # binaries + the ts-trial control script, and the daemon start is
  # pidfile-guarded — ts-trial start twice must leave EXACTLY ONE tailscaled
  # (the entrypoint wrapper's double-start guard, D4). No authkey here: the
  # daemon comes up logged out; the GUARD is what's under test, not the
  # control plane (a real key never exists at build time).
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
  smoke_stop_path
  # pi must actually LOAD the mounted config: list packages from settings.json.
  pi_list_out="$(mktemp "${TMPDIR:-/tmp}/init-pi-list.XXXXXX")" || die "mktemp failed — cannot probe the image. Check TMPDIR and disk space, then re-run bin/init-repo.sh."
  if docker run --rm --entrypoint pi --user "$(id -u):$(id -g)" -e HOME=/home/agent -w /home/agent "$IMAGE" list >"$pi_list_out" 2>&1; then
    info "pi list inside the image:"
    sed 's/^/    /' "$pi_list_out" | head -12
    rm -f "$pi_list_out"
  else
    warn "pi list failed inside the image — extensions may not load; check /home/agent/.pi/agent/settings.json."
    rm -f "$pi_list_out"
  fi

  info "Egress note: the image reaches the copied providers' endpoints at run time using the env keys in $ENV_FILE (loopback addresses were translated to host.docker.internal — see the README's Host prerequisites)."
  image_hash_write "$HASH_FILE" "$IMAGE_HASH"
  pi_state_write "$PISTATE" "$PI_MANIFEST"
fi
}
