# providerkeys.sh — the single owner of what a models.json declares.
# (issue #90: parse owner; issue #91: copy-all semantics + loopback
# translation; issue #92: model-reference resolution + the reference
# charset; issue #93: the re-provisioning report — baseline reading,
# provider-set delta, stale-key classification). Sourced by
# bin/init-repo.sh only — installer-side, never shipped into images or
# launchers.
#
# Design (docs/specs/provider-generic-scaffold.md): the installer reads the
# host's provider set VERBATIM — no allowlist, no greenpt precondition. One
# module owns the credential vocabulary so the gate, the env template and
# both launcher renders draw their names from one place.
#
# Pure: no installer state, no network, no refusals of its own — violations
# are DATA the module itself renders (#125): pk_parse emits PK_REFUSAL_TEXT
# (complete per-kind blocks, wording written beside the classification) and
# PK_NOTES (soft lines). The caller prints — the header ("refusing to
# continue") and the info channel stay the caller's policy statement.
# The JSON walk is node (required everywhere the
# installer runs; jq stays installer-only); classification stays in bash.
#
# Call order is interface (the verdict's consumers run it exactly this way):
#   parse (host) → pk_model_ref → pk_translate → parse (the copy) → pk_report
# Status convention: pk_parse/pk_translate/pk_model_ref return 0 when they
# classified (violations travel as data), 3 when the input is unreadable or
# has no providers object; pk_model_ref's return-1-on-refusal stands.
#
# Caller interface after #125 (pk_parse's contract):
#   PK_REQUIRED_LIST  space-separated required env names (consumers:
#                     canonical_env_template, env_require_provider_keys,
#                     both launcher renders, pk_stale_env)
#   PK_REFUSAL_TEXT   complete rendered violation blocks, one per violating
#                     provider; empty ⇔ clean; never includes the die-header
#   PK_NOTES          rendered soft lines, one per keyless provider, one per
#                     no-credential provider; unstyled — the caller prints
#                     each via its own info channel (pk_report precedent)
#   (PK_REQUIRED, PK_KEYLESS, PK_NO_CREDENTIAL and the internal TSV
#   PK_VIOLATIONS remain set for the module's own helpers; the renderer is
#   the only consumer of the TSV.)
#
# Installer-side only (sourced by bin/init-repo.sh; not shipped to
# provisioned repos — the launchers receive rendered bytes and assert the
# three-way equality themselves, spec §4.3).

# The ref shape has exactly one owner: envcheck.sh. Reuse it — double-
# sourcing is harmless (idempotent definitions).
PROVIDERKEYS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=envcheck.sh
source "$PROVIDERKEYS_DIR/envcheck.sh"

# The keyless sentinel and pi's documented dummy literal (#91). The sentinel
# is copied verbatim and contributes nothing — no required key, no env
# example line, no launcher guard. The dummy is refused (its own class).
# The keyless sentinel constant's home is envcheck.sh (#126) — this alias
# keeps the parse owner's PK_ namespace intact while the literal exists
# exactly once (sourced above).
PK_KEYLESS_SENTINEL="$ENV_KEYLESS_SENTINEL"
PK_BLESSED_LITERAL="ollama"

# Model-reference vocabulary (spec §4.4, #92). The reference charset keeps
# ':' and '@' (a real model id '…GGUF:UD-Q4_K_M' is otherwise unnameable);
# provider names are the same class MINUS '/' — a qualified reference
# splits at a real provider name, so a slash-bearing name cannot prefix-
# match unambiguously. A trailing level-shaped tail is matched against
# pi's thinking levels only to choose the refusal message — the level
# itself always comes from --thinking, never from the id.
PK_REF_CHARSET='^[A-Za-z0-9._:@/-]+$'
PK_PROVIDER_NAME_CHARSET='^[A-Za-z0-9._:@-]+$'
PK_LEVEL_TAIL_RE='^(.*):(off|minimal|low|medium|high|xhigh|max)$'

