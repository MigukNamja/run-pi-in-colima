# providerkeys.sh — the single owner of the provider parse (issue #90).
#
# One pure function, pk_parse, reads what a models.json declares and answers,
# in four buckets, everything the credential consumers need:
#   PK_REQUIRED        env-var NAMES the selected providers declare as
#                      references, in provider order, deduped
#                      (newline-separated; also space-separated as
#                      PK_REQUIRED_LIST for shell loops and render values)
#   PK_KEYLESS         providers declaring the keyless sentinel (empty until
#                      the sentinel decision lands with copy-all, #91 —
#                      today's rules call every non-reference a violation,
#                      so nothing gets here)
#   PK_NO_CREDENTIAL   providers declaring no credential at all (empty until
#                      #91 softens an absent apiKey — today's rule refuses
#                      it like any non-reference)
#   PK_VIOLATIONS      newline-terminated "provider<TAB>token[<TAB>detail]"
#                      records —
#                      not_ref:          a value (present or empty) that is
#                                        not an env-var reference,
#                      unsupported_name: a reference to a name other than
#                                        the one supported name (detail =
#                                        the referenced name),
#                      absent_provider:  a selected provider the file does
#                                        not define
#
# Consumers (the prefactor's wiring): the installer's key gate and its
# .env/.env.example canonical template (bin/lib/envexample.sh's
# canonical_env_template) draw their names from PK_REQUIRED(_LIST); the two
# launcher templates receive the names baked in at render time
# (PROVIDER_KEY_NAMES=...). The ref-SHAPE rule stays in bin/lib/envcheck.sh
# (env_var_ref_name — one owner since #39 M9); this module classifies through
# it and never re-implements the shape. The ONE-supported-name rule (#39 M9:
# only ${GREENPT_API_KEY}) lives here as today's rule — the copy-all build
# (#91) replaces it with the canonical <PROVIDER>_API_KEY derivation.
#
# Pure: no installer state, no network, no refusals of its own — violations
# are data the caller renders, with the exact refusals the installer has
# always used. The JSON walk is node (required everywhere the installer
# runs; jq stays installer-only). Off-line-testable:
# test/providerkeys.test.mjs.
#
# Installer-side only (sourced by bin/init-repo.sh; not shipped to
# provisioned repos — the launchers receive rendered bytes, and a runtime
# parser is #91's three-way-equality decision, not this prefactor's).

# The ref shape has exactly one owner: envcheck.sh. Reuse it — double-
# sourcing is harmless (idempotent definitions).
PROVIDERKEYS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=envcheck.sh
source "$PROVIDERKEYS_DIR/envcheck.sh"

# The one supported credential-name rule (M9): the only name a declared
# reference may use. #91 derives it per provider instead.
PK_SUPPORTED_NAME="GREENPT_API_KEY"

# pk_parse MODELS_JSON_FILE [PROVIDER...]
#   Reads FILE; with PROVIDER arguments, parses only those (in FILE order),
#   else every provider. Always resets the four buckets. Returns 0 when FILE
#   was readable JSON with a providers object — violations are data, not
#   failure; returns 3 with a stderr note otherwise (buckets stay empty).
pk_parse() {
  local file="$1"; shift
  PK_REQUIRED=""; PK_REQUIRED_LIST=""
  PK_KEYLESS=""; PK_NO_CREDENTIAL=""
  PK_VIOLATIONS=""
  local tmp prov flag value ref
  tmp="$(mktemp "${TMPDIR:-/tmp}/providerkeys.XXXXXX")" || return 3
  # Node only emits raw (provider, apiKey) pairs, NUL-framed so any value
  # passes through byte-exact; the ref-shape classification stays in bash,
  # via env_var_ref_name — the shape rule keeps exactly one owner.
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
  const key = typeof p.apiKey === "string" ? p.apiKey : "";
  process.stdout.write(name + "\0y\0" + key + "\0");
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
    ref="$(env_var_ref_name "$value")" || ref=""
    if [[ -z "$ref" ]]; then
      # Today's rule (#39 M9): a present-but-empty or non-reference value is
      # a refusal, not a bucket — #91 softens the absent case.
      PK_VIOLATIONS="${PK_VIOLATIONS}${prov}"$'\t'"not_ref"$'\n'
    elif [[ "$ref" == "$PK_SUPPORTED_NAME" ]]; then
      case " $PK_REQUIRED_LIST " in
        *" $ref "*) : ;;  # already recorded — providers may share a reference
        *)
          PK_REQUIRED="${PK_REQUIRED}${ref}
"
          PK_REQUIRED_LIST="${PK_REQUIRED_LIST:+$PK_REQUIRED_LIST }$ref"
          ;;
      esac
    else
      PK_VIOLATIONS="${PK_VIOLATIONS}${prov}"$'\t'"unsupported_name"$'\t'"$ref"$'\n'
    fi
  done < "$tmp"
  rm -f "$tmp"
  return 0
}
