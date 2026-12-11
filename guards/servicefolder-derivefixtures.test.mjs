/**
 * Service-folder family — the interface derivation's classification rules,
 * exercised on synthetic trees.
 *
 * A named, default or namespace import is a public entry point; a barrel
 * re-export attributes the symbol to the module that declares it; a
 * dropped CLI token fails naming the token; an export nothing imports is
 * never demanded — the section stays curated.
 */

import { test } from "node:test";

import assert from "node:assert/strict";

import { INTERFACE_SECTION } from "./servicefolder-helpers.mjs";

import { syntheticSurfaces } from "./servicefolder-derivekit.mjs";

import { assertInterfaceCovers, CLI_DEMAND_RATIONALE } from "./servicefolder-surfacekit.mjs";

test("fixture: a named import is a public entry point — both imported symbols are demanded, attributed to their module and sourced to the consumer file", () => {
  const surfaces = syntheticSurfaces(
    { "fx/src/m.mjs": "export const a = 1;\nexport const b = 2;\n", "app.mjs": "import { a, b } from \"./fx/src/m.mjs\";\n" },
    [{ name: "fx", srcFiles: ["m.mjs"] }],
  );
  const fx = surfaces.get("fx");
  assert.deepEqual([...fx.symbolDemands.keys()].sort(), ["a", "b"]);
  assert.equal(fx.symbolDemands.get("a").module, "m.mjs");
  assert.deepEqual([...fx.symbolDemands.get("a").via], ["app.mjs"]);
});

test("fixture: default and namespace imports are public entry points too — the derivation demands the consumer's binding and never needs the module to name its default export", () => {
  const surfaces = syntheticSurfaces(
    {
      "fx/src/m.mjs": "export default () => 1;\n",
      "fx/src/n.mjs": "export const named = 2;\nexport const other = 3;\n",
      "app.mjs": "import whatever from \"./fx/src/m.mjs\";\nimport d, { named } from \"./fx/src/n.mjs\";\nimport * as ns from \"./fx/src/n.mjs\";\n",
    },
    [{ name: "fx", srcFiles: ["m.mjs", "n.mjs"] }],
  );
  assert.deepEqual([...surfaces.get("fx").symbolDemands.keys()].sort(), ["d", "named", "ns", "whatever"]);
});

test("fixture: a barrel re-export attributes the symbol to the module that declares it, not to the re-exporting barrel — a consumer importing through the barrel is not a public entry point of the barrel's folder", () => {
  const surfaces = syntheticSurfaces(
    {
      "f1/src/barrel.mjs": "export { x } from \"../../f2/src/impl.mjs\";\n",
      "f2/src/impl.mjs": "export const x = 1;\n",
      "app.mjs": "import { x } from \"./f1/src/barrel.mjs\";\n",
    },
    [
      { name: "f1", srcFiles: ["barrel.mjs"] },
      { name: "f2", srcFiles: ["impl.mjs"] },
    ],
  );
  assert.deepEqual([...surfaces.get("f1").symbolDemands.keys()], []);
  assert.deepEqual([...surfaces.get("f2").symbolDemands.keys()], ["x"]);
  assert.equal(surfaces.get("f2").symbolDemands.get("x").module, "impl.mjs");
  assert.deepEqual([...surfaces.get("f2").symbolDemands.get("x").via], ["app.mjs"]);
});

test("fixture: a shipped CLI's case tokens and usage-line flags are demanded together, and a token dropped from the contract fails naming that token, its module and its case line", () => {
  const surfaces = syntheticSurfaces(
    {
      "cli/src/tool.mjs": [
        "export function run() {}",
        "if (process.argv[1]) {",
        "  switch (process.argv[2]) {",
        "    case \"zap\": run(); break;",
        "    case \"zoom\": break;",
        "    default: process.stderr.write(\"usage: tool.mjs <zap|zoom> [--dry-run] [--mode X]\\n\"); process.exit(2);",
        "  }",
        "}",
      ].join("\n"),
    },
    [{ name: "cli", srcFiles: ["tool.mjs"] }],
  );
  const cli = surfaces.get("cli");
  assert.deepEqual(cli.cliDemands.map((d) => d.name).sort(), ["--dry-run", "--mode", "zap", "zoom"]);
  assertInterfaceCovers("cli", `${INTERFACE_SECTION}\n\n\`zap\`, \`zoom\`, \`--dry-run\`, \`--mode\`\n`, cli.cliDemands, CLI_DEMAND_RATIONALE);
  assert.throws(
    () => assertInterfaceCovers("cli", `${INTERFACE_SECTION}\n\n\`zoom\`, \`--dry-run\`, \`--mode\`\n`, cli.cliDemands, CLI_DEMAND_RATIONALE),
    /does not name "zap" — derived from tool\.mjs: the case "zap" dispatcher line 4 of cli\/src\/tool\.mjs/,
  );
});

test("fixture: every case token of a dispatcher is attributed to the line it sits on, not to the line of the token before it", () => {
  const surfaces = syntheticSurfaces(
    {
      "cli/src/tool.mjs": [
        "if (process.argv[1]) {",
        "  switch (process.argv[2]) {",
        "    case \"zap\": break;",
        "",
        "",
        "",
        "    case \"zoom\": break;",
        "  }",
        "}",
      ].join("\n"),
    },
    [{ name: "cli", srcFiles: ["tool.mjs"] }],
  );
  const via = Object.fromEntries(surfaces.get("cli").cliDemands.map((d) => [d.name, d.via]));
  assert.equal(via.zap, "the case \"zap\" dispatcher line 3 of cli/src/tool.mjs");
  assert.equal(via.zoom, "the case \"zoom\" dispatcher line 7 of cli/src/tool.mjs");
});

test("fixture: an export nothing outside the folder imports is not demanded — the section stays curated, never an export dump", () => {
  const surfaces = syntheticSurfaces(
    { "fx/src/m.mjs": "export const used = 1;\nexport const unused = 2;\n", "app.mjs": "import { used } from \"./fx/src/m.mjs\";\n" },
    [{ name: "fx", srcFiles: ["m.mjs"] }],
  );
  assert.deepEqual([...surfaces.get("fx").symbolDemands.keys()], ["used"]);
});
