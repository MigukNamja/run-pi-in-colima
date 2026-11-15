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
