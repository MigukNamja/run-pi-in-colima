pk_translate_check() {
  local rc=0
  providerdoc_read "$1" "$2" || rc=$?
  case "$rc" in
    0) return 0 ;;
    2) printf 'pk_translate: cannot read %s\n' "$1" >&2 ;;
    *) printf 'pk_translate: no providers object in %s\n' "$1" >&2 ;;
  esac
  return 3
}

pk_translate_rewrite() {
  PK_FILE="$1" PK_WIRE="$2" node -e '
    const fs = require("fs");
    const doc = JSON.parse(fs.readFileSync(process.env.PK_FILE, "utf8"));
    const provs = doc.providers;
    const translated = [], linklocal = [];
    for (const [name, p] of Object.entries(provs)) {
      const u0 = p && typeof p === "object" && typeof p.baseUrl === "string" ? p.baseUrl : "";
      if (!u0) continue;
      let u;
      try { u = new URL(u0); } catch (e) { continue; }
      const h = u.hostname;
      if (/^169\.254\./.test(h)) { linklocal.push(name + "\t" + u.host); continue; }
      const loop = h === "localhost" || h === "127.0.0.1" || h === "0.0.0.0" || h === "[::1]";
      if (!loop) continue;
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
  ' "$3"
}

pk_translate() {
  PK_TRANSLATED=""; PK_LINKLOCAL=""
  local file="$1" dest="$2" tmp wire bucket rec
  tmp="$(mktemp "${TMPDIR:-/tmp}/pktrans.XXXXXX")" || return 3
  wire="$(mktemp "${TMPDIR:-/tmp}/pktransw.XXXXXX")" || { rm -f "$tmp"; return 3; }
  if ! pk_translate_check "$file" "$wire"; then
    rm -f "$tmp" "$wire"
    return 3
  fi
  if ! pk_translate_rewrite "$file" "$wire" "$tmp"; then
    rm -f "$tmp" "$wire"
    return 3
  fi
  while IFS= read -r -d $'\0' chunk; do
    bucket="${chunk%%$'\n'*}"; rec="${chunk#*$'\n'}"
    case "$bucket" in
      PK_TRANSLATED) PK_TRANSLATED="$rec" ;;
      PK_LINKLOCAL)  PK_LINKLOCAL="$rec" ;;
    esac
  done < "$wire"
  rm -f "$wire"
  mv "$tmp" "$dest" || { rm -f "$tmp"; return 3; }
  return 0
}
