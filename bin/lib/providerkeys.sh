# providerkeys.sh — the single owner of what a models.json declares.
# (issue #90: parse owner; issue #91: copy-all semantics + loopback
# translation). Sourced by bin/init-repo.sh only — installer-side, never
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
  local tmp prov flag value ref norm canon_norm
  tmp="$(mktemp "${TMPDIR:-/tmp}/providerkeys.XXXXXX")" || return 3
  if ! PK_FILE="$file" PK_SEL="$*" node -e "$(cat <<'PKNODE_EOF'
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
for (const name of names) {
  const p = provs[name];
  if (!p || typeof p !== "object" || Array.isArray(p)) {
    // selected but not defined (or not an object): flag n, no value
    process.stdout.write(name + "\0n\0\0");
    continue;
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
PKNODE_EOF
)" > "$tmp"; then
    rm -f "$tmp"
    return 3
  fi
  while IFS= read -r -d '' prov && IFS= read -r -d '' flag && IFS= read -r -d '' value; do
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
  rm -f "$tmp"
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
