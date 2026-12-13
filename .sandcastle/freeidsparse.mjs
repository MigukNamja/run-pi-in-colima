import assert from "node:assert/strict";
import { createRequire } from "node:module";

export function loadAcorn() {
  const require = createRequire(import.meta.url);
  const acorn = require("internal/deps/acorn/acorn/dist/acorn");
  assert(typeof acorn?.parse === "function", `loadAcorn resolved ${typeof acorn} from node's internal acorn path, and freeids parses every judged module with this parse, so a build without it reads the whole tree as unparsable`);
  assert(typeof acorn?.Node === "function", `loadAcorn resolved ${Object.keys(acorn ?? {}).length} exports with no acorn Node class, so the parser is not the acorn whose AST node types freeidsscope walks`);
  return acorn;
}

export function parseModule(acorn, source) {
  assert(typeof source === "string", `parseModule parses ${typeof source}, and freeids hands it the line texts of one judged module joined into one string`);
  const ast = acorn.parse(source, { ecmaVersion: "latest", sourceType: "module", locations: true, allowHashBang: true });
  assert(Array.isArray(ast.body), `parseModule parsed ${source.length} characters into a ${typeof ast.body} body, and freeIdentifiers walks that array — anything else means the module options stopped producing a module`);
  return ast;
}
