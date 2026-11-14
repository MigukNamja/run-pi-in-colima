
PROVIDERKEYS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=envcheck.sh
source "$PROVIDERKEYS_DIR/envcheck.sh"

PK_KEYLESS_SENTINEL="$ENV_KEYLESS_SENTINEL"
PK_BLESSED_LITERAL="ollama"

PK_KEY_DEST="$(env_proxy_store_dir)/provider-keys.env (bin/bootstrap-store.sh writes it; bin/migrate-proxy-stage1.sh migrates an old .sandcastle/.env)"

PK_REF_CHARSET='^[A-Za-z0-9._:@/-]+$'
PK_PROVIDER_NAME_CHARSET='^[A-Za-z0-9._:@-]+$'
PK_LEVEL_TAIL_RE='^(.*):(off|minimal|low|medium|high|xhigh|max)$'

pk_refusal_line() {
  local VK_PROV="$1" VK_KIND="$2" VK_DETAIL="$3" VK_OWNER="$4" VK_FIX
  VK_FIX="$(printf '%s' "$VK_PROV" | tr '[:lower:].-' '[:upper:]__')_API_KEY"
  case "$VK_KIND" in
    empty_credential)
      PK_REFUSAL_TEXT+="
  $VK_PROV: Your models.json $VK_PROV.apiKey is an empty string — pi rejects the entire file ('invalid_state — zero models').
    Refusing to continue: declare a credential or remove the field.
    Fix ~/.pi/agent/models.json to \"apiKey\": \"\${$VK_FIX}\" — the key value goes in ${PK_KEY_DEST}." ;;
    command_credential)
      PK_REFUSAL_TEXT+="
  $VK_PROV: Your models.json $VK_PROV.apiKey is a !command — that would run per request INSIDE the sandbox, where 1Password/Keychain agents and host paths do not exist.
    Refusing to continue: put the key in an env var and reference it.
    Fix ~/.pi/agent/models.json to \"apiKey\": \"\${$VK_FIX}\" — the key value goes in ${PK_KEY_DEST}." ;;
    blessed_literal)
      PK_REFUSAL_TEXT+="
  $VK_PROV: Your models.json $VK_PROV.apiKey is \"$VK_DETAIL\" — pi's documented dummy for local model servers, not a credential this scaffold can serve.
    Refusing to continue: declare a real env-var reference, e.g.:
      jq '.providers.$VK_PROV.apiKey = \"\${$VK_FIX}\"' ~/.pi/agent/models.json
    then put the key value in ${PK_KEY_DEST}." ;;
    gh_token_key)
      PK_REFUSAL_TEXT+="
  $VK_PROV: Your models.json $VK_PROV.apiKey references \${GH_TOKEN} — that is the AFK slice's GitHub token; it must never name a provider key.
    Refusing to continue: declare a provider key of its own.
    Fix ~/.pi/agent/models.json to \"apiKey\": \"\${$VK_FIX}\" — the key value goes in ${PK_KEY_DEST}." ;;
    noncanonical_name)
      PK_REFUSAL_TEXT+="
  $VK_PROV: Your models.json $VK_PROV.apiKey references \${$VK_DETAIL} — the name must be \${$VK_FIX} (derived from the provider name; case, '_', '-' and '.' are ignored).
    Refusing to continue: the derived key names are wired into the .env template, the no-inheritance guards and both launchers.
    The installer never rewrites models.json — fix the reference, then re-run." ;;
    duplicate_name)
      PK_REFUSAL_TEXT+="
  $VK_PROV: Your models.json providers $VK_OWNER and $VK_PROV derive the same key name \${$VK_DETAIL} — provider→key must stay injective.
    Refusing to continue: give each provider its own \${<PROVIDER>_API_KEY} reference, then re-run." ;;
    not_ref)
      PK_REFUSAL_TEXT+="
  $VK_PROV: Your models.json $VK_PROV.apiKey is NOT an env-var reference (got: <redacted non-ref value>).
    Refusing to continue: bake env-var references into images, never literal keys.
    Fix ~/.pi/agent/models.json to \"apiKey\": \"\${$VK_FIX}\" — the key value goes in ${PK_KEY_DEST}." ;;
    *)
      PK_REFUSAL_TEXT+="
  $VK_PROV: provider parse: unknown violation '$VK_KIND' — refusing to continue." ;;
  esac
}

