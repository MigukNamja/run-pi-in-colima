import { existsSync, readFileSync } from "node:fs";

const OLD_FORM = /var parseEnvFile = \(filePath\) => Effect_exports\.gen\(function\* \(\) \{([\s\S]*?)\n\}\);/;
const NEW_HELPERS = /var ESCAPES = [\s\S]*?\n\};\nvar unquote[\s\S]*?\nvar parseEnvLine = [\s\S]*?\n\};\n(?=var parseEnvFile)/;
const NEW_ENTRIES = 'const entries = content.split("\\n").map((line) => parseEnvLine(line)).filter((entry) => entry !== void 0);';

const runGen = async (gen) => {
  let r = await gen.next();
  while (!r.done) r = await gen.next();
  return r.value;
};

const fromOldForm = (m) => {
  const body = m[1]
    .replace(/^\s*const fs = yield\* FileSystem_exports\.FileSystem;\s*$/m, "")
    .replace(/const content = yield\* fs\.readFileString\(filePath\)\.pipe\(Effect_exports\.catchAll\(\(\) => Effect_exports\.succeed\(null\)\)\);/, "const content = existsSync(filePath) ? readFileSync(filePath, 'utf8') : null;");
  if (!body.includes("existsSync(filePath)") || body.includes("parseEnvLine")) return null;
  const gen = new Function("existsSync", "readFileSync", `"use strict";\nreturn async function* (filePath) {${body}};`)(existsSync, readFileSync);
  return (filePath) => runGen(gen(filePath));
};

const fromNewForm = (dist) => {
  const helpers = dist.match(NEW_HELPERS);
  const tail = dist.match(/var parseEnvFile = [\s\S]*?\n\}\);/);
  if (!helpers || !tail || !tail[0].includes(NEW_ENTRIES) || !tail[0].includes("return {};")) return null;
  const parse = new Function(`"use strict";\n${helpers[0]}\nreturn (content) => Object.fromEntries(content.split("\\n").map((line) => parseEnvLine(line)).filter((entry) => entry !== void 0));`)();
  return async (filePath) => (existsSync(filePath) ? parse(readFileSync(filePath, "utf8")) : {});
};

export const loadDistParser = (dist) => {
  const old = dist.match(OLD_FORM);
  return (old && fromOldForm(old)) || fromNewForm(dist);
};
