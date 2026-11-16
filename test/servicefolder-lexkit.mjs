/**
 * Service-folder family kit — the import-lexing layer of the interface
 * derivation (ADR-0031).
 *
 * These classifiers turn a tracked source's text into the consumer
 * relationships the surface derivation attributes; anything they cannot
 * classify is asserted loudly, never guessed.
 */

import assert from "node:assert/strict";

export function stripTpl(name) {
  return name.endsWith(".tpl") ? name.slice(0, -4) : name;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export const DERIVED_DOC_EXTENSIONS = new Set(["md", "mdx", "golden", "json", "yml", "yaml", "toml", "txt", "png", "jpg", "jpeg", "svg", "ico", "gif", "lock", "html", "css", "gitignore", "dockerignore"]);

export function moduleReferenceRe(module) {
  return new RegExp("(?<![A-Za-z0-9_$-])" + escapeRegExp(module) + "(?![A-Za-z0-9_$-])");
}

function strictImportRe(module) {
  return new RegExp("\\bimport\\s+([^;(`]{0,300}?)\\s*from\\s*\\\\?[\"']([^\"'\\\\]*\\/)?" + escapeRegExp(module) + "\\\\?[\"']", "g");
}

function looseImportRe(module) {
  return new RegExp("\\bimport\\b[^;\\n]{0,300}?\\bfrom\\b\\s*\\\\?[\"'][^\"'\\\\]*\\/?" + escapeRegExp(module) + "\\\\?[\"']");
}

function importClauseSymbols(clause) {
  const symbols = [];
  let rest = clause.trim();
  const named = rest.match(/\{([\s\S]*?)\}/);
  if (named) {
    const before = rest.slice(0, named.index).replace(/,/g, "").trim();
    if (before) symbols.push(before);
    for (const part of named[1].split(",")) {
      const piece = part.trim();
      if (!piece) continue;
      const binding = piece.match(/^(?:type\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/);
      assert.ok(binding, `unparseable named-import member "${piece}" in "${clause.trim()}"`);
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
        assert.match(def, /^[A-Za-z_$][\w$]*$/, `unparseable import clause "${clause.trim()}"`);
        symbols.push(def);
      }
    }
  }
  return symbols;
}

export function classifyConsumer(path, text, module, referencedModules) {
  const symbols = [];
  for (const m of text.matchAll(strictImportRe(module))) symbols.push(...importClauseSymbols(m[1]));
  if (symbols.length) return { form: "import", symbols: [...new Set(symbols)] };
  const dynamicReads = /\bimport\s*\(/.test(text) && referencedModules.size === 1 && referencedModules.has(module)
    ? [...new Set([...text.matchAll(/\bmod\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]))]
    : [];
  if (dynamicReads.length) return { form: "dynamic", symbols: dynamicReads };
  assert.ok(
    !looseImportRe(module).test(text),
    `cannot classify a consumer form: ${path} references ${module} inside an import statement the derivation cannot read — extend the derivation, because ADR-0031 rules loud failure over silent skipping`,
  );
  return { form: "artifact", symbols: [] };
}

export function locallyDeclared(text, symbol) {
  if (new RegExp("\\bexport\\s+(?:async\\s+)?(?:function|class|const|let|var)\\s+" + escapeRegExp(symbol) + "\\b").test(text)) return true;
  for (const m of text.matchAll(/export\s*\{([^}]*)\}(\s*from\s*["'][^"']+["'])?/g)) {
    if (!m[2] && new RegExp("\\b" + escapeRegExp(symbol) + "\\b").test(m[1])) return true;
  }
  return false;
}

export function reExportedFrom(text, symbol) {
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
}

export function resolveSpecifier(fromDir, specifier) {
  const parts = (specifier.startsWith("./") || specifier.startsWith("../") ? fromDir : "").split("/").filter(Boolean);
  for (const segment of specifier.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") parts.pop();
    else parts.push(segment);
  }
  return parts.join("/");
}
