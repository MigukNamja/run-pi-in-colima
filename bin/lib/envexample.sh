# envexample.sh — .env.example rewrite policy for bin/init-repo.sh's .env
# gate (issue #37, M4), extracted so tests can exercise it offline:
# test/envexample.test.mjs.
#
# Reconciles spec §6's mandated idempotent rewrite with the setup doc
# (.sandcastle/SETUP_ISSUE_TRACKER.md §3), which directs custom-tracker
# users to put their real env-var names into .env.example's TODO block —
# the old unconditional `printf > $ENV_EXAMPLE` silently destroyed those
# edits on every re-run:
#   - the canonical header (everything through the issue-tracker marker
#     line) is ENFORCED on every run — canonical-template changes (e.g. the
#     GH_TOKEN requirement wording) propagate and cannot re-diverge;
#   - the issue-tracker block (marker line to EOF) is USER-OWNED: preserved
#     verbatim across re-runs;
#   - pre-marker files (every provisioning before #37): the tail after the
#     `GH_TOKEN=` line is the would-be block — preserved under the marker
#     unless it is byte-identical to the canonical TODO block (pristine old
#     files normalize to the new canonical shape);
#   - a file without a locatable `GH_TOKEN=` anchor is rewritten canonically
#     (unrecognized shape — spec §6 enforcement wins).
#
# The canonical template itself is assembled here too (issue #90, copy-all in
# #91): canonical_env_template receives the required key names from the parse
# owner (bin/lib/providerkeys.sh) and emits one comment line + one var line
# per copied provider's declared reference, above the fixed GH_TOKEN block,
# the marker and the TODO block. Keyless and no-credential providers never
# appear — the required list only carries real, canonical-validated names.

# canonical_env_template REQUIRED_NAMES
#   REQUIRED_NAMES  whitespace-separated env-var names (from the parse
#                   owner's PK_REQUIRED_LIST); one provider key line per
#                   name, in the given order, then the fixed TAILSCALE_AUTHKEY
#                   block (issue #219 — the interactive sandbox's tailnet
#                   key; the AFK launcher deliberately does not require it),
#                   the fixed GH_TOKEN block, the issue-tracker marker and
#                   the TODO block. Prints with a trailing newline — the
#                   caller's command substitution strips it, matching the
#                   old heredoc's $() behavior.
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
# reach. Rotation: paste a fresh key here, then relaunch bin/tui.sh or bin/chief.sh.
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

# write_env_example FILE CANONICAL
#   FILE       .env.example to (re)write; may not exist yet
#   CANONICAL  the canonical template text (as $ENV_TEMPLATE in
#              bin/init-repo.sh); MUST contain the marker line
#              ("# --- issue-tracker env vars…" prefix) — refused loudly
#              otherwise (fail-closed, existing file untouched).
# Rewrites FILE atomically (temp + mv) and prints one status token on
# stdout: "canonical" (full canonical written — fresh install, unrecognized
# shape, or truncated file), "normalized" (pre-marker pristine file
# upgraded to the new shape), or "preserved" (user-owned issue-tracker
# block kept verbatim). The awk pass hands the token over via a status
# file so the rewritten content (stdout) is never mixed with it.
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