# pk_parse MODELS_JSON_FILE [PROVIDER...]
#   Classifies every provider's apiKey and sets:
#     PK_REQUIRED       newline-separated env-var names the providers declare
#                       (canonical-validated, deduped, provider order)
#     PK_REQUIRED_LIST  the same names, space-separated
#     PK_REFUSAL_TEXT   the rendered verdict (#125): one block per violating
#                       provider, per-kind wording owned HERE; empty ⇔ clean;
#                       never includes the caller's die-header
#     PK_NOTES          soft lines (#125): one per keyless provider ("copied
#                       verbatim; no key asked for it"), one per
#                       no-credential provider ("no credential declared");
#                       unstyled, newline-separated — the caller prints each
#                       via its own info channel
#     PK_KEYLESS        providers whose apiKey is the keyless sentinel —
#                       copied verbatim, contribute nothing to required
#                       keys, env example or guards
#     PK_NO_CREDENTIAL  providers with NO apiKey field at all — soft (#91):
#                       copied verbatim, reported as "no credential declared"
#     PK_VIOLATIONS     newline records "provider<TAB>kind[<TAB>detail]":
#       empty_credential   apiKey: "" (or a non-string) — pi rejects the
#                          entire file
#       command_credential apiKey starts with "!" (would run per request
#                          inside the container; 1Password/Keychain agents
#                          and host paths do not exist there)
#       blessed_literal    pi's documented dummy ("ollama") — not a
#                          credential this scaffold can serve
#       gh_token_key       reference names ${GH_TOKEN} — the AFK slice's
#                          token, never a provider key
#       noncanonical_name  reference stem is not the derived
#                          <PROVIDER>_API_KEY family (detail = declared name)
#       duplicate_name     second provider deriving an already-derived name
#                          (detail = the derived name, field 4 = the FIRST
#                          provider that established it, #116; provider→key
#                          must stay injective)
#       not_ref            anything else (a literal key; never echoed)
#       provider_name      provider name contains '/' or is outside the
#                          provider-name character set (detail = the name;
#                          spec §4.4, #92)
#       model_id           a copied model id outside the model-reference
#                          character set (detail = the id; spec §4.4, #92)
#       absent_provider    a selected provider the file does not define
#   The canonical derivation is <UPPERCASE(provider)>_API_KEY; a declared
#   reference belongs to the family when it differs only by case, '_', '-'
#   or '.'. GH_TOKEN is deliberately NOT derivable — it is the AFK slice's
#   own token (spec: the one name exempt from derivation).
#   Returns 3 with a stderr note if the file is unreadable or has no
#   providers object. Buckets are always reset. Optional PROVIDER args
#   scope the walk (tests, self-host checks); with no args every provider
#   is classified — the copy-all rule (#91).
#   Node only emits raw (provider, flag, apiKey) triples, NUL-framed so any
#   value passes through byte-exact; the ref-shape classification stays in
#   bash, via env_var_ref_name — the shape rule keeps exactly one owner.
pk_refusal_render() {
  # Internal (#125): renders the PK_VIOLATIONS TSV into PK_REFUSAL_TEXT —
  # the ONE home of the per-kind wording. Values are never echoed — the
  # not_ref line says <redacted non-ref value>; the fix hints derive the
  # canonical name (<PROVIDER>_API_KEY) per provider. The die-header is NOT
  # part of the render: "refusing to continue" is the caller's policy.
  PK_REFUSAL_TEXT=""
  local VK_PROV VK_KIND VK_DETAIL VK_OWNER VK_FIX
  while IFS=$'\t' read -r VK_PROV VK_KIND VK_DETAIL VK_OWNER; do
    [[ -n "$VK_PROV" ]] || continue
    VK_FIX="$(printf '%s' "$VK_PROV" | tr '[:lower:].-' '[:upper:]__')_API_KEY"
    case "$VK_KIND" in
      empty_credential)
        PK_REFUSAL_TEXT+="
  $VK_PROV: Your models.json $VK_PROV.apiKey is an empty string — pi rejects the entire file ('invalid_state — zero models').
    Refusing to continue: declare a credential or remove the field.
    Fix ~/.pi/agent/models.json to \"apiKey\": \"\${$VK_FIX}\" — the key value goes in .sandcastle/.env." ;;
      command_credential)
        PK_REFUSAL_TEXT+="
  $VK_PROV: Your models.json $VK_PROV.apiKey is a !command — that would run per request INSIDE the sandbox, where 1Password/Keychain agents and host paths do not exist.
    Refusing to continue: put the key in an env var and reference it.
    Fix ~/.pi/agent/models.json to \"apiKey\": \"\${$VK_FIX}\" — the key value goes in .sandcastle/.env." ;;
      blessed_literal)
        PK_REFUSAL_TEXT+="
  $VK_PROV: Your models.json $VK_PROV.apiKey is \"$VK_DETAIL\" — pi's documented dummy for local model servers, not a credential this scaffold can serve.
    Refusing to continue: declare a real env-var reference, e.g.:
      jq '.providers.$VK_PROV.apiKey = \"\${$VK_FIX}\"' ~/.pi/agent/models.json
    then put the key value in .sandcastle/.env." ;;
      gh_token_key)
        PK_REFUSAL_TEXT+="
  $VK_PROV: Your models.json $VK_PROV.apiKey references \${GH_TOKEN} — that is the AFK slice's GitHub token; it must never name a provider key.
    Refusing to continue: declare a provider key of its own.
    Fix ~/.pi/agent/models.json to \"apiKey\": \"\${$VK_FIX}\" — the key value goes in .sandcastle/.env." ;;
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
    Fix ~/.pi/agent/models.json to \"apiKey\": \"\${$VK_FIX}\" — the key value goes in .sandcastle/.env." ;;
      *)
        PK_REFUSAL_TEXT+="
  $VK_PROV: provider parse: unknown violation '$VK_KIND' — refusing to continue." ;;
    esac
  done <<< "$PK_VIOLATIONS"
}

