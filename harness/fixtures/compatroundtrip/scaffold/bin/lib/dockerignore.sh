# dockerignore.sh — merged-.dockerignore maintenance for bin/init-repo.sh
# (issue #35). BOTH docker build contexts must exclude key material and agent
# output unconditionally: the interactive context is .sandcastle/ (the
# installer's build and bin/tui.sh build-if-needed both pass it as the
# context) and the root context is the repo root (Dockerfile.afk builds pass
# --dockerfile, whose context is the cwd) — docker reads .dockerignore from
# the context root. The installer MERGES the required entries into any
# existing file instead of skipping it: a pre-existing user .dockerignore used
# to leave .sandcastle/.env exposed (M7), and the interactive context had no
# .dockerignore at all (M1). User-authored entries are preserved: append-only,
# exact-line dedupe, idempotent. Sourced by bin/init-repo.sh; exercised
# offline by test/dockerignore.test.mjs.

# ensure_dockerignore FILE [ENTRY...]
# Appends every ENTRY that is not already an exact line of FILE; creates FILE
# if absent; never rewrites, reorders or removes existing lines. Emits
# nothing — the caller owns the per-context entry lists and any messaging.
# Entries are docker .dockerignore patterns relative to the context root.
ensure_dockerignore() {
  local f="$1"; shift
  local e
  [[ -d "$(dirname "$f")" ]] || mkdir -p "$(dirname "$f")"
  if [[ -f "$f" ]]; then
    # A file with no trailing newline would concatenate with the first
    # appended entry onto its last line — terminate it first.
    if [[ -s "$f" ]] && [[ "$(tail -c 1 "$f")" != "" ]]; then
      printf '\n' >> "$f"
    fi
  else
    : > "$f"
  fi
  for e in "$@"; do
    grep -qxF "$e" "$f" || printf '%s\n' "$e" >> "$f"
  done
}
