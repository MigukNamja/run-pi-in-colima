FRONTEND_LOCKFILE="vito/front-end/package-lock.json"

FRONTEND_BAKED_MARKER="/home/agent/node_modules/.vito-front-end-lockfile-sha256"

FRONTEND_LABEL="vito.front-end.lockfile-sha256"

frontend_baked_read() {
  docker run --rm --entrypoint /bin/cat "$1" "$FRONTEND_BAKED_MARKER" 2>/dev/null || true
}

frontend_label_read() {
  local v
  v="$(docker image inspect --format "{{index .Config.Labels \"$FRONTEND_LABEL\"}}" "$1" 2>/dev/null || true)"
  [[ "$v" == "<no value>" ]] && v=""
  printf '%s\n' "$v"
}

frontend_label_stamp() {
  local img="$1" baked="$2" dir
  dir="$(mktemp -d)" \
    || { printf 'ERROR: mktemp failed — cannot stamp %s onto %s. Re-run the launcher; the stamp is retried at every launch.\n' "$FRONTEND_LABEL" "$img" >&2; return 1; }
  printf 'FROM %s\nLABEL %s=%s\n' "$img" "$FRONTEND_LABEL" "$baked" > "$dir/Dockerfile"
  docker build -q -t "$img" "$dir" >/dev/null \
    || { rm -rf "$dir"; printf 'ERROR: stamping %s onto %s failed — see the docker output above; relaunch retries the stamp (bin/afk.sh).\n' "$FRONTEND_LABEL" "$img" >&2; return 1; }
  rm -rf "$dir"
}

frontend_bake_stage() {
  [[ -f "$FRONTEND_LOCKFILE" ]] || return 0
  cat <<'AFK_FRONTEND_BAKE'
COPY vito/front-end/package.json vito/front-end/package-lock.json /tmp/fe-bake/
RUN set -e; \
    [ "$(uname -s)" = Linux ] || { echo "front-end bake must run on Linux, not $(uname -s)" >&2; exit 1; }; \
    cd /tmp/fe-bake; \
    FE_LOCK_SHA="$(sha256sum package-lock.json | awk '{print $1}')"; \
    npm_config_cache=/tmp/npm-cache-fe npm ci --no-audit --no-fund --loglevel=error; \
    mv node_modules /home/agent/node_modules; \
    printf '%s\n' "$FE_LOCK_SHA" > /home/agent/node_modules/.vito-front-end-lockfile-sha256; \
    chown -R "$AGENT_UID:$AGENT_GID" /home/agent/node_modules; \
    cd /; rm -rf /tmp/fe-bake /tmp/npm-cache-fe
AFK_FRONTEND_BAKE
}

frontend_tree_ensure() {
  local img="$1" df="$2" h label baked
  [[ -f "$FRONTEND_LOCKFILE" ]] \
    || { printf '==> %s is absent — this repo ships no front end, so the AFK image bakes no front-end tree and there is nothing to check (ADR-0049 row 8).\n' "$FRONTEND_LOCKFILE"; return 0; }
  h="$(image_hash_compute "$FRONTEND_LOCKFILE")" \
    || { printf 'ERROR: front-end lockfile hash failed on %s — check the file and hashing tools, then relaunch (bin/afk.sh).\n' "$FRONTEND_LOCKFILE" >&2; exit 1; }
  label="$(frontend_label_read "$img")"
  [[ "$label" == "$h" ]] && return 0
  baked="$(frontend_baked_read "$img")"
  if [[ "$baked" == "$h" ]]; then
    printf "==> stamping the image's baked vito/front-end tree (lockfile %s) as label %s ...\n" "$h" "$FRONTEND_LABEL"
    frontend_label_stamp "$img" "$baked" || exit 1
    return 0
  fi
  printf "==> vito/front-end lockfile %s does not match the image's baked tree (%s) — rebuilding %s once ...\n" "$h" "${baked:-none}" "$img"
  image_build "$img" "$df"
  image_ensure_smoke "$img"
  baked="$(frontend_baked_read "$img")"
  if [[ "$baked" != "$h" ]]; then
    printf "ERROR: capability refusal: the rebuilt image's baked vito/front-end tree (lockfile %s) does not match %s (sha256 %s) — the lockfile moved while the image was building. Let it land, then re-run the launcher (bin/afk.sh); the next run rebuilds once and re-stamps.\n" "${baked:-none}" "$FRONTEND_LOCKFILE" "$h" >&2
    exit 1
  fi
  frontend_label_stamp "$img" "$baked" || exit 1
  printf '==> image %s now carries the vito/front-end lockfile %s (label %s) — the next launch skips the tree check.\n' "$img" "$baked" "$FRONTEND_LABEL"
}
