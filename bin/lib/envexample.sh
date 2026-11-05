
canonical_env_template() {
  local name out=""
  for name in $1; do
    out="${out}# Copied provider key (declared by your models.json as \${$name}) — REQUIRED:
# paste the real key (0600, gitignored; the installer never writes this file).
${name}=
"
  done
  printf '%s' "${out}# Tailscale auth key (bin/tui.sh sandbox + bin/chief.sh chief) — REQUIRED:
# both launchers refuse to start until this holds a real key. Create a REUSABLE, EPHEMERAL
# key tagged tag:sandbox-agent-tag in the Tailscale admin console:
#   https://login.tailscale.com/admin/settings/keys
# The node is ephemeral: it leaves the tailnet when the container
# stops. Keep the tag:sandbox-agent-tag ACL scoped to only the peers a sandbox should
# reach. Rotation: after the stage-1 migration a fresh key goes to the store's forwards.env; relaunch bin/tui.sh or bin/chief.sh after.
TAILSCALE_AUTHKEY=
# The sandbox's ONE GitHub credential (ADR-0012) — required: every provisioning
# ships the AFK slice (github-issues tracker + bin/afk.sh), and git inside the
# sandbox (push/fetch over HTTPS) rides this same token via the baked credential
# helper. Use a FINE-GRAINED PAT, not a classic one and not gh CLI's gho_ token:
#   https://github.com/settings/personal-access-tokens/new
#   Repository access: only this repository
#   Permissions: Issues = Read and write, Contents = Read AND write (git push)
#                (Metadata is implied), Actions = Read-only, to read
#                workflow-run status from inside
# Keep it scoped to this repo: it is the only credential the sandbox holds.
GH_TOKEN=
# --- issue-tracker env vars: the block below is USER-OWNED — the installer preserves it across re-runs (#37) ---
# TODO: add any env vars your issue tracker needs (e.g. an API token).
# See .sandcastle/SETUP_ISSUE_TRACKER.md
"
}

write_env_example() {
  local dst="$1" canonical="$2" src="$1" tmp stf status
  [[ -f "$src" ]] || src="/dev/null"
  tmp="$(mktemp "${TMPDIR:-/tmp}/envexample.XXXXXX")" || return 1
  stf="$(mktemp "${TMPDIR:-/tmp}/envexample-status.XXXXXX")" || { rm -f "$tmp"; return 1; }
  CANON="$canonical" STATUS_FILE="$stf" awk '
    BEGIN { marker_prefix = "# --- issue-tracker env vars" }
    BEGIN {
      n = split(ENVIRON["CANON"], C, "\n")
      # A canonical passed with a trailing newline yields one phantom empty
      # field after split — drop it (the installer command substitution
      # strips trailing newlines, test fixtures may not).
      if (n > 0 && C[n] == "") n--
      for (i = 1; i <= n; i++)
        if (marker_idx == 0 && index(C[i], marker_prefix) == 1) marker_idx = i
      if (marker_idx == 0) {
        print "envexample: canonical template has no issue-tracker marker line" > "/dev/stderr"
        exit 3
      }
      for (i = 1; i < marker_idx; i++) header = header C[i] "\n"
      marker_line = C[marker_idx] "\n"
      for (i = marker_idx + 1; i <= n; i++) todo = todo C[i] "\n"
    }
    {
      if (!started && index($0, marker_prefix) == 1) started = 1
      if (started) { user = user $0 "\n"; next }
      if ($0 == "GH_TOKEN=") { gh = 1; tail = ""; next }
      if (gh) tail = tail $0 "\n"
    }
    END {
      if (started) { printf "%s", header user; print "preserved" > ENVIRON["STATUS_FILE"] }
      else if (gh && tail != "" && tail != todo) { printf "%s%s%s", header, marker_line, tail; print "preserved" > ENVIRON["STATUS_FILE"] }
      else if (gh && tail == todo) { printf "%s%s%s", header, marker_line, todo; print "normalized" > ENVIRON["STATUS_FILE"] }
      else { printf "%s%s%s", header, marker_line, todo; print "canonical" > ENVIRON["STATUS_FILE"] }
    }
  ' "$src" > "$tmp" || { rm -f "$tmp" "$stf"; return 1; }
  status="$(cat "$stf")"
  mv "$tmp" "$dst" || { rm -f "$tmp" "$stf"; return 1; }
  rm -f "$stf"
  printf '%s\n' "$status"
}
