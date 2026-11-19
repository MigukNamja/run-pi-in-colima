import { createRequire } from "node:module";

export function loadAcorn() {
  const require = createRequire(import.meta.url);
  return require("internal/deps/acorn/acorn/dist/acorn");
}

export function parseModule(acorn, source) {
  return acorn.parse(source, { ecmaVersion: "latest", sourceType: "module", locations: true, allowHashBang: true });
}
