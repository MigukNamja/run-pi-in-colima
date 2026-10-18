# envcheck.sh — the key gate (issues #39 M8+M9, #56), extracted so tests can
# exercise them offline: test/envcheck.test.mjs. Sourced by bin/init-repo.sh
# (installer gate) and shipped to provisioned repos as bin/lib/envcheck.sh for
# the launcher preflights — bin/afk.sh today, bin/tui.sh joins in #57.
# One rule, three thin adapters: the classification, the canonical refusal and
# the env-var-reference parse live ONLY here, so the entry points cannot drift:
#   - placeholder detection applies AFTER quote stripping and whitespace
#     trimming: `KEY="PASTE_…"` (or single-quoted / padded / quoted-empty /
#     whitespace-only) is rejected at the gate instead of reaching the API as
#     a literal key once quotes are stripped downstream;
#   - env_require_key dies on any classification problem with the single
#     canonical message — key name, reason, fix. Values are never echoed —
#     only key NAMES and a classification token;
#   - env_var_ref_name prints the referenced variable name iff the value is a
#     "$VAR"/"${VAR}" reference, else fails (shared by the installer's models
#     check and the AFK launcher's baked-models check, #39 M9).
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

# env_die MESSAGE
#   The key gate's own refusal renderer: plain "ERROR: " prefix on stderr,
#   exit 1. Deliberately NOT the host's die(): the refusal must be
#   byte-identical in every sourcing context (installer gate, AFK launcher,
#   interactive launcher), so the module owns the rendering and neither
#   overrides a host die() nor defers to one.
env_die() { printf '%s\n' "ERROR: $*" >&2; exit 1; }

# env_require_key ENVF KEY
#   The key gate's classify-and-refuse front door (issue #56): classify KEY's
#   value in ENVF via env_secret_problem; on any classification problem die
#   with the single canonical message — it names the key, states the reason
#   and states the fix, and never echoes the value. Returns 0 (silently) iff
#   the key is ok. The wording exists only here; the adapters stay thin.
env_require_key() {
  local problem
  problem="$(env_secret_problem "$1" "$2")"
  case "$problem" in
    ok)          return 0 ;;
    missing)     env_die "$2 is missing from $1 — edit $1 (0600, gitignored) and paste the real key after $2= unquoted (quoted/padded placeholders like KEY=\"PASTE_…\" are caught too), then re-run." ;;
    placeholder) env_die "$2 in $1 is a placeholder — replace it with the real key after $2= unquoted (quoted/padded placeholders like KEY=\"PASTE_…\" are caught too), then re-run." ;;
    *)           env_die "key gate: unknown classification '$problem' for $2 in $1 — refusing." ;;
  esac
}

# env_var_ref_name VALUE
#   Prints the referenced variable's name iff VALUE is an env-var reference
#   ("$VAR" or "${VAR}", name = [A-Za-z_][A-Za-z0-9_]*); fails (status 1, no
#   output) for everything else — literal keys, bare names, "${}", "".
#   Same shape + extraction as the regex+sed pair it replaces (the installer's
#   models check + the AFK launcher's baked-models check, #39 M9) — the
#   optional braces are lax exactly as before, so every existing verdict
#   holds: "${VAR" and "$VAR}" still yield VAR.
env_var_ref_name() {
  local v="$1" re
  # bash 3.2-safe: keep the regex in a variable (unquoted expansions in
  # [[ =~ ]] are not split).
  re='^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$'
  [[ "$v" =~ $re ]] || return 1
  printf '%s' "$v" | sed -E 's/^\$\{?([A-Za-z_][A-Za-z0-9_]*).*/\1/'
}