pk_refusal_render() {
  PK_REFUSAL_TEXT=""
  local VK_PROV VK_KIND VK_DETAIL VK_OWNER
  while IFS=$'\t' read -r VK_PROV VK_KIND VK_DETAIL VK_OWNER; do
    [[ -n "$VK_PROV" ]] || continue
    pk_refusal_line "$VK_PROV" "$VK_KIND" "$VK_DETAIL" "$VK_OWNER"
  done <<< "$PK_VIOLATIONS"
}

pk_parse_violation() {
  PK_VIOLATIONS+="$1"$'\t'"$2"
  [[ -n "${3:-}" ]] && PK_VIOLATIONS+=$'\t'"$3"
  [[ -n "${4:-}" ]] && PK_VIOLATIONS+=$'\t'"$4"
  PK_VIOLATIONS+=$'\n'
}

pk_parse_wire() {
  PK_FILE="$1" PK_SEL="$2" PK_MODELS_WIRE="$3" node -e "$(cat <<'PKNODE_EOF'
const fs = require("fs");
let doc;
try {
  doc = JSON.parse(fs.readFileSync(process.env.PK_FILE, "utf8"));
} catch (e) {
  process.stderr.write("providerkeys: cannot parse " + process.env.PK_FILE + " as JSON\n");
  process.exit(3);
}
const provs = doc && typeof doc === "object" && doc.providers && typeof doc.providers === "object" && !Array.isArray(doc.providers)
  ? doc.providers : null;
if (!provs) {
  process.stderr.write("providerkeys: no providers object in " + process.env.PK_FILE + "\n");
  process.exit(3);
}
const sel = (process.env.PK_SEL || "").split(" ").filter(Boolean);
const names = sel.length ? sel : Object.keys(provs);
const mw = process.env.PK_MODELS_WIRE;
const models = [];
for (const name of names) {
  const p = provs[name];
  if (!p || typeof p !== "object" || Array.isArray(p)) {
    process.stdout.write(name + "\0n\0\0");
    continue;
  }
  if (Array.isArray(p.models)) {
    for (const m of p.models) {
      if (m && typeof m === "object" && typeof m.id === "string") models.push(name + "\t" + m.id + "\0");
    }
  }
  if (!("apiKey" in p) || p.apiKey === undefined) {
    process.stdout.write(name + "\0a\0\0");
    continue;
  }
  if (typeof p.apiKey !== "string") {
    process.stdout.write(name + "\0o\0\0");
    continue;
  }
  process.stdout.write(name + "\0y\0" + p.apiKey + "\0");
}
if (mw) fs.writeFileSync(mw, models.join(""));
PKNODE_EOF
)"
}

pk_parse_no_credential() {
  PK_NO_CREDENTIAL+="$1"$'\n'
  PK_NOTES+="provider '$1' declares NO credential — copied verbatim (no credential declared: either it needs no key, or you forgot to declare one; pi fails at request time if it needs auth)."$'\n'
}

pk_parse_credential() {
  local prov="$1" flag="$2" value="$3"
  if [[ "$flag" == "o" || -z "$value" ]]; then
    pk_parse_violation "$prov" empty_credential
    return
  fi
  if [[ "$value" == "!"* ]]; then
    pk_parse_violation "$prov" command_credential
    return
  fi
  if [[ "$value" == "$PK_KEYLESS_SENTINEL" ]]; then
    PK_KEYLESS+="$prov"$'\n'
    PK_NOTES+="provider '$prov' is keyless (sentinel \"no key required\") — copied verbatim; no key asked for it."$'\n'
    return
  fi
  if [[ "$value" == "$PK_BLESSED_LITERAL" ]]; then
    pk_parse_violation "$prov" blessed_literal "$PK_BLESSED_LITERAL"
    return
  fi
  pk_parse_ref "$prov" "$value"
}
pk_parse_accept_ref() {
  local prov="$1" ref="$2" dup_owner
  case " $PK_REQUIRED_LIST " in
    *" $ref "*)
      dup_owner="$(printf '%s\n' "$PK_KEY_OWNERS" | awk -F'\t' -v k="$ref" '$1 == k {print $2; exit}')"
      pk_parse_violation "$prov" duplicate_name "$ref" "$dup_owner"
      ;;
    *)
      PK_REQUIRED+="$ref"$'\n'
      PK_REQUIRED_LIST="${PK_REQUIRED_LIST:+$PK_REQUIRED_LIST }$ref"
      PK_KEY_OWNERS+="$ref"$'\t'"$prov"$'\n'
      ;;
  esac
}

