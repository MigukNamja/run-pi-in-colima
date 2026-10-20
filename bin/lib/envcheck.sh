# envcheck.sh — the key gate (issues #39 M8+M9, #56), extracted so tests can
# exercise them offline: test/envcheck.test.mjs. Sourced by bin/init-repo.sh
# (installer gate) and shipped to provisioned repos as bin/lib/envcheck.sh for
# the launcher preflights — bin/afk.sh today, bin/tui.sh joins in #57.
# One rule, three thin adapters: the classification, the canonical refusal and
# the env-var-reference parse live ONLY here, so the entry points cannot drift:
#   - placeholder detection applies AFTER quote stripping and whitespace
#     trimming: `KEY="PASTE_…"` (or single-quoted / padded / quoted-empty /
#     whitespace-only) is rejected at the gate instead of reaching the API as
#     a literal key once quotes are stripped downstream; an unbalanced quote
#     is left in the value verbatim by stripping, so any value still carrying
#     a quote character after normalization is its own refusal class (#112);
#   - the .env 0600 hygiene rule is module-owned too (#114): the installer
#     repairs (chmod 600 every run), the launchers surface env_warn_perms —
#     one wording, never fatal, never silent;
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
#   "placeholder" (starts with PASTE_ after normalization), "quoted" (still
#   carries a quote character after normalization — an unbalanced quote is
#   left in the value verbatim by quote stripping (#112) and would reach the
#   API as part of the key), or "ok".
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
  elif [[ "$norm" == *[\"\']* ]]; then
    printf 'quoted'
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

# env_warn_perms ENVFILE
#   The .env permission rule's launcher adapter (#114): warn on stderr iff
#   ENVFILE exists and is not mode 0600 — the rule's wording lives ONLY here,
#   so the two launchers cannot drift (the AFK launcher's inline stat check
#   is gone; the TUI launcher used to say nothing). The installer applies the
#   SAME rule by repair — chmod 600 every run (it owns the write-once file);
#   the launchers never edit .env, so they surface and never silence. Never
#   fatal: hygiene, not the key gate itself — a missing file is the key
#   gate's business (its classification says so), not this warning's.
env_warn_perms() {
  local mode
  mode="$(stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1" 2>/dev/null)" || return 0
  [[ "$mode" == 600 ]] || printf '%s\n' "WARNING: $1 is not 0600 — chmod 600 $1." >&2
}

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
    quoted)      env_die "$2 in $1 still carries a quote character after quote stripping — an unbalanced quote is left in the value verbatim and reaches the API as part of the key. Paste the real key after $2= unquoted, then re-run." ;;
    *)           env_die "key gate: unknown classification '$problem' for $2 in $1 — refusing." ;;
  esac
}

# env_require_provider_keys ENVFILE NAME...
#   The copied-providers key gate (#91): ALL of the providers' keys are
#   checked up front and refused in ONE message — one line per key plus the
#   file to edit — instead of dying on the first miss. Values are never
#   echoed; only key names. GH_TOKEN is deliberately NOT passed here: the
#   AFK slice's token keeps its own canonical env_require_key refusal
#   (byte-identical since #56 — the one name exempt from derivation).
#   --yes never bypasses this gate (spec: provisioning stops before any
#   provisioning step until every declared key is real).
env_require_provider_keys() {
  local envf="$1"; shift
  local k problem n=0 lines=""
  for k in "$@"; do
    problem="$(env_secret_problem "$envf" "$k")"
    case "$problem" in
      ok)          : ;;
      missing)     lines+="  $k is missing from $envf — paste the real key after $k= unquoted (0600, gitignored)."$'\n'; n=$((n+1)) ;;
      placeholder) lines+="  $k in $envf is a placeholder — replace it with the real key after $k= unquoted (quoted/padded placeholders like KEY=\"PASTE_…\" are caught too)."$'\n'; n=$((n+1)) ;;
      quoted)      lines+="  $k in $envf still carries a quote character after quote stripping (unbalanced quote) — paste the real key after $k= unquoted."$'\n'; n=$((n+1)) ;;
      *)           lines+="  key gate: unknown classification '$problem' for $k in $envf — refusing."$'\n'; n=$((n+1)) ;;
    esac
  done
  if [[ "$n" -eq 0 ]]; then
    return 0
  fi
  env_die "$n provider key(s) missing or placeholder in $envf — every key the copied providers declare must be real before provisioning continues:
$lines""edit $envf (0600, gitignored), paste one real key per line above, then re-run. The installer never writes .env."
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
