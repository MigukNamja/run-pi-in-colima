# pimirror.sh — pin the sandbox image's pi packages to the HOST's versions
# (issue #153 Barrier A, ADR-0010). Before this module the image installed
# floating ranges (`npm install -g @earendil-works/pi-coding-agent`,
# `pi install "npm:$p"` with no version), so nothing on the host could
# refresh the image and pi's update banner re-appeared on every TUI launch.
# The contract now: the image installs exactly the host's pi CLI version and
# npm-package versions. Those versions are RENDERED into the Dockerfile at
# provision time and RE-RENDERED at launch time — a host-side
# `pi update` / `pi update --extensions` changes the pinned bytes, so the
# existing image-input hash gate (ADR-0007) rebuilds the image on the next
# launch. While the pins hold, the hash gate stays the single decider; the
# degrade-to-bare path below is why the pi-state manifest gate (ADR-0011,
# bin/lib/imagebuild.sh) exists as the sanctioned launch-side backstop — a
# bare float leaves the bytes unchanged on a host update, so only the
# manifest comparison can still see that drift.
#
# Non-semver / unresolvable host versions (git deps, file: links, missing
# installs) fall back to the old bare (floating) form with a stderr note —
# the render never hard-fails on host state, it degrades to the pre-#153
# behavior loudly.
#
# Sourced by bin/init-repo.sh (via bin/lib/interactiveslice.sh + afkslice.sh:
# provision-time pins) and by bin/tui.sh / bin/afk.sh (launch-time re-pins).
# Launcher-lib conventions (#131): no info/warn/die/have — status via stdout
# tokens ("changed"/"unchanged"), diagnostics on stderr, real failures
# non-zero. Targets bash 3.2 (no namerefs, no mapfile); set -u-safe.
#
# List MEMBERSHIP (issue #157): the image's package list is repo-owned — the
# NPM_EXTENSIONS array in bin/init-repo.sh (static since the initial commit);
# only the VERSIONS mirror the host. A host-side `pi install`/remove between
# provisions therefore never reaches the image through the re-pin (it
# re-versions only packages already in the rendered list). pimirror_drift
# (called by the interactive launcher) diffs the host settings.json package
# set against the rendered list and prints the delta + the true remedy. It is
# a NOTE, not a build trigger: no byte moves, the hash gate stays the single
# freshness decider (ADR-0010). The AFK image bakes no extensions
# (ADR-0003) — it has no list to drift, so only the interactive launcher
# checks.

# --- ADR-0010 render stamps ------------------------------------------------
# The rendered Dockerfiles are untracked derived artifacts that the launchers
# re-pin in place — they are NEVER re-rendered at launch. That leaves one
# silent-stale path: a pull that changes bin/lib/tpl/Dockerfile[.afk].tpl
# without a re-provision. The installer therefore stamps each rendered file
# with the sha256 of the template it was rendered from, and the launchers
# refuse to launch when the stamp no longer matches the shipped constant
# below ("rendered from an older template — run bin/init-repo.sh").
# The constants are CI-enforced (test/pimirror.test.mjs: freshness of the
# stamp constants) — a template edit fails the suite until they are
# re-derived deliberately, in the same commit as the template change.
PIMIRROR_TPL_SHA_DOCKERFILE="096846307caa14252a8f55f66ef2ea874249adeaedc25915b194a9d6f9445b2f"
PIMIRROR_TPL_SHA_DOCKERFILE_AFK="679d644e60f3363c973da6ca54a96912e12925dbe83bb59eebfa3894bd3e1c98"

# pimirror_stamp_line TPLNAME SHA
#   Prints the stamp comment appended to a rendered Dockerfile.
pimirror_stamp_line() {
  printf '# ADR-0010 render stamp: tpl %s sha256:%s — template changed? run bin/init-repo.sh\n' "$1" "$2"
}

