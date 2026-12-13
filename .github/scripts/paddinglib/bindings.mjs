import assert from "node:assert/strict";
import { fold } from "./fold.mjs";

const DECL = /\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*([^,;\n]+)/g;
const PARAMS = [/\bfunction\s*[A-Za-z_$\w]*\s*\(([^)]*)\)/g, /\(([^)]*)\)\s*=>/g, /\b(?:^|\s)([A-Za-z_$][\w$]*)\s*=>/g];

function paramNames(src) {
  assert(typeof src === "string", `paramNames reads ${typeof src}, and its caller hands it the source text it just read from disk`);
  const out = new Set();
  const groups = PARAMS.flatMap((re) => [...src.matchAll(re)].map((m) => m[1].split(",")));
  for (const group of groups) {
    for (const part of group) {
      const name = part.trim().replace(/[={].*$/, "").replace(/^\.\.\./, "").trim();
      if (/^[A-Za-z_$][\w$]*$/.test(name)) out.add(name);
    }
  }
  for (const name of out) {
    assert(/^[A-Za-z_$][\w$]*$/.test(name), `paramNames collected ${JSON.stringify(name)}, which is not an identifier, so a name reached the set past the filter that admits one`);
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
  for (const name of Object.keys(out)) {
    assert(/^[A-Za-z_$][\w$]*$/.test(name), `collectBindings bound ${JSON.stringify(name)}, which is not an identifier, so a declaration pattern was misread as a name`);
  }
  for (const v of Object.values(out)) {
    assert(v.k === "lit", `collectBindings kept a ${v.k}, but a caller compares against these bindings and only a literal fixes what that comparison means`);
  }
  return out;
}
