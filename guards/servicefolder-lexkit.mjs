/**
 * Service-folder family kit — the import-lexing layer of the interface
 * derivation.
 *
 * These classifiers turn a tracked source's text into the consumer
 * relationships the surface derivation attributes; anything they cannot
 * classify is asserted loudly, never guessed.
 */

import assert from "node:assert/strict";

export function stripTpl(name) {
  assert(typeof name === "string" && name.length > 0, `stripTpl was handed ${JSON.stringify(name)} as a shipped module's name, and callers compare the result against names that carry no extension — a name that is not text reads back unchanged and matches nothing`);
  const stripped = name.endsWith(".tpl") ? name.slice(0, -4) : name;
  assert(!stripped.endsWith(".tpl"), `stripTpl returned ${JSON.stringify(stripped)} for ${JSON.stringify(name)}, and the twin census compares that value against the rendered copy's name — a name still wearing .tpl never matches the file it stands for`);
  return stripped;
}

function escapeRegExp(s) {
  assert(s.length > 0, `escapeRegExp was handed ${JSON.stringify(s)} as a module name, and an empty name is what moduleReferenceRe and the two import patterns are built from — an empty pattern matches at every word boundary in every consumer, so the derivation attributes the whole tree to one module`);
  const escaped = s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  assert(new RegExp(escaped).test(s), `escapeRegExp turned ${JSON.stringify(s)} into ${JSON.stringify(escaped)}, and that pattern no longer matches the literal name it came from — the reference patterns are matched against source text, so a pattern that stopped matching the name attributes no consumer to the module at all`);
  return escaped;
}

export const DERIVED_DOC_EXTENSIONS = new Set(["md", "mdx", "golden", "json", "yml", "yaml", "toml", "txt", "png", "jpg", "jpeg", "svg", "ico", "gif", "lock", "html", "css", "gitignore", "dockerignore"]);

export function moduleReferenceRe(module) {
  assert(module.length > 0, `moduleReferenceRe was built for ${JSON.stringify(module)}, and an empty module name yields a bare-boundary pattern that matches every position in every consumer — every tracked file is then attributed to this module`);
  const re = new RegExp("(?<![A-Za-z0-9_$-])" + escapeRegExp(module) + "(?![A-Za-z0-9_$-])");
  assert(re.test(module), `moduleReferenceRe for ${JSON.stringify(module)} does not match the name itself, so a consumer that names the module plainly is attributed to nothing and the folder's surface looks unused`);
  assert(re.test(`sibling-${module}`) === false, `moduleReferenceRe for ${JSON.stringify(module)} matches it inside a longer hyphen-joined name, and that is how a consumer of herdr-signalpolicy.mjs was attributed to signalpolicy.mjs — the boundaries are the whole reason this pattern exists instead of a plain search`);
  return re;
}

function strictImportRe(module) {
  const re = new RegExp("\\bimport\\s+([^;(`]{0,300}?)\\s*from\\s*\\\\?[\"']([^\"'\\\\]*\\/)?" + escapeRegExp(module) + "\\\\?[\"']", "g");
  assert(re.source.length > 0, `strictImportRe built a pattern for ${JSON.stringify(module)} out of nothing, and classifyConsumer walks it with matchAll to read the clause — an empty pattern throws on the first match and the derivation stops mid-file`);
  assert(new RegExp(re.source).test(`import { a } from "./${module}";`), `strictImportRe for ${JSON.stringify(module)} does not match a plain named import of it, and the import form is the derivation's first branch — every static consumer then falls through to the dynamic or artifact branch`);
  return re;
}

function looseImportRe(module) {
  const re = new RegExp("\\bimport\\b[^;\\n]{0,300}?\\bfrom\\b\\s*\\\\?[\"'](?:[^\"'\\\\]*/)?" + escapeRegExp(module) + "\\\\?[\"']");
  assert(re.source.length > 0, `looseImportRe built a pattern for ${JSON.stringify(module)} out of nothing, and classifyConsumer tests it as the last resort before it refuses — an empty pattern matches everywhere and the refusal that protects the derivation never fires`);
  assert(new RegExp(re.source).test(`import a from "./${module}";`), `looseImportRe for ${JSON.stringify(module)} does not match a plain import of it, and the loose form is what catches an import spelling the strict pattern cannot read — an unclassifiable consumer slips past the refusal instead of being reported`);
  return re;
}

