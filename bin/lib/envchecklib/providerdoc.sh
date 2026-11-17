providerdoc_read() {
  PROVIDERDOC_FILE="$1" PROVIDERDOC_WIRE="$2" node -e '
    const fs = require("fs");
    let doc;
    try { doc = JSON.parse(fs.readFileSync(process.env.PROVIDERDOC_FILE, "utf8")); }
    catch { process.exit(2); }
    const provs = doc && typeof doc === "object" && doc.providers
      && typeof doc.providers === "object" && !Array.isArray(doc.providers)
      ? doc.providers : null;
    if (!provs) process.exit(3);
    let out = "";
    for (const [name, p] of Object.entries(provs)) {
      const obj = p && typeof p === "object" && !Array.isArray(p);
      const raw = obj && Object.prototype.hasOwnProperty.call(p, "apiKey") ? p.apiKey : undefined;
      const kind = !obj ? "n" : raw === undefined ? "a" : typeof raw === "string" ? "s" : "o";
      const ids = obj && Array.isArray(p.models)
        ? p.models.filter((m) => m && typeof m === "object" && typeof m.id === "string").map((m) => m.id) : [];
      out += name + "\0" + kind + "\0" + (kind === "s" ? raw : "") + "\0"
        + (obj && typeof p.apiKeyEnv === "string" ? p.apiKeyEnv : "") + "\0" + ids.length + "\0"
        + ids.map((id) => id + "\0").join("");
    }
    fs.writeFileSync(process.env.PROVIDERDOC_WIRE, out);
  ' 2>/dev/null
}

providerdoc_parse_wire() {
  local name kind cred envname count id i
  while IFS= read -r -d '' name && IFS= read -r -d '' kind && IFS= read -r -d '' cred \
    && IFS= read -r -d '' envname && IFS= read -r -d '' count; do
    PD_NAMES+=("$name"); PD_KINDS+=("$kind"); PD_CREDS+=("$cred"); PD_ENVS+=("$envname")
    for ((i = 0; i < count; i++)); do
      IFS= read -r -d '' id
      PD_MODEL_OWNERS+=("$name"); PD_MODEL_IDS+=("$id")
    done
  done < "$1"
}

providerdoc_load() {
  PD_NAMES=(); PD_KINDS=(); PD_CREDS=(); PD_ENVS=(); PD_MODEL_OWNERS=(); PD_MODEL_IDS=()
  local wire rc=0
  wire="$(mktemp "${TMPDIR:-/tmp}/providerdoc.XXXXXX")" || return 3
  providerdoc_read "$1" "$wire" || rc=$?
  if [[ "$rc" -eq 0 ]]; then
    providerdoc_parse_wire "$wire"
  fi
  rm -f "$wire"
  return "$rc"
}
