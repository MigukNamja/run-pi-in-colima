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

pk_ids_of() { printf '%s' "$1" | awk -F'\t' -v p="$2" '$1 == p { print $2 }'; }

pk_providers_of() { printf '%s' "$1" | awk -F'\t' -v m="$2" '$2 == m { print $1 }'; }

pk_set_summary() {
  printf '%s' "$1" | awk -F'\t' '
    $1 != prev { if (prev != "") printf "; "; printf "%s: ", $1; prev = $1; n = 0 }
    { printf "%s%s", (n++ ? ", " : ""), $2 }
    END { printf "\n" }'
}