function importClauseSymbols(clause) {
  assert(typeof clause === "string", `importClauseSymbols was handed ${JSON.stringify(clause)} as the clause of an import of the module being derived, and the derivation reads the names out of it as the module's public surface`);
  const symbols = [];
  const clauseText = clause.trim();
  let rest = clauseText;
  const named = rest.match(/\{([\s\S]*?)\}/);
  if (named) {
    const before = rest.slice(0, named.index).replace(/,/g, "").trim();
    if (before) symbols.push(before);
    for (const part of named[1].split(",")) {
      const piece = part.trim();
      if (!piece) continue;
      const binding = piece.match(/^(?:type\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/);
      assert.ok(binding, `unparseable named-import member "${piece}" in "${clauseText}"`);
      symbols.push(binding[1]);
    }
    rest = "";
  }
  if (rest) {
    const namespace = rest.match(/\*\s+as\s+([A-Za-z_$][\w$]*)$/);
    if (namespace) {
      symbols.push(namespace[1]);
    } else {
      const def = rest.replace(/,/g, "").trim();
      if (def) {
        assert.match(def, /^[A-Za-z_$][\w$]*$/, `unparseable import clause "${clauseText}"`);
        symbols.push(def);
      }
    }
  }
  assert(symbols.every((s) => /^[A-Za-z_$][\w$]*$/.test(s)), `the clause ${JSON.stringify(clauseText)} yielded ${JSON.stringify(symbols.filter((s) => !/^[A-Za-z_$][\w$]*$/.test(s)))} as imported names, and the derivation compares these against the module's exports — a value that is not an identifier can never match one`);
  assert(symbols.every((s) => s.length > 0), `the clause ${JSON.stringify(clauseText)} yielded an empty name among ${JSON.stringify(symbols)}, and an empty symbol is read as a public surface the consumer imports for nothing — the folder's contract then names a symbol nobody imports`);
  return symbols;
}

export function classifyConsumer(path, text, module, referencedModules) {
  assert(typeof path === "string" && path.length > 0, `classifyConsumer was handed ${JSON.stringify(path)} as the consumer it is attributing, and the one thing it can say about a form it cannot read is that path — a nameless refusal points at nobody`);
  const symbols = [];
  for (const m of text.matchAll(strictImportRe(module))) symbols.push(...importClauseSymbols(m[1]));
  const dynamicReads = /\bimport\s*\(/.test(text) && referencedModules.size === 1 && referencedModules.has(module)
    ? [...new Set([...text.matchAll(/\bmod\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]))]
    : [];
  let result;
  if (symbols.length) result = { form: "import", symbols: [...new Set(symbols)] };
  else if (dynamicReads.length) result = { form: "dynamic", symbols: dynamicReads };
  else {
    assert.ok(
      !looseImportRe(module).test(text),
      `cannot classify a consumer form: ${path} references ${module} inside an import statement the derivation cannot read — extend the derivation, — loud failure beats silent skipping`,
    );
    result = { form: "artifact", symbols: [] };
  }
  assert(["import", "dynamic", "artifact"].includes(result.form), `classifyConsumer read ${path}'s reference to ${module} as ${JSON.stringify(result.form)}, and the surface derivation switches on the form — anything else counts as neither an importer nor an artifact`);
  assert(result.symbols.every((s) => typeof s === "string" && s.length > 0), `classifyConsumer read ${JSON.stringify(result.symbols.filter((s) => typeof s !== "string" || s.length === 0))} out of ${path}'s ${result.form} reference to ${module}, and those names are the folder's public surface — a nameless entry is a contract line for a symbol nobody imports`);
  return result;
}

export function locallyDeclared(text, symbol) {
  assert(symbol.length > 0, `locallyDeclared was asked whether a file declares ${JSON.stringify(symbol)}, and an empty symbol builds a bare-boundary pattern that matches at every word boundary — any file with one word in it reads as declaring the module`);
  const declared = (() => {
    if (new RegExp("\\bexport\\s+(?:async\\s+)?(?:function|class|const|let|var)\\s+" + escapeRegExp(symbol) + "\\b").test(text)) return true;
    for (const m of text.matchAll(/export\s*\{([^}]*)\}(\s*from\s*["'][^"']+["'])?/g)) {
      if (!m[2] && new RegExp("\\b" + escapeRegExp(symbol) + "\\b").test(m[1])) return true;
    }
    return false;
  })();
  assert(declared === false || text.includes(symbol), `locallyDeclared read ${JSON.stringify(symbol)} out of a file that does not hold those characters at all, and the derivation then treats an outside import as a local one — the module's surface loses a consumer it never had`);
  return declared;
}

export function reExportedFrom(text, symbol) {
  assert(symbol.length > 0, `reExportedFrom was asked where ${JSON.stringify(symbol)} is re-exported from, and an empty symbol matches the first export clause's empty slot — the derivation then attributes a re-export to a specifier the file never names`);
  const found = (() => {
    for (const m of text.matchAll(/export\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)) {
      for (const part of m[1].split(",")) {
        const piece = part.trim();
        if (!piece) continue;
        const exported = piece.split(/\s+as\s+/)[0].replace(/^type\s+/, "").trim();
        if (exported === symbol) return m[2];
      }
    }
    const star = text.match(/export\s*\*\s*from\s*["']([^"']+)["']/);
    return star ? star[1] : null;
  })();
  assert(found === null || found.length > 0, `reExportedFrom read ${JSON.stringify(symbol)} out of a re-export whose specifier is empty, and the derivation resolves that specifier against the folder — an empty one resolves to the folder itself, which is not a module`);
  return found;
}

export function resolveSpecifier(fromDir, specifier) {
  assert(specifier.length > 0, `resolveSpecifier was handed ${JSON.stringify(specifier)} as an import's specifier, and an empty specifier resolves to the importing directory — the derivation then reads a folder as if it imported itself`);
  const parts = (specifier.startsWith("./") || specifier.startsWith("../") ? fromDir : "").split("/").filter(Boolean);
  for (const segment of specifier.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") parts.pop();
    else parts.push(segment);
  }
  const resolved = parts.join("/");
  assert(!resolved.startsWith("/"), `resolveSpecifier resolved ${JSON.stringify(specifier)} from ${JSON.stringify(fromDir)} into ${JSON.stringify(resolved)}, and a leading slash is an absolute path — the derivation then reads a file outside the tree it is mapping`);
  assert(!resolved.split("/").includes(".."), `resolveSpecifier resolved ${JSON.stringify(specifier)} from ${JSON.stringify(fromDir)} into ${JSON.stringify(resolved)}, and a leftover .. is a path out of the folder — the derivation reads a sibling folder's file as if the folder shipped it`);
  return resolved;
}
