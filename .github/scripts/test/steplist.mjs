import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, "../../..");
export const REGISTRY = join(ROOT, ".github", "scripts", "verifylocallib", "steps.tsv");
export const CLASSES = ["push", "merge", "mirror"];

export function rows() {
  return readFileSync(REGISTRY, "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line, index) => {
      const fields = line.split("\t");
      if (fields.length !== 4 || fields.some((field) => field.length === 0)) {
        throw new Error(`steps.tsv line ${index + 1} is not four non-empty tab-separated fields: ${line}`);
      }
      const [name, klass, func, hint] = fields;
      return { name, klass, func, hint };
    });
}

export const steps = () => rows().map((row) => row.name);
export const classSteps = (klass) => rows().filter((row) => row.klass === klass).map((row) => row.name);

const kept = (drop) => classSteps("push").filter((name) => !drop.includes(name));
export const pushList = (drop = []) => kept(drop).join(" ");
export const pushFlags = (drop = []) => kept(drop).map((name) => `--only ${name}`).join(" ");
