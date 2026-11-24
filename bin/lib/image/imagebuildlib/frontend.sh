FRONTEND_LOCKFILE="vito/front-end/package-lock.json"

FRONTEND_BAKED_MARKER="/home/agent/node_modules/.vito-front-end-lockfile-sha256"

FRONTEND_LABEL="vito.front-end.lockfile-sha256"

frontend_baked_read() {
  docker run --pull=never --rm --entrypoint /bin/cat "$1" "$FRONTEND_BAKED_MARKER" 2>/dev/null || true
}

frontend_label_read() {
  local v
  v="$(docker image inspect --format "{{index .Config.Labels \"$FRONTEND_LABEL\"}}" "$1" 2>/dev/null || true)"
  [[ "$v" == "<no value>" ]] && v=""
  printf '%s\n' "$v"
}

frontend_label_stamp() {
  local img="$1" baked="$2" label="${3:-$FRONTEND_LABEL}" cid
  cid="$(docker create --pull=never "$img")" \
    || { printf 'ERROR: stamping %s onto %s failed — docker create refused; relaunch retries the stamp (bin/afk.sh).\n' "$label" "$img" >&2; return 1; }
  docker commit --change "LABEL $label=$baked" "$cid" "$img" >/dev/null \
    || { docker rm -f "$cid" >/dev/null 2>&1; printf 'ERROR: stamping %s onto %s failed — see the docker output above; relaunch retries the stamp (bin/afk.sh).\n' "$label" "$img" >&2; return 1; }
  docker rm -f "$cid" >/dev/null 2>&1 || true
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
    || { printf '==> %s is absent — this repo ships no front end, so the AFK image bakes no front-end tree and there is nothing to check.\n' "$FRONTEND_LOCKFILE"; return 0; }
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
  printf "ERROR: vito/front-end lockfile %s does not match the image's baked tree (%s) in %s and a launch never builds or fetches — rebuild beforehand: bin/afk.sh --rebuild\n" "$h" "${baked:-none}" "$img" >&2
  exit 1
}
