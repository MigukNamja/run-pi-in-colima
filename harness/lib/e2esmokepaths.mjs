import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dirname, "..", "..");
export const SMOKE = join(ROOT, "test", "e2e", "smoke.sh");
export const WIZARD = join(ROOT, "test", "e2e", "host-wizard.sh");
export const REPROVISION = join(ROOT, "test", "e2e", "reprovision.sh");

const TARGETS = { smoke: SMOKE, wizard: WIZARD, reprovision: REPROVISION };

function readE2e(which) {
  assert(Object.hasOwn(TARGETS, which), `readE2e was asked for the end-to-end script named ${JSON.stringify(which)}, and it reads one of ${JSON.stringify(Object.keys(TARGETS))} out of this tree — an unknown name resolves to undefined and readFileSync raises ENOENT for undefined instead of an assertion naming the script that is missing`);
  const text = readFileSync(TARGETS[which], "utf8");
  assert(text.length > 0 && text.startsWith("#!"), `readE2e read the ${JSON.stringify(which)} script at ${JSON.stringify(TARGETS[which])} and its first line is ${JSON.stringify(text.slice(0, 20))}, not a shebang — a script with no shebang runs under whatever shell the caller's PATH picks, so the suite tests it under an interpreter it was never written for`);
  return text;
}

export const smoke = readE2e.bind(null, "smoke");
export const wizard = readE2e.bind(null, "wizard");
export const reprovision = readE2e.bind(null, "reprovision");