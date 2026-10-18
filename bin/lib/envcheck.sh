# envcheck.sh — .env secret-value gate helpers (issue #39, M8 + M9), extracted
# so tests can exercise them offline: test/envcheck.test.mjs. Sourced by
# bin/init-repo.sh (installer gate) and shipped to provisioned repos as
# bin/lib/envcheck.sh for the bin/afk.sh launcher preflight — the two entry
# points must apply the SAME rules:
#   - placeholder detection applies AFTER quote stripping and whitespace
#     trimming: `KEY="PASTE_…"` (or single-quoted / padded / quoted-empty /
#     whitespace-only) is rejected at the gate instead of reaching the API as
#     a literal key once quotes are stripped downstream;
#   - values are never echoed — only key NAMES and a classification token.
# Key names passed here are validated elsewhere as [A-Za-z_][A-Za-z0-9_]*,
# so they are safe inside the grep -E pattern below.

# normalize_env_value VALUE
#   Trims whitespace, strips ONE surrounding pair of matching double or
#   single quotes (only when both ends agree — an unbalanced quote is left
#   alone), then trims again. Prints the normalized value.
normalize_env_value() {
  local v="$1"
  v="${v#"${v%%[![:space:]]*}"}"   # ltrim
  v="${v%"${v##*[![:space:]]}"}"   # rtrim
  if [[ ${#v} -ge 2 ]]; then
    case "$v" in
      '"'*'"') v="${v#\"}"; v="${v%\"}" ;;
      "'"*"'") v="${v#\'}"; v="${v%\'}" ;;
    esac
  fi
  v="${v#"${v%%[![:space:]]*}"}"   # trim what the quotes were hiding
  v="${v%"${v##*[![:space:]]}"}"
  printf '%s' "$v"
}

# env_secret_problem FILE KEY
#   Classifies KEY's value in FILE (last `KEY=` line wins). Prints exactly
#   one token: "missing" (no line, empty, or empty after normalization),
#   "placeholder" (starts with PASTE_ after normalization), or "ok".
env_secret_problem() {
  local raw norm
  # The || true covers the no-matching-line case (older .env predating a
  # template key) — under pipefail it would otherwise kill the caller.
  raw="$(grep -E "^$2=" "$1" 2>/dev/null | tail -n 1 | cut -d= -f2- || true)"
  norm="$(normalize_env_value "$raw")"
  if [[ -z "$norm" ]]; then
    printf 'missing'
  elif [[ "$norm" == PASTE_* ]]; then
    printf 'placeholder'
  else
    printf 'ok'
  fi
}
