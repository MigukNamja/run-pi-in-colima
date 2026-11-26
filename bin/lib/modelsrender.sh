#!/bin/bash
MR_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$MR_DIR/modelsfile.sh" || exit 3

modelsrender_pick() {
  MR_IN="$1" MR_OUT="$2" MR_PLACEHOLDER="$3" MR_KEYLESS="$ENV_KEYLESS_SENTINEL" node -e '
    const fs = require("fs");
    const doc = JSON.parse(fs.readFileSync(process.env.MR_IN, "utf8"));
    const ph = process.env.MR_PLACEHOLDER, keyless = process.env.MR_KEYLESS;
    const ref = /^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$/;
    const secretish = /(api[-_]?key|secret|password|credential|authorization|bearer|(^|[-_])token$|key$)/i;
    const bad = [];
    const clean = (path, value, force) => {
      if (Array.isArray(value)) return value.map((v, i) => clean(path + "[" + i + "]", v, force));
      if (value && typeof value === "object") {
        const out = {};
        for (const [k, v] of Object.entries(value)) out[k] = clean(path + "." + k, v, force || k === "headers");
        return out;
      }
      if (typeof value !== "string") return value;
      const key = path.slice(path.lastIndexOf(".") + 1);
      if (!force && !secretish.test(key)) return value;
      if (value === ph || value === keyless) return value;
      if (ref.test(value)) return ph;
      bad.push(path);
      return value;
    };
    const providers = {};
    for (const [name, p] of Object.entries(doc.providers)) providers[name] = clean(name, p, false);
    if (bad.length) {
      process.stderr.write(bad.map((b) => "refused: " + b + " carries a literal secret-bearing value (only an env reference or the placeholder may cross)\n").join(""));
      process.exit(1);
    }
    fs.writeFileSync(process.env.MR_OUT, JSON.stringify({ providers }, null, 2) + "\n");
  '
}

modelsrender_main() {
  local src="${1:-}" dest="${2:-}" placeholder="${3:-}" work rc=0
  if [[ $# -ne 3 || ! -f "$src" ]]; then
    printf 'usage: modelsrender.sh <models.json> <dest> <placeholder>\n' >&2
    return 2
  fi
  work="$(mktemp -d "${TMPDIR:-/tmp}/modelsrender.XXXXXX")" || return 3
  modelsrender_stage "$src" "$work" "$placeholder" || rc=$?
  if [[ "$rc" -eq 0 ]]; then mv "$work/out.json" "$dest" || rc=3; fi
  rm -rf "$work"
  return "$rc"
}

modelsrender_stage() {
  local src="$1" work="$2" placeholder="$3"
  pk_translate "$src" "$work/translated.json" || { printf 'cannot translate %s (unreadable, not JSON, or no providers object)\n' "$src" >&2; return 3; }
  pk_parse "$work/translated.json" || return 3
  if [[ -n "$PK_REFUSAL_TEXT" ]]; then
    printf 'refused: models.json holds a credential the cockpit must not carry:%s\n' "$PK_REFUSAL_TEXT" >&2
    return 1
  fi
  modelsrender_pick "$work/translated.json" "$work/out.json" "$placeholder" || return 1
  if secret_literal_in "$work/out.json" || private_key_literal_in "$work/out.json"; then
    printf 'refused: the rendered models.json still carries a secret literal\n' >&2
    return 1
  fi
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  modelsrender_main "$@"
  exit $?
fi
