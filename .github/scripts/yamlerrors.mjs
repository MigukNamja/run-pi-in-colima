import { parseDocument } from "yaml";

export function yamlErrors(text) {
  return parseDocument(text, { prettyErrors: true }).errors.map((e) => `line ${e.linePos?.[0].line ?? "?"}: ${e.message.split("\n")[0]}`);
}
