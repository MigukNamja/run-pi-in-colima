import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderedEntryText } from "../harness/lib/renderedentry.mjs";
import { STOCK_CLI_SKIP } from "../harness/lib/stockcli.mjs";

const MODELS = join(import.meta.dirname, "..", "harness", "fixtures", "models.json");

function providerKeyVars() {
  const models = JSON.parse(readFileSync(MODELS, "utf8"));
  return Object.values(models.providers).map((p) => /^\$\{([A-Za-z0-9_]+)\}$/.exec(p.apiKey)?.[1]);
}

test("fixture models.json yields one key variable per provider", () => {
  const vars = providerKeyVars();
  assert.ok(vars.length >= 2);
  for (const v of vars) assert.ok(v, "every provider apiKey is a ${VAR} reference");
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
