/**
 * Seam: bin/lib/envchecklib/providerdoc.sh — the one provider-document reader.
 * The return-code contract on five fixtures, the equivalence matrix of the
 * seven consumers through their real entry points, and the one-parse
 * structure.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { fixtures, runMatrix } from "./providerdoc-helpers.mjs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const root = process.cwd();
const EXPECTED = JSON.parse(readFileSync(join(root, "test/fixtures/providerdoc-matrix.json"), "utf8"));

function readRc(text) {
  const d = mkdtempSync(join(tmpdir(), "pdrc-"));
  const F = join(d, "doc.json");
  writeFileSync(F, text);
  return spawnSync("bash", ["-c", 'source "$ROOT/bin/lib/envcheck.sh"; providerdoc_read "$F" "$D/wire"; echo "rc=$?"'], {
    env: { ...process.env, ROOT: root, F, D: d }, encoding: "utf8",
  });
}

const CONTRACT = [
  ["valid multi-provider document", fixtures.valid, 0],
  ["malformed JSON", fixtures.malformed, 2],
  ["no providers object", fixtures.noProviders, 3],
  ["providers as an array", fixtures.providersArray, 3],
  ["provider missing the credential field", fixtures.missingCredential, 0],
];
for (const [title, text, rc] of CONTRACT) {
  test(`providerdoc_read: ${title} returns ${rc} and prints nothing`, () => {
    const r = readRc(text);
    assert.equal(r.stdout, `rc=${rc}\n`, r.stderr);
    assert.equal(r.stderr, "");
  });
}

test("the seven consumers behave identically through their entry points", () => {
  assert.deepEqual(runMatrix(), EXPECTED);
});

test("no consumer carries its own JSON.parse(fs.readFileSync) heredoc", () => {
  const consumers = [
    "bin/lib/envchecklib/agreement.sh", "bin/lib/envchecklib/proxygate.sh", "bin/lib/envchecklib/store.sh",
    "bin/lib/providerkeyslib/parsewire.sh", "bin/lib/providerkeyslib/modelindex.sh", "bin/lib/providerkeyslib/stale.sh",
  ];
  const offenders = consumers.filter((f) => /JSON\.parse\(fs\.readFileSync/.test(readFileSync(join(root, f), "utf8")));
  assert.deepEqual(offenders, []);
});
