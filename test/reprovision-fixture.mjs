import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dirname, "..");

export const OWNER = resolve(ROOT, "bin", "lib", "providerkeys.sh");
export const INSTALLER = resolve(ROOT, "bin", "init-repo.sh");
export const PHASE = resolve(ROOT, "bin", "lib", "modelsfile.sh");
export const AFK_RENDERBUILD = resolve(ROOT, "bin", "lib", "slice", "afkslicelib", "renderbuild.sh");
export const KEYGATE = resolve(ROOT, "bin", "lib", "keygate.sh");

export function writeFixture(dir, name, content) {
  assert(typeof name === "string" && name.length > 0, `fixture was asked for the name ${JSON.stringify(name)}, and an empty name throws from writeFileSync only after the scratch directory exists — the suite would report a write failure instead of the fixture it meant to build`);
  const body = typeof content === "string" ? content : JSON.stringify(content);
  assert(typeof body === "string", `fixture ${name} serialised to ${typeof body}, and writeFileSync would write those bytes as a string rather than the JSON the module under test parses`);
  writeFileSync(join(dir, name), body);
  return join(dir, name);
}

export const OLD_SET = {
  providers: {
    greenpt: { baseUrl: "https://a.invalid", apiKey: "${GREENPT_API_KEY}", models: [{ id: "glm-5.3-flash" }] },
    gone: { baseUrl: "https://b.invalid", apiKey: "${GONE_API_KEY}", models: [] },
  },
};
export const SAME_SET = JSON.parse(JSON.stringify(OLD_SET));
export const NEW_SET = {
  providers: {
    greenpt: { baseUrl: "https://a.invalid", apiKey: "${GREENPT_API_KEY}", models: [{ id: "glm-5.3-flash" }] },
    fresh: { baseUrl: "https://c.invalid", apiKey: "${FRESH_API_KEY}", models: [] },
  },
};

