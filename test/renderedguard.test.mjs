import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderedEntryText } from "../harness/lib/renderedentry.mjs";
import { STOCK_CLI_SKIP } from "../harness/lib/stockcli.mjs";

const MODELS = join(import.meta.dirname, "..", "harness", "fixtures", "models.json");
const KEYLESS_SENTINEL = "no key required";

function providerKeyVars() {
  const models = JSON.parse(readFileSync(MODELS, "utf8"));
  return Object.values(models.providers)
    .filter((p) => p.apiKey !== KEYLESS_SENTINEL)
    .map((p) => /^\$\{([A-Za-z0-9_]+)\}$/.exec(p.apiKey)?.[1]);
}

test("fixture models.json yields one key variable per keyed provider", () => {
  const vars = providerKeyVars();
  assert.ok(vars.length >= 2);
  for (const v of vars) assert.ok(v, "every keyed provider apiKey is a ${VAR} reference — a keyless provider carries the sentinel, anything else is neither");
});

for (const entry of ["main.mts", "tui.mts"]) {
  test(`rendered ${entry} carries one delete process.env line per models.json key`, { skip: STOCK_CLI_SKIP }, () => {
    const text = renderedEntryText(entry);
    for (const v of providerKeyVars()) {
      const hits = text.split("\n").filter((l) => l === `delete process.env.${v};`);
      assert.equal(hits.length, 1, `${entry} must carry exactly one delete line for ${v}`);
    }
  });
}