pk_parse_ref() {
  local prov="$1" value="$2" ref norm canon_norm
  ref="$(env_var_ref_name "$value")" || ref=""
  if [[ -z "$ref" ]]; then
    pk_parse_violation "$prov" not_ref
    return
  fi
  if [[ "$ref" == "GH_TOKEN" ]]; then
    pk_parse_violation "$prov" gh_token_key "GH_TOKEN"
    return
  fi
  norm="$(printf '%s' "$ref" | tr -d '_.-' | tr '[:lower:]' '[:upper:]')"
  canon_norm="$(printf '%s' "$prov" | tr -d '_.-' | tr '[:lower:]' '[:upper:]')APIKEY"
  if [[ "$norm" != "$canon_norm" ]]; then
    pk_parse_violation "$prov" noncanonical_name "$ref"
    return
  fi
  pk_parse_accept_ref "$prov" "$ref"
}

pk_parse_record() {
  local prov="$1" flag="$2" value="$3"
  if [[ "$flag" != "n" ]] && ! [[ "$prov" =~ $PK_PROVIDER_NAME_CHARSET ]]; then
    pk_parse_violation "$prov" provider_name "$prov"
    return
  fi
  if [[ "$flag" == "n" ]]; then
    pk_parse_violation "$prov" absent_provider
    return
  fi
  if [[ "$flag" == "a" ]]; then
    pk_parse_no_credential "$prov"
    return
  fi
  pk_parse_credential "$prov" "$flag" "$value"
}

pk_parse_model_wire() {
  local mrec mprov mid
  while IFS= read -r -d '' mrec; do
    mprov="${mrec%%$'\t'*}"
    mid="${mrec#*$'\t'}"
    if ! [[ "$mid" =~ $PK_REF_CHARSET ]]; then
      pk_parse_violation "$mprov" model_id "$mid"
    fi
  done < "$1"
}

pk_parse() {
  local file="$1"; shift
  PK_REQUIRED=""; PK_REQUIRED_LIST=""
  PK_KEYLESS=""; PK_NO_CREDENTIAL=""
  PK_VIOLATIONS=""
  PK_REFUSAL_TEXT=""; PK_NOTES=""
  PK_KEY_OWNERS=""
  local tmp mwire prov flag value
  tmp="$(mktemp "${TMPDIR:-/tmp}/providerkeys.XXXXXX")" || return 3
  mwire="$(mktemp "${TMPDIR:-/tmp}/providerkeys-m.XXXXXX")" || { rm -f "$tmp"; return 3; }
  if ! pk_parse_wire "$file" "$*" "$mwire" > "$tmp"; then
    rm -f "$tmp" "$mwire"
    return 3
  fi
  while IFS= read -r -d '' prov && IFS= read -r -d '' flag && IFS= read -r -d '' value; do
    pk_parse_record "$prov" "$flag" "$value"
  done < "$tmp"
  pk_parse_model_wire "$mwire"
  pk_refusal_render
  rm -f "$tmp" "$mwire"
  return 0
}