pk_parse() {
  local file="$1"; shift
  PK_REQUIRED=""; PK_REQUIRED_LIST=""
  PK_KEYLESS=""; PK_NO_CREDENTIAL=""
  PK_VIOLATIONS=""
  PK_REFUSAL_TEXT=""; PK_NOTES="" # the rendered verdict + soft lines (#125)
  PK_KEY_OWNERS="" # ref<TAB>first-owner records (#116): names a collision's both providers
  local tmp mwire prov flag value ref norm canon_norm mrec mid
  tmp="$(mktemp "${TMPDIR:-/tmp}/providerkeys.XXXXXX")" || return 3
  mwire="$(mktemp "${TMPDIR:-/tmp}/providerkeys-m.XXXXXX")" || { rm -f "$tmp"; return 3; }
  if ! PK_FILE="$file" PK_SEL="$*" PK_MODELS_WIRE="$mwire" node -e "$(cat <<'PKNODE_EOF'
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
// Model ids travel on their own wire (#92): raw (provider, id) pairs,
// NUL-framed — the charset classification stays in bash.
const mw = process.env.PK_MODELS_WIRE;
const models = [];
for (const name of names) {
  const p = provs[name];
  if (!p || typeof p !== "object" || Array.isArray(p)) {
    // selected but not defined (or not an object): flag n, no value
    process.stdout.write(name + "\0n\0\0");
    continue;
  }
  if (Array.isArray(p.models)) {
    for (const m of p.models) {
      if (m && typeof m === "object" && typeof m.id === "string") models.push(name + "\t" + m.id + "\0");
    }
  }
  if (!("apiKey" in p) || p.apiKey === undefined) {
    // no credential declared (#91): flag a — soft, reported not refused
    process.stdout.write(name + "\0a\0\0");
    continue;
  }
  if (typeof p.apiKey !== "string") {
    // present but not a string (number, null, object): flag o
    process.stdout.write(name + "\0o\0\0");
    continue;
  }
  process.stdout.write(name + "\0y\0" + p.apiKey + "\0");
}
if (mw) fs.writeFileSync(mw, models.join(""));
PKNODE_EOF
)" > "$tmp"; then
    rm -f "$tmp" "$mwire"
    return 3
  fi
  while IFS= read -r -d '' prov && IFS= read -r -d '' flag && IFS= read -r -d '' value; do
    # Provider-name charset (spec §4.4, #92): the same class minus '/'. A
    # slash-bearing name cannot prefix-match a qualified reference
    # unambiguously (measured: pi lists it but answers Model "a/b/m1" not found).
    if [[ "$flag" != "n" ]] && ! [[ "$prov" =~ $PK_PROVIDER_NAME_CHARSET ]]; then
      PK_VIOLATIONS="${PK_VIOLATIONS}${prov}"$'\t'"provider_name"$'\t'"$prov"$'\n'
      continue
    fi
    if [[ "$flag" == "n" ]]; then
      PK_VIOLATIONS="${PK_VIOLATIONS}${prov}"$'\t'"absent_provider"$'\n'
      continue
    fi
    if [[ "$flag" == "a" ]]; then
      PK_NO_CREDENTIAL="${PK_NO_CREDENTIAL}${prov}"$'\n'
      PK_NOTES+="provider '$prov' declares NO credential — copied verbatim (no credential declared: either it needs no key, or you forgot to declare one; pi fails at request time if it needs auth)."$'\n'
      continue
    fi
    if [[ "$flag" == "o" || -z "$value" ]]; then
      PK_VIOLATIONS="${PK_VIOLATIONS}${prov}"$'\t'"empty_credential"$'\n'
      continue
    fi
    if [[ "$value" == "!"* ]]; then
      PK_VIOLATIONS="${PK_VIOLATIONS}${prov}"$'\t'"command_credential"$'\n'
      continue
    fi
    if [[ "$value" == "$PK_KEYLESS_SENTINEL" ]]; then
      PK_KEYLESS="${PK_KEYLESS}${prov}"$'\n'
      PK_NOTES+="provider '$prov' is keyless (sentinel \"no key required\") — copied verbatim; no key asked for it."$'\n'
      continue
    fi
    if [[ "$value" == "$PK_BLESSED_LITERAL" ]]; then
      PK_VIOLATIONS="${PK_VIOLATIONS}${prov}"$'\t'"blessed_literal"$'\t'"$PK_BLESSED_LITERAL"$'\n'
      continue
    fi
    ref="$(env_var_ref_name "$value")" || ref=""
    if [[ -z "$ref" ]]; then
      PK_VIOLATIONS="${PK_VIOLATIONS}${prov}"$'\t'"not_ref"$'\n'
      continue
    fi
    if [[ "$ref" == "GH_TOKEN" ]]; then
      PK_VIOLATIONS="${PK_VIOLATIONS}${prov}"$'\t'"gh_token_key"$'\t'"GH_TOKEN"$'\n'
      continue
    fi
    # Canonical derivation (#91): the reference must be in the derived
    # <UPPERCASE(provider)>_API_KEY family — equivalence on stems stripped
    # of '_', '-' and '.' and uppercased (REDPT_API_KEY == GreenPT_API_KEY).
    norm="$(printf '%s' "$ref" | tr -d '_.-' | tr '[:lower:]' '[:upper:]')"
    canon_norm="$(printf '%s' "$prov" | tr -d '_.-' | tr '[:lower:]' '[:upper:]')APIKEY"
    if [[ "$norm" != "$canon_norm" ]]; then
      PK_VIOLATIONS="${PK_VIOLATIONS}${prov}"$'\t'"noncanonical_name"$'\t'"$ref"$'\n'
      continue
    fi
    case " $PK_REQUIRED_LIST " in
      *" $ref "*)
        # Injectivity (#91): a second provider deriving the same name is a
        # refusal, not a silent dedupe. The record carries the FIRST
        # provider that established the name (#116) — the renderer names
        # both providers and keeps the shared name labeled as a key name.
        local dup_owner=""
        dup_owner="$(printf '%s\n' "$PK_KEY_OWNERS" | awk -F'\t' -v k="$ref" '$1 == k {print $2; exit}')"
        PK_VIOLATIONS="${PK_VIOLATIONS}${prov}"$'\t'"duplicate_name"$'\t'"$ref"$'\t'"$dup_owner"$'\n'
        ;;
      *)
        PK_REQUIRED="${PK_REQUIRED}${ref}
