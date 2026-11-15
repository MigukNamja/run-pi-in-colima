env_agreement_wire() {
  local wiref
  wiref="$(mktemp "${TMPDIR:-/tmp}/envagree.XXXXXX")" || env_die "cannot create a temp file — refusing."
  if ! MODELS_FILE="$1" WIRE_OUT="$wiref" node -e '
    const fs = require("fs");
    let doc;
    try { doc = JSON.parse(fs.readFileSync(process.env.MODELS_FILE, "utf8")); }
    catch { process.stderr.write("envcheck: cannot parse " + process.env.MODELS_FILE + " as JSON\n"); process.exit(3); }
    const provs = doc && typeof doc === "object" && doc.providers
      && typeof doc.providers === "object" && !Array.isArray(doc.providers)
      ? doc.providers : null;
    if (!provs) { process.stderr.write("envcheck: no providers object in " + process.env.MODELS_FILE + "\n"); process.exit(3); }
    let out = "";
    for (const [name, p] of Object.entries(provs)) {
      const raw = p && typeof p === "object" && Object.prototype.hasOwnProperty.call(p, "apiKey")
        ? p.apiKey : undefined;
      out += name + "\0" + (raw === undefined ? "a" : typeof raw === "string" ? "s" : "o") + "\0"
        + (typeof raw === "string" ? raw : "") + "\0";
    }
    fs.writeFileSync(process.env.WIRE_OUT, out);
  '; then
    rm -f "$wiref"
    env_die "cannot read $1 as a providers file — run bin/init-repo.sh to re-provision, then re-run."
  fi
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