pk_translate() {
  PK_TRANSLATED=""; PK_LINKLOCAL=""
  local file="$1" dest="$2" tmp wire bucket rec
  tmp="$(mktemp "${TMPDIR:-/tmp}/pktrans.XXXXXX")" || return 3
  wire="$(mktemp "${TMPDIR:-/tmp}/pktransw.XXXXXX")" || { rm -f "$tmp"; return 3; }
  if ! PK_FILE="$file" PK_WIRE="$wire" node -e '
    const fs = require("fs");
    let doc;
    try { doc = JSON.parse(fs.readFileSync(process.env.PK_FILE, "utf8")); }
    catch (e) { process.stderr.write("pk_translate: cannot read " + process.env.PK_FILE + "\n"); process.exit(3); }
    const provs = doc && doc.providers && typeof doc.providers === "object" && !Array.isArray(doc.providers) ? doc.providers : null;
    if (!provs) { process.stderr.write("pk_translate: no providers object in " + process.env.PK_FILE + "\n"); process.exit(3); }
    const translated = [], linklocal = [];
    for (const [name, p] of Object.entries(provs)) {
      const u0 = p && typeof p === "object" && typeof p.baseUrl === "string" ? p.baseUrl : "";
      if (!u0) continue;
      let u;
      try { u = new URL(u0); } catch (e) { continue; } // unparseable → verbatim
      const h = u.hostname; // lowercased; IPv6 keeps its brackets
      if (/^169\.254\./.test(h)) { linklocal.push(name + "\t" + u.host); continue; }
      const loop = h === "localhost" || h === "127.0.0.1" || h === "0.0.0.0" || h === "[::1]";
      if (!loop) continue;
      // Host-component-only splice: the "scheme://" prefix and everything
      // after the host (port, path, query) stay byte-identical; the port is
      // part of the authority and travels with the new host name.
      const scheme = u.protocol + "//";
      if (u0.startsWith(scheme) && u0.slice(scheme.length).startsWith(u.host)) {
        p.baseUrl = scheme + "host.docker.internal" + (u.port ? ":" + u.port : "") + u0.slice(scheme.length + u.host.length);
        translated.push(name);
      }
    }
    fs.writeFileSync(process.env.PK_WIRE,
      "PK_TRANSLATED\n" + translated.join("\n") + "\0" +
      "PK_LINKLOCAL\n" + linklocal.join("\n") + "\0");
    fs.writeFileSync(process.argv[1], JSON.stringify(doc, null, 2) + "\n");
  ' "$tmp"; then
    rm -f "$tmp" "$wire"
    return 3
  fi
  while IFS= read -r -d $'\0' chunk; do
    bucket="${chunk%%$'\n'*}"
    rec="${chunk#*$'\n'}"
    case "$bucket" in
      PK_TRANSLATED) PK_TRANSLATED="$rec" ;;
      PK_LINKLOCAL)  PK_LINKLOCAL="$rec" ;;
    esac
  done < "$wire"
  rm -f "$wire"
  mv "$tmp" "$dest" || { rm -f "$tmp"; return 3; }
  return 0
}

pk_model_providers_constrain() {
  local prov
  while IFS= read -r prov; do
    [[ -n "$prov" ]] || continue
    if ! [[ "$prov" =~ $PK_PROVIDER_NAME_CHARSET ]]; then
      PK_MODEL_ERR="provider name '$prov' contains '/' or is outside the provider-name character set (A-Z a-z 0-9 . _ : @ -) — a qualified reference cannot split unambiguously"
      return 1
    fi
  done <<< "$PK_MODEL_PROVIDERS"
}

