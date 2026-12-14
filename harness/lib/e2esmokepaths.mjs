import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

export const ROOT = resolve(import.meta.dirname, "..", "..");
export const SMOKE = join(ROOT, "test", "e2e", "smoke.sh");
export const WIZARD = join(ROOT, "test", "e2e", "host-wizard.sh");
export const REPROVISION = join(ROOT, "test", "e2e", "reprovision.sh");
export const E2E_DIR = join(ROOT, "test", "e2e");

const TARGETS = { smoke: SMOKE, wizard: WIZARD, reprovision: REPROVISION };
const SOURCE_LINE = /^source "\$\(dirname "\$\{BASH_SOURCE\[0\]\}"\)\/([^"]+)"$/m;
const MAX_SOURCES = 16;

export function e2eText(main) {
  const { text, files } = expandAll(main);
  assert(text.startsWith("#!"), `e2eText expanded ${JSON.stringify(main)} and its first line is ${JSON.stringify(text.slice(0, 20))}, not a shebang — the pins read one logical script, and reading a fragment of one would pass checks the fragment never carried`);
  assert(!SOURCE_LINE.test(text), `e2eText expanded ${JSON.stringify(main)} across ${files.length} scripts and a source line is still unexpanded in the result — a directive left standing means a part of the script the shell would run is missing from the text the pins read`);
  return text;
}

export function e2eParts(main) {
  const { files } = expandAll(main);
  assert(files[0] === resolve(E2E_DIR, main), `e2eParts read ${JSON.stringify(main)} and its first part is ${JSON.stringify(files[0] ?? null)} — the main script leads its own part list, so a pin over every part covers the script it is about`);
  assert(new Set(files).size === files.length, `e2eParts read ${JSON.stringify(main)} and a part is listed twice (${JSON.stringify(files)}) — a diamond source splices the same script into the contract twice, so the pins would read a block the shell runs only once`);
  return files;
}

function expandAll(main) {
  assert(typeof main === "string" && main !== "", `the end-to-end script is named ${JSON.stringify(main)}, and an empty path resolves to the caller's cwd, so the expansion would read whichever script the shell happens to sit in`);
  assert(existsSync(main), `the end-to-end script ${JSON.stringify(main)} is not there — a missing script would expand to an empty string, so every pin over it would read as "the contract is absent" instead of naming the file that did not load`);
  const entry = resolve(E2E_DIR, main);
  assert(entry.startsWith(`${E2E_DIR}${sep}`), `the end-to-end script ${JSON.stringify(main)} resolves to ${JSON.stringify(entry)}, which is outside ${JSON.stringify(E2E_DIR)} — the suite reads e2e scripts and nothing else`);
  const files = [entry];
  const parts = [readFileSync(entry, "utf8")];
  let reads = 0;
  while (parts.length > 0) {
    const found = SOURCE_LINE.exec(parts[0]);
    if (!found) break;
    assert(reads < MAX_SOURCES, `${JSON.stringify(main)} sources more than ${MAX_SOURCES} scripts through ${JSON.stringify(found[0])} — that is a tree the suite cannot read as one script`);
    reads += 1;
    const next = resolve(dirname(files.at(-1)), found[1]);
    assert(next.startsWith(`${E2E_DIR}${sep}`), `the source name ${JSON.stringify(found[1])} in ${JSON.stringify(files.at(-1))} resolves to ${JSON.stringify(next)}, which is outside ${JSON.stringify(E2E_DIR)} — a source line pointing past the e2e tree would splice an unrelated script into the contract the suite reads`);
    assert(!files.includes(next), `the expansion reached ${JSON.stringify(next)} twice through its source lines — a source cycle would splice a script into itself instead of naming the loop`);
    files.push(next);
    parts[0] = parts[0].replace(SOURCE_LINE, () => readFileSync(next, "utf8"));
  }
  assert(files.every((part) => part.startsWith(`${E2E_DIR}${sep}`)), `expanding ${JSON.stringify(main)} pulled in ${JSON.stringify(files.filter((part) => !part.startsWith(`${E2E_DIR}${sep}`)))}, which is outside ${JSON.stringify(E2E_DIR)} — the script the pins read is made only of e2e-tree parts`);
  return { text: parts.join(""), files };
}

function readE2e(which) {
  assert(Object.hasOwn(TARGETS, which), `readE2e was asked for the end-to-end script named ${JSON.stringify(which)}, and it reads one of ${JSON.stringify(Object.keys(TARGETS))} out of this tree — an unknown name resolves to undefined and readFileSync raises ENOENT for undefined instead of an assertion naming the script that is missing`);
  const text = e2eText(TARGETS[which]);
  assert(text.length > 0 && text.startsWith("#!"), `readE2e read the ${JSON.stringify(which)} script at ${JSON.stringify(TARGETS[which])} and its first line is ${JSON.stringify(text.slice(0, 20))}, not a shebang — a script with no shebang runs under whatever shell the caller's PATH picks, so the suite tests it under an interpreter it was never written for`);
  return text;
}

export const smoke = readE2e.bind(null, "smoke");
export const wizard = readE2e.bind(null, "wizard");
export const reprovision = readE2e.bind(null, "reprovision");