"
        PK_REQUIRED_LIST="${PK_REQUIRED_LIST:+$PK_REQUIRED_LIST }$ref"
        PK_KEY_OWNERS="${PK_KEY_OWNERS}${ref}"$'\t'"${prov}"$'\n'
        ;;
    esac
  done < "$tmp"
  # Copied model ids are held to the model-reference character set (spec
  # §4.4, #92): an id outside it can never be named by a qualified
  # provider/id reference, so the repo is refused, naming provider and id.
  while IFS= read -r -d '' mrec; do
    mprov="${mrec%%$'\t'*}"
    mid="${mrec#*$'\t'}"
    if ! [[ "$mid" =~ $PK_REF_CHARSET ]]; then
      PK_VIOLATIONS="${PK_VIOLATIONS}${mprov}"$'\t'"model_id"$'\t'"$mid"$'\n'
    fi
  done < "$mwire"
  pk_refusal_render # the verdict's wording lives HERE (#125) — one render, beside the classification
  rm -f "$tmp" "$mwire"
  return 0
}

# pk_translate MODELS_JSON_FILE DEST_FILE
#   Copy-all's ONE permitted edit (#91): a provider whose baseUrl host is
#   loopback (localhost, 127.0.0.0/8, 0.0.0.0, [::1]) gets ONLY its host
#   component rewritten to host.docker.internal — scheme, port and path
#   preserved; everything else passes through (the document is re-serialized;
#   the installer re-picks {providers} right after, as it always has).
#   Sets PK_TRANSLATED (newline-separated provider names translated) and
#   PK_LINKLOCAL ("provider<TAB>host:port" records whose link-local address
#   169.254.0.0/16 cannot be translated — warn and continue, never refuse).
#   Returns 3 on unreadable/invalid input. Pure string classification —
#   the installer never dials a provider (spec: no network probes).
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
      const loop = h === "localhost" || /^127\./.test(h) || h === "0.0.0.0" || h === "[::1]";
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

