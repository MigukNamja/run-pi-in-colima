import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyConsumer } from "./servicefolder-lexkit.mjs";

const classify = (text, module) => classifyConsumer("consumer.mjs", text, module, new Set([module]));

test("a hyphen-joined sibling module is not attributed to the short module name it ends with", () => {
  const text = 'import { armSignalPolicy } from "../src/herdr/herdr-signalpolicy.mjs";';
  assert.deepEqual(classify(text, "signalpolicy.mjs"), { form: "artifact", symbols: [] });
  assert.deepEqual(classify(text, "herdr-signalpolicy.mjs"), { form: "import", symbols: ["armSignalPolicy"] });
});

test("the loose form still admits a specifier that IS the module, bare or behind a path", () => {
  assert.deepEqual(classify('import { arm } from "./signalpolicy.mjs";', "signalpolicy.mjs"), { form: "import", symbols: ["arm"] });
  assert.deepEqual(classify('import arm from "signalpolicy.mjs";', "signalpolicy.mjs"), { form: "import", symbols: ["arm"] });
});

test("an import form the strict derivation cannot read still refuses loudly", () => {
  assert.throws(
    () => classify('import{a}from"./signalpolicy.mjs";', "signalpolicy.mjs"),
    /cannot classify a consumer form/,
  );
});