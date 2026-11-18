/**
 * Seam: bin/lib/test/gitleakspin-hygiene.test.mjs — the refresh's side-effect contract: the
 * atomic cache write leaves no temp files and GITLEAKS_PIN_CACHE relocates the cache,
 * and the refresh never changes the caller's exit status, even chained under set -e in
 * every failure mode (#498).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { cacheBody, moduleHarness } from "./gitleakspin-helpers.mjs";
import { CURL_STUB } from "./gitleakspin-stubs.mjs";

test("#498 cache hygiene: the atomic write leaves no temp files, and GITLEAKS_PIN_CACHE relocates the cache", () => {
  const h = moduleHarness({ stubs: [["curl", CURL_STUB]] });
  try {
    const r = h.run("gitleakspin_refresh");
    assert.equal(r.status, 0, r.stderr);
    const leftovers = readdirSync(join(h.dir, ".sandcastle")).filter((f) => f.startsWith(".gitleaks-release-check.tmp."));
    assert.deepEqual(leftovers, [], "the $$-suffixed temp must be gone after the atomic mv");

    const before = cacheBody(h.dir);
    const alt = join(h.dir, "elsewhere", "pincheck");
    const r2 = h.run(`GITLEAKS_PIN_TTL_SECONDS=0 GITLEAKS_PIN_CACHE=${JSON.stringify(alt)} gitleakspin_refresh`);
    assert.equal(r2.status, 0, r2.stderr);
    assert.match(readFileSync(alt, "utf8"), /latest=v8\.31\.0/, "the override lands where the caller pointed");
    assert.equal(cacheBody(h.dir), before, "the default cache is untouched when overridden");
  } finally {
    h.cleanup();
  }
});

test("#498 the refresh never changes the caller's exit status, even chained under set -e in every failure mode", () => {
  const modes = [
    ["offline", [], {}],
    ["hanging fetch", [["curl", CURL_STUB]], { GL_MODE: "hang", GITLEAKS_PIN_FETCH_TIMEOUT: "1" }],
    ["throttle body", [["curl", CURL_STUB]], { GL_MODE: "limited" }],
  ];
  modes.forEach(([label, stubs, env]) => {
    const h = moduleHarness({ stubs, env });
    try {
      const r = h.run("gitleakspin_refresh && gitleakspin_notice && gitleakspin_report_sync && echo CHAINED-OK");
      assert.equal(r.status, 0, `${label}: ${r.stderr}`);
      assert.match(r.stdout, /CHAINED-OK/, `${label}: the caller's own commands must still run`);
    } finally {
      h.cleanup();
    }
  });
});
