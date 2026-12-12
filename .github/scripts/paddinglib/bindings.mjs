import { fold } from "./fold.mjs";

const DECL = /\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*([^,;\n]+)/g;
const PARAMS = [/\bfunction\s*[A-Za-z_$\w]*\s*\(([^)]*)\)/g, /\(([^)]*)\)\s*=>/g, /\b(?:^|\s)([A-Za-z_$][\w$]*)\s*=>/g];

function paramNames(src) {
  const out = new Set();
  for (const re of PARAMS) {
    for (const m of src.matchAll(re)) {
      for (const part of m[1].split(",")) {
        const name = part.trim().replace(/[={].*$/, "").replace(/^\.\.\./, "").trim();
        if (/^[A-Za-z_$][\w$]*$/.test(name)) out.add(name);
      }
    }
  }
  return out;
}

export function collectBindings(src) {
  const params = paramNames(src);
  const out = {};
  for (const m of src.matchAll(DECL)) {
    const name = m[1];
    if (params.has(name)) continue;
    const v = fold(m[2].trim(), {});
    if (v && v.k === "lit" && v.v !== undefined) out[name] = v;
  }
  return out;
}