# pk_model_ref MODELS_JSON_FILE MODEL
#   Resolve a model reference to its qualified provider/id form against the
#   copied set — computed ONCE at install time (spec §4.4, #92); the
#   launchers bake the result and never compute a prefix at run time. pi
#   will not catch a bad reference (measured: it warns "Using custom model
#   id" and sends the request anyway), so this validation is the only
#   guard.
#   Sets PK_MODEL_REF ("provider/id", exactly) on success and returns 0.
#   On refusal sets PK_MODEL_ERR (one line, naming the copied providers
#   and ids where relevant) and returns 1. Returns 3 with a stderr note
#   when the file is unreadable or has no providers object. Buckets are
#   always reset.
#   Rules (spec §4.4):
#     - the whole reference must match PK_REF_CHARSET (':' and '@' kept);
#     - a prefix counts as a provider ONLY when a provider by that name
#       exists, and the split happens at the FIRST slash — so a provider's
#       own slash-bearing id survives (tensorx/deepseek/deepseek-v4.1-…);
#     - the remainder must be an EXACT copied id of that provider (pi
#       strips a trailing ":<level>" only when the id does not exist
#       exactly, so a level-shaped tail is refused unless it is itself a
#       copied id; the level always comes from --thinking);
#     - a bare id resolves when exactly ONE copied provider declares it;
#       ambiguous or missing references are refused, naming the set.
#   Node emits raw records ("P<TAB>name" per provider, "M<TAB>name<TAB>id"
#   per copied id, NUL-framed); every classification stays in bash.
pk_model_ref() {
  PK_MODEL_REF=""; PK_MODEL_ERR=""
  local file="$1" model="$2"
  if [[ -z "$model" ]]; then
    PK_MODEL_ERR="the model reference is empty — pass --model <provider/id> (or a bare id unique to one copied provider)"
    return 1
  fi
  [[ -f "$file" ]] || { PK_MODEL_ERR="cannot read $file"; return 3; }
  local tmp rec kind prov id
  tmp="$(mktemp "${TMPDIR:-/tmp}/pkmodelref.XXXXXX")" || return 3
  if ! PK_FILE="$file" node -e '
    const fs = require("fs");
    let doc;
    try { doc = JSON.parse(fs.readFileSync(process.env.PK_FILE, "utf8")); }
    catch (e) { process.stderr.write("pk_model_ref: cannot parse " + process.env.PK_FILE + " as JSON\n"); process.exit(3); }
    const provs = doc && doc.providers && typeof doc.providers === "object" && !Array.isArray(doc.providers) ? doc.providers : null;
    if (!provs) { process.stderr.write("pk_model_ref: no providers object in " + process.env.PK_FILE + "\n"); process.exit(3); }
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
  local provs="" ids=""
  while IFS= read -r -d '' rec; do
    kind="${rec%%$'\t'*}"
    if [[ "$kind" == "P" ]]; then
      provs="${provs}${rec#*$'\t'}"$'\n'
    else
      ids="${ids}${rec#*$'\t'}"$'\n'
    fi
  done < "$tmp"
  rm -f "$tmp"
  # Direct-call defense: a slash-bearing provider name would make the
  # prefix split ambiguous (the installer refuses it via pk_parse first).
  while IFS= read -r prov; do
    [[ -n "$prov" ]] || continue
    if ! [[ "$prov" =~ $PK_PROVIDER_NAME_CHARSET ]]; then
      PK_MODEL_ERR="provider name '$prov' contains '/' or is outside the provider-name character set (A-Z a-z 0-9 . _ : @ -) — a qualified reference cannot split unambiguously"
      return 1
    fi
  done <<< "$provs"
  # 1. The whole reference is held to the model-reference character set.
  if ! [[ "$model" =~ $PK_REF_CHARSET ]]; then
    PK_MODEL_ERR="'$model' is not in the model-reference character set (allowed: A-Z a-z 0-9 . _ : @ / -)"
    return 1
  fi
  ids_of() { printf '%s' "$ids" | awk -F'\t' -v p="$1" '$1 == p { print $2 }'; }
  providers_of() { printf '%s' "$ids" | awk -F'\t' -v m="$1" '$2 == m { print $1 }'; }
  set_summary() {
    printf '%s' "$ids" | awk -F'\t' '
      $1 != prev { if (prev != "") printf "; "; printf "%s: ", $1; prev = $1; n = 0 }
      { printf "%s%s", (n++ ? ", " : ""), $2 }
      END { printf "\n" }'
  }
  # 2. Qualified path: split at the FIRST slash, only where a real
  # provider name matches; the remainder must be an exact copied id.
  if [[ "$model" == */* ]]; then
    local prefix="${model%%/*}" rest="${model#*/}"
    if printf '%s' "$provs" | grep -qxF "$prefix"; then
      if ids_of "$prefix" | grep -qxF "$rest"; then
        PK_MODEL_REF="$model"
        return 0
      fi
      local tail_stem="" tail_level=""
      if [[ "$rest" =~ $PK_LEVEL_TAIL_RE ]]; then
        tail_stem="${BASH_REMATCH[1]}"; tail_level="${BASH_REMATCH[2]}"
        if ids_of "$prefix" | grep -qxF "$tail_stem"; then
          PK_MODEL_ERR="'$model' ends in ':$tail_level' — a thinking level never comes from the model id; pass --thinking $tail_level (the copied id '$tail_stem' exists under provider '$prefix')"
          return 1
        fi
      fi
      PK_MODEL_ERR="provider '$prefix' has no copied model id '$rest' — copied ids for '$prefix': $(ids_of "$prefix" | awk '{ printf "%s%s", (n++ ? ", " : ""), $0 }')"
      return 1
    fi
  fi
  # 3. Bare path: the id must be declared by exactly ONE copied provider.
  local matches count
  matches="$(providers_of "$model" || true)"
  count="$(printf '%s' "$matches" | grep -c . || true)"
  if [[ "$count" == "1" ]]; then
    PK_MODEL_REF="${matches%%$'\n'*}/$model"
    return 0
  fi
  if [[ "$count" -gt 1 ]]; then
    PK_MODEL_ERR="'$model' is declared by more than one copied provider ($(printf '%s' "$matches" | paste -sd ' ' -)) — qualify the reference as provider/id"
    return 1
  fi
  # 4. A level-shaped tail on a bare reference is refused with the
  # --thinking remedy (exact copied ids were already accepted above).
  if [[ "$model" =~ $PK_LEVEL_TAIL_RE ]]; then
    local stem="${BASH_REMATCH[1]}" lvl="${BASH_REMATCH[2]}"
    matches="$(providers_of "$stem" || true)"
    count="$(printf '%s' "$matches" | grep -c . || true)"
    if [[ "$count" == "1" ]]; then
      PK_MODEL_ERR="'$model' ends in ':$lvl' — a thinking level never comes from the model id; pass --thinking $lvl (the copied id '$stem' exists under provider '${matches%%$'\n'*}')"
      return 1
    fi
    if [[ "$count" -gt 1 ]]; then
      PK_MODEL_ERR="'$model' ends in ':$lvl' — a thinking level never comes from the model id; pass --thinking $lvl and qualify the id as provider/id (it is declared by more than one copied provider)"
      return 1
    fi
  fi
  PK_MODEL_ERR="'$model' is not a copied model id — copied providers and ids: $(set_summary)"
  return 1
}

# pk_provider_names MODELS_JSON_FILE
#   Print the provider names, one per line, file order. Returns 3 with a
#   stderr note when the file is unreadable or has no providers object.
#   (Read-only helper for the re-provisioning report, #93.)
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

# pk_required_names MODELS_JSON_FILE
#   The required env-var names a models.json declares — the same
#   classification pk_parse performs, run in a SUBSHELL so the caller's
#   own parse buckets are untouched (the installer parses the host file
#   once; the baseline must not clobber it). Space-separated; empty when
#   the file is unreadable, invalid or declares nothing (a hand-copied
#   baseline is valid; an odd one is simply best-effort). (#93)
pk_required_names() {
  ( pk_parse "$1" >/dev/null 2>&1 && printf '%s' "$PK_REQUIRED_LIST" ) 2>/dev/null || true
}

# pk_prev_model_ref TUI_MTS_FILE
#   The qualified model reference a previous provisioning baked into the
#   TUI launcher source (the `const MODEL_REF = "...";` line the template
#   renders). Empty output when the file is absent or carries no such
#   line (pre-#92 repos, hand-edited files) — callers treat that as "no
#   previous binding". (#93: the removed-provider guard)
pk_prev_model_ref() {
  [[ -f "$1" ]] || return 0
  sed -n 's/^const MODEL_REF = "\(.*\)";$/\1/p' "$1" | head -n 1
  return 0
}

# pk_stale_env ENV_FILE REQUIRED_LIST BASELINE_FILE
#   Keys the BASELINE models.json required that REQUIRED_LIST (the
#   current copied set) no longer does AND that are present in ENV_FILE —
#   the stale-key report (#93). Sets PK_STALE_KEYS (newline-separated,
#   empty when nothing is stale). Key NAMES only — the env file's values
#   are never read and the file is never written to (write-once,
#   user-pasted). Best-effort: an unreadable baseline or env file yields
#   an empty result, never an error. GH_TOKEN can never be stale (the
#   baseline never required it — spec-exempt from derivation).
pk_stale_env() {
  PK_STALE_KEYS=""
  local envf="$1" req="$2" base="$3" bk base_req
  [[ -f "$envf" && -f "$base" ]] || return 0
  base_req="$(pk_required_names "$base")"
  [[ -n "$base_req" ]] || return 0
  for bk in $base_req; do
    case " $req " in
      *" $bk "*) ;; # still required — the env gate reports it if missing
      *)
        if grep -q "^$bk=" "$envf" 2>/dev/null; then
          PK_STALE_KEYS="${PK_STALE_KEYS}${bk}"$'\n'
        fi
        ;;
    esac
  done
  return 0
}

