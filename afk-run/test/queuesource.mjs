/**
 * Seam: the queue loop's source files as one reading — the entry plus every afkq-* module, for the suites that pin source text.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const SRC = resolve(import.meta.dirname, "..", "src");

export function queueModuleNames() {
  return ["afkqueue.mjs", ...readdirSync(SRC).filter((f) => /^afkq-.*\.mjs$/.test(f)).sort()];
}

export function queueSource(names = queueModuleNames()) {
  return names.map((f) => readFileSync(join(SRC, f), "utf8")).join("\n");
}