pk_model_ref_resolve() {
  local model="$1"
  if [[ "$model" == */* ]] && printf '%s' "$PK_MODEL_PROVIDERS" | grep -qxF "${model%%/*}"; then
    pk_model_ref_qualified "$model"
    return
  fi
  pk_model_ref_bare "$model"
}

pk_model_ref() {
  PK_MODEL_REF=""; PK_MODEL_ERR=""
  local file="$1" model="$2"
  if [[ -z "$model" ]]; then
    PK_MODEL_ERR="the model reference is empty — pass --model <provider/id> (or a bare id unique to one copied provider)"
    return 1
  fi
  [[ -f "$file" ]] || { PK_MODEL_ERR="cannot read $file"; return 3; }
  pk_model_index "$file" || return 3
  pk_model_providers_constrain || return 1
  if ! [[ "$model" =~ $PK_REF_CHARSET ]]; then
    PK_MODEL_ERR="'$model' is not in the model-reference character set (allowed: A-Z a-z 0-9 . _ : @ / -)"
    return 1
  fi
  pk_model_ref_resolve "$model"
}

pk_model_index() {
  PK_MODEL_PROVIDERS=""; PK_MODEL_IDS=""
  local file="$1" tmp rec
  tmp="$(mktemp "${TMPDIR:-/tmp}/pkmodelidx.XXXXXX")" || return 3
  if ! PK_FILE="$file" node -e '
    const fs = require("fs");
    let doc;
    try { doc = JSON.parse(fs.readFileSync(process.env.PK_FILE, "utf8")); }
    catch (e) { process.stderr.write("pk_model_index: cannot parse " + process.env.PK_FILE + " as JSON\n"); process.exit(3); }
    const provs = doc && doc.providers && typeof doc.providers === "object" && !Array.isArray(doc.providers) ? doc.providers : null;
    if (!provs) { process.stderr.write("pk_model_index: no providers object in " + process.env.PK_FILE + "\n"); process.exit(3); }
    for (const name of Object.keys(provs)) {
      process.stdout.write("P\t" + name + "\0");
      const p = provs[name];
      if (!p || typeof p !== "object" || Array.isArray(p) || !Array.isArray(p.models)) continue;
      for (const m of p.models) {
        if (m && typeof m === "object" && typeof m.id === "string") process.stdout.write("M\t" + name + "\t" + m.id + "\0");
      }
    }
  ' > "$tmp"; then
    rm -f "$tmp"
    return 3
  fi
  while IFS= read -r -d '' rec; do
    case "${rec%%$'\t'*}" in
      P) PK_MODEL_PROVIDERS+="${rec#*$'\t'}"$'\n' ;;
      *) PK_MODEL_IDS+="${rec#*$'\t'}"$'\n' ;;
    esac
  done < "$tmp"
  rm -f "$tmp"
  return 0
}

pk_ids_of() { printf '%s' "$1" | awk -F'\t' -v p="$2" '$1 == p { print $2 }'; }

pk_providers_of() { printf '%s' "$1" | awk -F'\t' -v m="$2" '$2 == m { print $1 }'; }

pk_set_summary() {
  printf '%s' "$1" | awk -F'\t' '
    $1 != prev { if (prev != "") printf "; "; printf "%s: ", $1; prev = $1; n = 0 }
    { printf "%s%s", (n++ ? ", " : ""), $2 }
    END { printf "\n" }'
}

pk_level_tail_refusal() {
  local model="$1" level="$2" mode="$3" stem="${4:-}" prov="${5:-}"
  PK_MODEL_ERR="'$model' ends in ':$level' — a thinking level never comes from the model id; pass --thinking $level"
  case "$mode" in
    exists)    PK_MODEL_ERR+=" (the copied id '$stem' exists under provider '$prov')" ;;
    ambiguous) PK_MODEL_ERR+=" and qualify the id as provider/id (it is declared by more than one copied provider)" ;;
  esac
}

pk_model_ref_qualified() {
  local model="$1" prefix="${1%%/*}" rest="${1#*/}" tail_stem tail_level
  if pk_ids_of "$PK_MODEL_IDS" "$prefix" | grep -qxF "$rest"; then
    PK_MODEL_REF="$model"
    return 0
  fi
  if [[ "$rest" =~ $PK_LEVEL_TAIL_RE ]]; then
    tail_stem="${BASH_REMATCH[1]}"
    tail_level="${BASH_REMATCH[2]}"
    if pk_ids_of "$PK_MODEL_IDS" "$prefix" | grep -qxF "$tail_stem"; then
      pk_level_tail_refusal "$model" "$tail_level" exists "$tail_stem" "$prefix"
      return 1
    fi
  fi
  PK_MODEL_ERR="provider '$prefix' has no copied model id '$rest' — copied ids for '$prefix': $(pk_ids_of "$PK_MODEL_IDS" "$prefix" | awk '{ printf "%s%s", (n++ ? ", " : ""), $0 }')"
  return 1
}

pk_match_count() {
  local matches="$1"
  printf '%s' "$matches" | grep -c . || true
}

pk_model_tail_refusal() {
  local model="$1" stem="$2" lvl="$3" matches count
  matches="$(pk_providers_of "$PK_MODEL_IDS" "$stem" || true)"
  count="$(pk_match_count "$matches")"
  if [[ "$count" == "1" ]]; then
    pk_level_tail_refusal "$model" "$lvl" exists "$stem" "${matches%%$'\n'*}"
    return 0
  fi
  if [[ "$count" -gt 1 ]]; then
    pk_level_tail_refusal "$model" "$lvl" ambiguous
    return 0
  fi
  return 1
}

pk_model_ref_bare() {
  local model="$1" matches count
  matches="$(pk_providers_of "$PK_MODEL_IDS" "$model" || true)"
  count="$(pk_match_count "$matches")"
  if [[ "$count" == "1" ]]; then
    PK_MODEL_REF="${matches%%$'\n'*}/$model"
    return 0
  fi
  if [[ "$count" -gt 1 ]]; then
    PK_MODEL_ERR="'$model' is declared by more than one copied provider ($(printf '%s' "$matches" | paste -sd ' ' -)) — qualify the reference as provider/id"
    return 1
  fi
  if [[ "$model" =~ $PK_LEVEL_TAIL_RE ]]; then
    pk_model_tail_refusal "$model" "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" && return 1
  fi
  PK_MODEL_ERR="'$model' is not a copied model id — copied providers and ids: $(pk_set_summary "$PK_MODEL_IDS")"
  return 1
}

pk_provider_names() {
  PK_FILE="$1" node -e '
    const fs = require("fs");
    let doc;
    try { doc = JSON.parse(fs.readFileSync(process.env.PK_FILE, "utf8")); }
    catch (e) { process.stderr.write("pk_provider_names: cannot parse " + process.env.PK_FILE + "\n"); process.exit(3); }
    const provs = doc && doc.providers && typeof doc.providers === "object" && !Array.isArray(doc.providers) ? doc.providers : null;
    if (!provs) { process.stderr.write("pk_provider_names: no providers object in " + process.env.PK_FILE + "\n"); process.exit(3); }
    for (const name of Object.keys(provs)) process.stdout.write(name + "\n");
  '
}

pk_required_names() {
  ( pk_parse "$1" >/dev/null 2>&1 && printf '%s' "$PK_REQUIRED_LIST" ) 2>/dev/null || true
}

pk_prev_model_ref() {
  [[ -f "$1" ]] || return 0
  sed -n 's/^const MODEL_REF = "\(.*\)";$/\1/p' "$1" | head -n 1
  return 0
}

pk_stale_env() {
  PK_STALE_KEYS=""
  local envf="$1" req="$2" base="$3" bk base_req
  [[ -f "$envf" && -f "$base" ]] || return 0
  base_req="$(pk_required_names "$base")"
  [[ -n "$base_req" ]] || return 0
  for bk in $base_req; do
    case " $req " in
      *" $bk "*) ;;
      *)
        if grep -q "^$bk=" "$envf" 2>/dev/null; then
          PK_STALE_KEYS="${PK_STALE_KEYS}${bk}"$'\n'
        fi
        ;;
    esac
  done
  return 0
}