# pk_report OLD_FILE NEW_FILE
#   The re-provisioning report (#93): what happened to the provider set
#   between the baseline models.json (OLD_FILE — what the previous run
#   left on disk, read just before it is rewritten; a hand-copied file is
#   a valid baseline) and the freshly translated copy (NEW_FILE). Always
#   produces a report; collapses to one line when nothing changed. Sets:
#     PK_REPORT_KIND     first | unchanged | content_changed | set_changed
#     PK_REPORT_TEXT     the report lines (newline-separated, unstyled —
#                        the caller prints each via its own info channel)
#     PK_REPORT_CHANGED  1 when models.json content changes (config is
#                        mounted + copied at container start — a change takes
#                        effect on the next launch, ADR-0007), 0 otherwise
#     PK_REPORT_WRITE    1 when the pending copy must REPLACE the file on
#                        disk (first, content_changed, set_changed — a
#                        first run has no baseline to preserve, so the
#                        generated copy is the only copy), 0 for unchanged
#                        (the baseline is already byte-identical; discard).
#                        Deliberately a separate verdict from
#                        PK_REPORT_CHANGED (#96): "the provider set changed"
#                        and "the file must be written" are
#                        different questions, and a first run answers yes
#                        to one and no to the other.
#   Lines:
#     first:           "models.json: first copy-all run — <names> copied
#                       verbatim from the host set (no baseline on disk)"
#     unchanged:       "models.json: unchanged — provider set still
#                       <names> (collapsed; nothing to do)"
#     content_changed: "models.json: provider set unchanged (<names>) but
#                       content changed — takes effect on the next container
#                       launch; no image rebuild needed (config is mounted +
#                       copied at start, ADR-0007)"
#     set_changed:     "models.json: provider set changed — added: <…>;
#                       removed: <…> (now: <names>)" plus the consequence
#                       line above.
#   Returns 3 when NEW_FILE is missing (caller bug) — OLD_FILE may be
#   absent (first run). Pure: both inputs are read, neither is written.
pk_report() {
  # PK_REPORT_WRITE defaults to 1: `unchanged` is the only kind whose
  # pending copy carries nothing new (#96).
  PK_REPORT_KIND=""; PK_REPORT_TEXT=""; PK_REPORT_CHANGED=0; PK_REPORT_WRITE=1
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
  if [[ -z "$old_names" ]]; then
    PK_REPORT_KIND="first"
    PK_REPORT_TEXT="models.json: first copy-all run — $oneline copied verbatim from the host set (no baseline on disk)"
    return 0
  fi
  local same_bytes=0 same_names=0
  if cmp -s "$old" "$new"; then same_bytes=1; fi
  if [[ "$old_names" == "$new_names" ]]; then same_names=1; fi
  if [[ "$same_bytes" == "1" ]]; then
    PK_REPORT_KIND="unchanged"
    PK_REPORT_WRITE=0
    PK_REPORT_TEXT="models.json: unchanged — provider set still $oneline (collapsed; nothing to do)"
    return 0
  fi
  PK_REPORT_CHANGED=1
  if [[ "$same_names" == "1" ]]; then
    PK_REPORT_KIND="content_changed"
    PK_REPORT_TEXT="models.json: provider set unchanged ($oneline) but content changed — takes effect on the next container launch; no image rebuild needed (config is mounted + copied at start, ADR-0007)"
    return 0
  fi
  local added removed
  added="$(comm -13 <(printf '%s\n' "$old_names" | sort) <(printf '%s\n' "$new_names" | sort) | paste -sd ' ' -)"
  removed="$(comm -23 <(printf '%s\n' "$old_names" | sort) <(printf '%s\n' "$new_names" | sort) | paste -sd ' ' -)"
  PK_REPORT_KIND="set_changed"
  PK_REPORT_TEXT="models.json: provider set changed — added: ${added:-none}; removed: ${removed:-none} (now: $oneline)
a changed models.json takes effect on the next container launch — no image rebuild needed (config is mounted + copied at start, ADR-0007)"
  return 0
}
