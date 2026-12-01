source "${BASH_SOURCE[0]%/*}/die.sh"
source "${BASH_SOURCE[0]%/*}/providerdoc.sh"
source "${BASH_SOURCE[0]%/*}/store.sh"
source "${BASH_SOURCE[0]%/*}/value.sh"
env_agreement_wire() {
  local wiref rc=0 i kind
  wiref="$(mktemp "${TMPDIR:-/tmp}/envagree.XXXXXX")" || env_die "cannot create a temp file — refusing."
  providerdoc_load "$1" || rc=$?
  case "$rc" in
    0) ;;
    2) printf 'envcheck: cannot parse %s as JSON\n' "$1" >&2 ;;
    *) printf 'envcheck: no providers object in %s\n' "$1" >&2 ;;
  esac
  if [[ "$rc" -ne 0 ]]; then
    rm -f "$wiref"
    env_die "cannot read $1 as a providers file — run bin/init-repo.sh to re-provision, then re-run."
  fi
  for i in "${!PD_NAMES[@]}"; do
    kind="${PD_KINDS[$i]}"
    [[ "$kind" == "n" ]] && kind="a"
    printf '%s\0%s\0%s\0' "${PD_NAMES[$i]}" "$kind" "${PD_CREDS[$i]}" >> "$wiref"
  done
  printf '%s' "$wiref"
}

env_agreement_note_empty() { ENV_AGREE_EMPTIES+="${ENV_AGREE_EMPTIES:+, }$1"; }
env_agreement_note_command() { ENV_AGREE_COMMANDS+="${ENV_AGREE_COMMANDS:+, }$1"; }
env_agreement_note_literal() { ENV_AGREE_LITERALS+="${ENV_AGREE_LITERALS:+, }$1"; }
env_agreement_note_declared() { ENV_AGREE_DECLARED+="$1 "; }

env_agreement_classify_string() {
  local name="$1" raw="$2" refname
  if [[ "$raw" == "$ENV_KEYLESS_SENTINEL" ]]; then
    return 0
  fi
  if refname="$(env_var_ref_name "$raw")" && [[ -n "$refname" ]]; then
    env_agreement_note_declared "$refname"
    return 0
  fi
  if [[ -z "$raw" ]]; then
    env_agreement_note_empty "$name"    # the #113 class — pi rejects the whole file
    return 0
  fi
  if [[ "$raw" == '!'* ]]; then
    env_agreement_note_command "$name"   # would run per request inside the sandbox
    return 0
  fi
  env_agreement_note_literal "$name"     # literal key — never baked, never copied
}

env_agreement_classify() {
  ENV_AGREE_EMPTIES="" ENV_AGREE_COMMANDS="" ENV_AGREE_LITERALS="" ENV_AGREE_DECLARED=""
  local name flag raw
  while IFS= read -r -d '' name && IFS= read -r -d '' flag && IFS= read -r -d '' raw; do
    if [[ "$flag" == "o" ]]; then
      env_agreement_note_empty "$name"   # non-string — the empty_credential class (parse-owner parity)
    elif [[ "$flag" == "s" ]]; then
      env_agreement_classify_string "$name" "$raw"
    fi
  done < "$1"
}

env_agreement_refuse() {
  local env_key_dest
  env_key_dest="$(env_proxy_store_dir)/provider-keys.env"
  if [[ -n "$ENV_AGREE_EMPTIES" ]]; then
    env_die "$1 has an empty-string apiKey (provider(s): $ENV_AGREE_EMPTIES) — pi rejects the entire file at run start ('invalid_state — zero models'), so this launcher refuses it before any image build. Set \"apiKey\": \"\${<PROVIDER>_API_KEY}\" (the key value goes in ${env_key_dest}) or remove the field, then re-run."
  fi
  if [[ -n "$ENV_AGREE_COMMANDS" ]]; then
    env_die "$1 has a !command credential (provider(s): $ENV_AGREE_COMMANDS) — a command credential would run per request inside the sandbox, where no host secret belongs. Set \"apiKey\": \"\${<PROVIDER>_API_KEY}\" (the key value goes in ${env_key_dest}), then re-run."
  fi
  if [[ -n "$ENV_AGREE_LITERALS" ]]; then
    env_die "$1 has a provider credential that is neither an env-var reference nor the keyless sentinel (provider(s): $ENV_AGREE_LITERALS) — literal keys and !commands must never be baked or copied. Fix ~/.pi/agent/models.json (re-run bin/init-repo.sh), then re-run."
  fi
}

env_agreement_refs_agree() {
  local models="$1"; shift
  local declared_sorted expected
  declared_sorted="$(printf '%s' "$ENV_AGREE_DECLARED" | tr ' ' '\n' | sed '/^$/d' | sort | tr '\n' ' ')"
  declared_sorted="${declared_sorted% }"
  expected="$(printf '%s\n' "$@" | sort | tr '\n' ' ')"; expected="${expected% }"
  if [[ "$declared_sorted" != "$expected" ]]; then
    env_die "$models declares key refs [$declared_sorted] but this launcher was built for [$expected] — re-run bin/init-repo.sh (models.json, the guards and both launchers must agree)."
  fi
}

env_assert_key_agreement() {
  local models="$1"; shift
  local wiref
  command -v node >/dev/null 2>&1 \
    || env_die "node not found — the launcher cannot verify $models against the baked key names; install node (https://nodejs.org), then re-run."
  [[ -f "$models" ]] \
    || env_die "$models missing — run bin/init-repo.sh to provision (models.json, the guards and both launchers must agree), then re-run."
  wiref="$(env_agreement_wire "$models")"
  env_agreement_classify "$wiref"
  rm -f "$wiref"
  env_agreement_refuse "$models"
  env_agreement_refs_agree "$models" "$@"
}
