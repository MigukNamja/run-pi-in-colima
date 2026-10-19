# providerkeys.sh — the single owner of what a models.json declares.
# (issue #90: parse owner; issue #91: copy-all semantics + loopback
# translation; issue #92: model-reference resolution + the reference
# charset). Sourced by bin/init-repo.sh only — installer-side, never
# shipped into images or launchers.
#
# Design (docs/specs/provider-generic-scaffold.md): the installer reads the
# host's provider set VERBATIM — no allowlist, no greenpt precondition. One
# module owns the credential vocabulary so the gate, the env template and
# both launcher renders draw their names from one place.
#
# Pure: no installer state, no network, no refusals of its own — violations
# are data the caller renders. The JSON walk is node (required everywhere the
# installer runs; jq stays installer-only); classification stays in bash.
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
PK_KEYLESS_SENTINEL="no key required"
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
#                          (detail = the derived name; provider→key must
#                          stay injective)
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
pk_parse() {
  local file="$1"; shift
  PK_REQUIRED=""; PK_REQUIRED_LIST=""
  PK_KEYLESS=""; PK_NO_CREDENTIAL=""
  PK_VIOLATIONS=""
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
        # refusal, not a silent dedupe.
        PK_VIOLATIONS="${PK_VIOLATIONS}${prov}"$'\t'"duplicate_name"$'\t'"$ref"$'\n'
        ;;
      *)
        PK_REQUIRED="${PK_REQUIRED}${ref}
"
        PK_REQUIRED_LIST="${PK_REQUIRED_LIST:+$PK_REQUIRED_LIST }$ref"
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
