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
  ' "$tmp"; then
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