# pimirror_stamp_append FILE TPLNAME SHA
#   Appends the stamp to a freshly rendered Dockerfile (idempotent: an
#   existing stamp line is stripped first, so a re-append never doubles).
pimirror_stamp_append() {
  local file="$1" tmp line
  if [[ -f "$file" ]] && grep -q '^# ADR-0010 render stamp: ' "$file"; then
    tmp="$(mktemp "${file%/*}/.pimirror.XXXXXX")" || { printf 'pimirror: mktemp failed next to %s\n' "$file" >&2; return 1; }
    grep -v '^# ADR-0010 render stamp: ' "$file" > "$tmp" || true
    mv -f "$tmp" "$file"
  fi
  pimirror_stamp_line "$2" "$3" >> "$file"
}

# pimirror_stamp_ok FILE EXPECTED_SHA
#   0 if FILE carries the render stamp EXPECTED_SHA (the shipped template
#   hash). A missing or stale stamp means the file was rendered by an older
#   installer (or hand-edited) — the launcher refuses with the remedy.
pimirror_stamp_ok() {
  local file="$1" want="$2" got=""
  if [[ -f "$file" ]]; then
    got="$(sed -nE 's/^# ADR-0010 render stamp: tpl [^ ]+ sha256:([0-9a-f]{64}).*/\1/p' "$file" | head -n 1)"
  fi
  if [[ "$got" != "$want" ]]; then
    printf 'pimirror: %s rendered from an older template (stamp: %s, expected: %s) — run bin/init-repo.sh to re-render.\n' "$file" "${got:-none}" "$want" >&2
    return 1
  fi
}

# pimirror_semver_ok VERSION
#   0 if VERSION parses as a strict-enough semver (X.Y.Z with optional
#   -prerelease / +build, no leading zeros). Everything else — "latest",
#   empty, v-prefixed — is refused, because the value is interpolated into an
#   `npm install -g` spec where npm would mis-parse it anyway. npm's
#   local-build convention (0.0.0 + prerelease) is refused too: it is not
#   registry-fetchable, so pinning it would hard-fail the image build —
#   degrade to bare instead (the bare float is the pre-#153 behavior).
pimirror_semver_ok() {
  [[ "$1" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$ ]] || return 1
  [[ "$1" != 0.0.0-* ]]
}

# pimirror_pkg_version PKG
#   Prints the version of the host's agent-scope npm install of PKG, read
#   from its package.json manifest. Empty output (rc 0) when the package is
#   not installed on the host — the caller decides the bare fallback. Never
#   fails: a missing host install is a degraded pin, not an error.
pimirror_pkg_version() {
  local pkg="$1"
  local mf="${HOME%/}/.pi/agent/npm/node_modules/$pkg/package.json"
  [[ -f "$mf" ]] || return 0
  # First "version" field wins: the package's own manifest version.
  sed -nE 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$mf" | head -n 1
  return 0
}

# pimirror_cli_version
#   Prints the host pi CLI version (from `pi --version`; the binary prints a
#   bare semver, "1.3.0"). Empty output when pi is absent or unparseable.
pimirror_cli_version() {
  local raw v=""
  raw="$(pi --version 2>/dev/null | head -n 1 || true)"
  if [[ -n "$raw" ]]; then
    v="$(printf '%s\n' "$raw" | sed -nE 's/^v?([0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?).*/\1/p' | head -n 1)"
  fi
  if [[ -n "$v" ]] && pimirror_semver_ok "$v"; then
    printf '%s\n' "$v"
  fi
  return 0
}

# pimirror_cli_pkg
#   Prints the pi CLI install spec for the Dockerfile's
#   `RUN npm install -g __PI_CLI_PKG__` line: pinned when the host version is
#   detectable, bare otherwise (stderr note — the image floats to latest).
pimirror_cli_pkg() {
  local v
  v="$(pimirror_cli_version)"
  if [[ -n "$v" ]]; then
    printf '@earendil-works/pi-coding-agent@%s\n' "$v"
  else
    printf 'pimirror: pi CLI version not detectable on this host — rendering bare (image floats to latest)\n' >&2
    printf '@earendil-works/pi-coding-agent\n'
  fi
}

# pimirror_decorate_list LIST
#   Re-pins a rendered extension list for the Dockerfile's
#   `for p in <LIST> ; do pi install "npm:$p" ...` line. LIST is the
#   space-joined quoted-token form the installer renders
#   (`"a" "b@1.2.3" ` — trailing space kept, byte-compat with the template).
#   Each token: an existing version suffix is stripped (scope-safe: the @ in
#   @scope/pkg is a name character, only a trailing @<digits> is a version),
#   then the token is re-pinned from the host's current install. Tokens that
#   cannot be pinned (missing host install, non-semver version) stay bare
#   with a stderr note. Malformed (unquoted, bad-charset) tokens are a hard
#   error — that is a corrupt Dockerfile, not host state.
# pimirror_strip_version NAME
#   Strips a trailing version suffix only: @ must be followed by a digit (a
#   scope's leading @ is followed by letters, so @scope/pkg survives). One
#   owner (the #59 pattern) — pimirror_decorate_list and
#   pimirror_rendered_names strip through this, so the two directions of the
#   #157 drift diff can never disagree about what a "name" is.
pimirror_strip_version() {
  printf '%s\n' "$1" | sed -E 's/@[0-9][0-9A-Za-z.+-]*$//'
}

# pimirror_decorate_list LIST
#   Re-pins a rendered extension list for the Dockerfile's
#   `for p in <LIST> ; do pi install "npm:$p" ...` line. LIST is the
#   space-joined quoted-token form the installer renders
#   (`"a" "b@1.2.3" ` — trailing space kept, byte-compat with the template).
#   Each token: an existing version suffix is stripped (scope-safe), then the
#   token is re-pinned from the host's current install. Tokens that
#   cannot be pinned (missing host install, non-semver version) stay bare
#   with a stderr note. Malformed (unquoted, bad-charset) tokens are a hard
#   error — that is a corrupt Dockerfile, not host state.
pimirror_decorate_list() {
  local list="$1" out="" w bare name v
  for w in $list; do
    if [[ "$w" != '"'* ]]; then
      printf 'pimirror: unexpected package token in install line (not quoted): %s\n' "$w" >&2
      return 1
    fi
    bare="${w%\"}"
    bare="${bare#\"}"
    if [[ -z "$bare" ]]; then          # empty-list placeholder: pass through
      out="$out\"\" "
      continue
    fi
    if [[ ! "$bare" =~ ^[@A-Za-z0-9/._-]+$ ]]; then
      printf 'pimirror: unexpected package token in install line: %s\n' "$w" >&2
      return 1
    fi
    name="$(pimirror_strip_version "$bare")"
    v="$(pimirror_pkg_version "$name")"
    if [[ -n "$v" ]] && pimirror_semver_ok "$v"; then
      out="$out\"${name}@${v}\" "
    else
      out="$out\"${name}\" "
      printf 'pimirror: %s not pinned (host install missing or non-semver version%s) — floating\n' "$name" "${v:+" (host: $v)"}" >&2
    fi
  done
  printf '%s\n' "$out"
}

# pimirror_host_pkgs
#   Prints the host settings.json's pi package set as bare names, one per
#   line: the `npm:` scheme and any trailing @version are stripped (the same
#   scope-safe strip the rendered side uses, via pimirror_strip_version —
#   so the #157 diff compares like with like). Non-`npm:` entries (git/file
#   specs) pass through stripped of a version suffix only — they can never
#   match the rendered list, which is exactly the drift the note reports.
#   rc carries DATA AVAILABILITY, not success: rc 0 = the settings.json has a
#   packages key (possibly empty — an explicit empty array means the host
#   removed everything, which IS drift); rc 1 = nothing to compare (file
#   absent, no packages key, or unparseable — a host without pi config is a
#   degraded-but-valid state, and the caller treats it as no drift, like
#   pkg_version's absent-install policy). stdout is empty whenever rc is 1.
#   Disablement is VISIBLE: an existing file with no packages key prints a
#   one-line stderr note — a host schema rename must not silently turn the
#   check off. The path is
#   ${PIMIRROR_HOST_SETTINGS:-$HOME/.pi/agent/settings.json}: the override
#   exists so tests and probes never need to touch a live HOME (the #157
#   smoke-incident class), never because the default is negotiable.
pimirror_host_pkgs() {
  local f="${PIMIRROR_HOST_SETTINGS:-${HOME%/}/.pi/agent/settings.json}"
  [[ -f "$f" ]] || return 1
  if ! grep -qE '"packages"[[:space:]]*:' "$f"; then
    printf 'pimirror: no packages key in %s — drift check skipped\n' "$f" >&2
    return 1
  fi
  local block e
  # Extract ONLY the packages array's interior: from the first "[" after the
  # "packages" key to the first "]" — a state machine, not a line range, so a
  # sibling key on the same line (or after the array) can never leak into the
  # diff (single-line arrays, trailing commas and keys all stay out).
  block="$(awk '
    !pk && index($0, "\"packages\"") { pk = 1; line = $0 }
    pk {
      if (line == "") line = $0
      j = index(line, "[")
      if (j) line = substr(line, j + 1)
      i = index(line, "]")
      if (i) { line = substr(line, 1, i - 1); pk = 2 }
      print line
      if (pk == 2) exit
      line = ""
      next
    }
  ' "$f")" || return 1
  [[ -n "$block" ]] || return 0
  # Every quoted string inside the array block (the key name itself cannot
  # appear — the extractor strips through the opening bracket; the guard
  # stays as belt for the malformed no-bracket case).
  while IFS= read -r e; do
    [[ "$e" == "packages" ]] && continue
    e="${e#npm:}"
    e="$(pimirror_strip_version "$e")"
    if [[ -n "$e" ]]; then printf '%s\n' "$e"; fi
  done < <(printf '%s\n' "$block" | grep -oE '"[^"]+"' | tr -d '"')
  return 0
}

# pimirror_rendered_names FILE
#   Prints the bare package names in FILE's extension-install line, one per
#   line (the quoted-token list re-parsed through the shared strip — the
#   image side of the #157 diff). The empty-list placeholder yields empty
#   output. rc 1 on a missing install line: a Dockerfile rendered by an
#   older installer — the same shape-drift remedy as pimirror_refresh.
pimirror_rendered_names() {
  local file="$1" line list w bare
  line="$(grep -m1 '^RUN cd /home/agent && for p in ' "$file")" || {
    printf 'pimirror: %s: extension install line not found (unexpected Dockerfile shape) — run bin/init-repo.sh to re-render.\n' "$file" >&2
    return 1
  }
  list="${line#RUN cd /home/agent && for p in }"
  list="${list%% ; do pi install*}"
  for w in $list; do
    bare="${w%\"}"
    bare="${bare#\"}"
    [[ -z "$bare" ]] && continue          # empty-list placeholder
    pimirror_strip_version "$bare"
  done
  return 0
}

# pimirror_drift FILE
#   Compares the host settings.json package set with the rendered list in
#   FILE (issue #157). Stdout token: "drift" | "same". On drift, a stderr
#   note names BOTH directions of the delta and the true remedy — the list
#   is repo-owned (NPM_EXTENSIONS in bin/init-repo.sh), so "re-run the
#   installer" alone is NOT sufficient and the note must not say it is.
#   The note never fires when the sets agree, and "nothing to compare" is
#   "same": settings.json absent, no packages key, or unparseable (rc 1 from
#   pimirror_host_pkgs — the per-package pin notes already cover degraded
#   hosts). An EXPLICIT empty packages array is real drift (host removed
#   everything). A note, never a build trigger: no byte moves here.
#   rc 1 only for a missing install line (shape drift).
pimirror_drift() {
  local file="$1" rendered host added removed host_ok=0
  rendered="$(pimirror_rendered_names "$file")" || return 1
  if host="$(pimirror_host_pkgs)"; then host_ok=1; fi
  added=""
  removed=""
  if [[ "$host_ok" -ne 1 ]]; then
    printf 'same\n'
    return 0
  fi
  if [[ -n "$rendered" && -n "$host" ]]; then
    added="$(printf '%s\n' "$rendered" | LC_ALL=C sort | comm -13 - <(printf '%s\n' "$host" | LC_ALL=C sort))"
    removed="$(printf '%s\n' "$rendered" | LC_ALL=C sort | comm -23 - <(printf '%s\n' "$host" | LC_ALL=C sort))"
  elif [[ -z "$rendered" && -n "$host" ]]; then
    added="$host"
  elif [[ -n "$rendered" && -z "$host" ]]; then
    removed="$rendered"
  fi
  if [[ -z "$added" && -z "$removed" ]]; then
    printf 'same\n'
    return 0
  fi
  printf 'drift\n'
  printf 'pimirror: package-list drift between your host and %s:\n' "$file" >&2
  if [[ -n "$added" ]]; then
    printf 'pimirror:   installed on your host, missing from the image: %s\n' "$(printf '%s\n' "$added" | tr '\n' ' ' | sed 's/ $//')" >&2
  fi
  if [[ -n "$removed" ]]; then
    printf 'pimirror:   baked in the image, no longer on your host: %s\n' "$(printf '%s\n' "$removed" | tr '\n' ' ' | sed 's/ $//')" >&2
  fi
  printf 'pimirror:   the image package LIST is repo-owned — NPM_EXTENSIONS in bin/init-repo.sh (only\npimirror:   the versions mirror your host, ADR-0010). To sync the image: edit that array, then\npimirror:   re-run bin/init-repo.sh (re-render + rebuild).\n' >&2
  return 0
}

# pimirror_refresh FILE MODE
#   Re-pins the install lines of a RENDERED Dockerfile in place, before the
#   launcher hashes it (ADR-0010). MODE=full patches both the pi CLI line and
#   the extension-install line (interactive image); MODE=cli patches only the
#   CLI line (AFK image, ADR-0003 pruned stock — it has no extension loop).
#   Lines are rebuilt from the CURRENT host state; a re-pin over an already
#   current file is a byte-no-op. Write is atomic (temp + mv in the same
#   directory). Stdout token: "changed" | "unchanged". Dies (rc 1, file
#   untouched) on a missing file or a missing install line — the latter means
#   the Dockerfile's shape drifted from its template: re-run bin/init-repo.sh.
pimirror_refresh() {
  local file="$1" mode="${2:-full}"
  local out line new acc="" changed=0 cli_seen=0 list_seen=0 tail_nl="" tmp
  local cli_pkg new_cli_line new_list
  if [[ "$mode" != full && "$mode" != cli ]]; then
    printf 'pimirror: refresh mode must be full|cli, got: %s\n' "$mode" >&2
    return 1
  fi
  if [[ ! -f "$file" ]]; then
    printf 'pimirror: %s missing — run bin/init-repo.sh to provision.\n' "$file" >&2
    return 1
  fi
  out="$(cat "$file" && printf x)" || { printf 'pimirror: cannot read %s\n' "$file" >&2; return 1; }
  out="${out%x}"
  cli_pkg="$(pimirror_cli_pkg)"
  new_cli_line="RUN npm install -g $cli_pkg"
  # set -e-safe: a bare `[[ ]] && x` compound returning 1 would kill the
  # launcher that sourced this module under set -e.
  if [[ "$out" == *$'\n' ]]; then
    tail_nl=$'\n'
    out="${out%$'\n'}"
  fi
  while IFS= read -r line || [[ -n "$line" ]]; do
    if [[ "$line" == "RUN npm install -g @earendil-works/pi-coding-agent" \
       || "$line" == "RUN npm install -g @earendil-works/pi-coding-agent@"* ]]; then
      cli_seen=1
      new="$new_cli_line"
    elif [[ "$mode" == full && "$line" == "RUN cd /home/agent && for p in "*'pi install "npm:$p"'* ]]; then
      list_seen=1
      new_list="${line#RUN cd /home/agent && for p in }"
      new_list="${new_list%% ; do pi install*}"
      new_list="$(pimirror_decorate_list "$new_list")" || return 1
      # Byte-compat with the template render: the decorated list keeps its
      # trailing space, and the template's own ` ; do` follows it — so the
      # non-empty render reproduces the two spaces before `; do`, and an
      # empty list reproduces `in  ; do` exactly.
      new="RUN cd /home/agent && for p in ${new_list} ; do pi install \"npm:\$p\" --no-approve || exit 1; done"
    else
      new="$line"
    fi
    if [[ "$new" != "$line" ]]; then changed=1; fi
    acc="$acc$new"$'\n'
  done < <(printf '%s' "$out")
  if [[ "$cli_seen" -ne 1 ]]; then
    printf 'pimirror: %s: pi CLI install line not found (unexpected Dockerfile shape) — run bin/init-repo.sh to re-render.\n' "$file" >&2
    return 1
  fi
  if [[ "$mode" == full && "$list_seen" -ne 1 ]]; then
    printf 'pimirror: %s: extension install line not found (unexpected Dockerfile shape) — run bin/init-repo.sh to re-render.\n' "$file" >&2
    return 1
  fi
  acc="${acc%$'\n'}"
  out="$acc$tail_nl"
  if [[ "$changed" -eq 1 ]]; then
    tmp="$(mktemp "${file%/*}/.pimirror.XXXXXX")" || { printf 'pimirror: mktemp failed next to %s\n' "$file" >&2; return 1; }
    if ! printf '%s' "$out" > "$tmp"; then
      rm -f "$tmp"
      printf 'pimirror: write failed: %s\n' "$file" >&2
      return 1
    fi
    if ! mv -f "$tmp" "$file"; then
      rm -f "$tmp"
      printf 'pimirror: mv failed: %s\n' "$file" >&2
      return 1
    fi
    printf 'changed\n'
  else
    printf 'unchanged\n'
  fi
}