pk_report_set() {
  PK_REPORT_KIND="$1" PK_REPORT_TEXT="$2" PK_REPORT_WRITE="${3:-1}" PK_REPORT_CHANGED="${4:-0}"
}

pk_report_set_changed() {
  local old_names="$1" new_names="$2" oneline="$3" added removed
  added="$(comm -13 <(printf '%s\n' "$old_names" | sort) <(printf '%s\n' "$new_names" | sort) | paste -sd ' ' -)"
  removed="$(comm -23 <(printf '%s\n' "$old_names" | sort) <(printf '%s\n' "$new_names" | sort) | paste -sd ' ' -)"
  pk_report_set "set_changed" "models.json: provider set changed — added: ${added:-none}; removed: ${removed:-none} (now: $oneline)
a changed models.json takes effect on the next container launch — no image rebuild needed (config is mounted + copied at start, ADR-0007)" 1 1
}

pk_report_classify() {
  local old="$1" new="$2" old_names="$3" new_names="$4" oneline="$5" same_bytes=0 same_names=0
  if [[ -z "$old_names" ]]; then
    pk_report_set "first" "models.json: first copy-all run — $oneline copied verbatim from the host set (no baseline on disk)"
    return 0
  fi
  if cmp -s "$old" "$new"; then same_bytes=1; fi
  if [[ "$old_names" == "$new_names" ]]; then same_names=1; fi
  if [[ "$same_bytes" == "1" ]]; then
    pk_report_set "unchanged" "models.json: unchanged — provider set still $oneline (collapsed; nothing to do)" 0 0
    return 0
  fi
  if [[ "$same_names" == "1" ]]; then
    pk_report_set "content_changed" "models.json: provider set unchanged ($oneline) but content changed — takes effect on the next container launch; no image rebuild needed (config is mounted + copied at start, ADR-0007)" 1 1
    return 0
  fi
  pk_report_set_changed "$old_names" "$new_names" "$oneline"
}

pk_report() {
  PK_REPORT_KIND="" PK_REPORT_TEXT="" PK_REPORT_CHANGED=0; PK_REPORT_WRITE=1
  local old="$1" new="$2" old_names="" new_names="" oneline
  if [[ ! -f "$new" ]]; then
    PK_REPORT_TEXT="pk_report: $new does not exist"
    return 3
  fi
  new_names="$(pk_provider_names "$new")" || return 3
  oneline="$(printf '%s' "$new_names" | paste -sd ' ' -)"
  if [[ -n "$old" && -f "$old" ]]; then
    old_names="$(pk_provider_names "$old" 2>/dev/null)" || old_names=""
  fi
  pk_report_classify "$old" "$new" "$old_names" "$new_names" "$oneline"
}
