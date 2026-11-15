pk_provider_names() {
  PK_FILE="$1" node -e '
    const fs = require("fs");
    let doc;
    try { doc = JSON.parse(fs.readFileSync(process.env.PK_FILE, "utf8")); }
    catch (e) { process.stderr.write("pk_provider_names: cannot parse " + process.env.PK_FILE + " as JSON\n"); process.exit(3); }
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
