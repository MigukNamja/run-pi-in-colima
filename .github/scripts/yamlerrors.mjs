import assert from "node:assert/strict";
import { parseDocument } from "yaml";

export function yamlErrors(text) {
  assert(typeof text === "string", `yamlErrors reports the errors of YAML text and was handed ${typeof text}; parseDocument would throw on it instead of reporting`);
  const doc = parseDocument(text, { prettyErrors: true });
  assert(Array.isArray(doc?.errors), `parseDocument returned ${doc === null ? "null" : typeof doc} for the text it was handed, with no errors array for the caller to map over`);
  return doc.errors.map((e) => `line ${e.linePos?.[0].line ?? "?"}: ${e.message.split("\n")[0]}`);
}
