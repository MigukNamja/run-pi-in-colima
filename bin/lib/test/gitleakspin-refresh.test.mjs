/**
 * Seam: bin/lib/test/gitleakspin-refresh.test.mjs — the refresh's silence and TTL: offline,
 * HTTP-failure, throttle-body and toolless all leave rc 0 with no output and an
 * attempt-only cache, the window makes exactly one call and GITLEAKS_PIN_TTL_SECONDS is
 * honored, and a failed refresh advances the window too (#498).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { CACHE_REL, FIXED_EPOCH, cacheBody, logLines, moduleHarness } from "./gitleakspin-helpers.mjs";
import { seedReleaseCache } from "./releasecheckcache.mjs";
import { CURL_STUB, GH_STUB } from "./gitleakspin-stubs.mjs";

test("#498 silent-on-failure: offline, HTTP-failure, throttle-body and toolless all leave rc 0, no output, and an attempt-only cache", () => {
  const modes = [
    ["offline", [], {}],
    ["curl exit 22 (curl -f on an HTTP error)", [["curl", CURL_STUB]], { GL_MODE: "fail22" }],
    ["throttle body with exit 0", [["curl", CURL_STUB]], { GL_MODE: "limited" }],
    ["gh authenticated but failing", [["gh", GH_STUB]], { GH_MODE: "fail" }],
    ["gh throttle body", [["gh", GH_STUB]], { GH_MODE: "limited" }],
  ];
  modes.forEach(([label, stubs, env]) => {
    const h = moduleHarness({ stubs, env });
    try {
      const r = h.run("gitleakspin_refresh");
      assert.equal(r.status, 0, `${label}: the refresh must be silent and rc 0: ${r.stderr}`);
      assert.equal(r.stdout, "", `${label}: silence`);
      assert.equal(r.stderr, "", `${label}: nothing on stderr either`);
      const body = cacheBody(h.dir);
      assert.ok(body && /^attempt=\d+\n$/.test(body), `${label}: the cache records attempt only, got ${JSON.stringify(body)}`);
      const notice = h.run("gitleakspin_notice");
      assert.equal(notice.stdout, "", `${label}: an attempt-only cache prints no notice`);
      assert.equal(existsSync(join(h.dir, `${CACHE_REL}.lock`)), false, `${label}: a failed refresh must not leave its lock behind`);
    } finally {
      h.cleanup();
    }
  });
});

test("#498 TTL window: a successful refresh makes exactly one call, and the window then blocks the next", () => {
  const h = moduleHarness({ stubs: [["curl", CURL_STUB]] });
  try {
    const r = h.run("gitleakspin_refresh");
    assert.equal(r.status, 0, r.stderr);
    assert.match(cacheBody(h.dir), /^attempt=\d+\nlatest=v8\.31\.0\n$/, "success records attempt + latest");
    assert.equal(logLines(h.glLog, "releases/latest").length, 1, "success: exactly one call");

    const r2 = h.run("gitleakspin_refresh");
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(logLines(h.glLog, "releases/latest").length, 1, "inside the TTL window the second refresh makes no call");
  } finally {
    h.cleanup();
  }
});

test("#498 GITLEAKS_PIN_TTL_SECONDS is honored: 0 forces a re-probe, garbage falls back to the 24h default", () => {
  const h = moduleHarness({ stubs: [["curl", CURL_STUB]], now: FIXED_EPOCH });
  try {
    h.run("gitleakspin_refresh");

    const r3 = h.run("GITLEAKS_PIN_TTL_SECONDS=0 gitleakspin_refresh");
    assert.equal(r3.status, 0, r3.stderr);
    assert.equal(logLines(h.glLog, "releases/latest").length, 2, "TTL 0 forces a re-probe");

    const r4 = h.run("GITLEAKS_PIN_TTL_SECONDS=not-a-number gitleakspin_refresh");
    assert.equal(r4.status, 0, "a garbage TTL must not crash or kill the caller");
    assert.equal(logLines(h.glLog, "releases/latest").length, 2, "garbage TTL falls back to the 24h default — the fresh window blocks the probe");

    seedReleaseCache(join(h.dir, CACHE_REL), String(FIXED_EPOCH - 90000), "v8.30.1");
    const r5 = h.run("GITLEAKS_PIN_TTL_SECONDS=not-a-number gitleakspin_refresh");
    assert.equal(r5.status, 0, r5.stderr);
    assert.equal(logLines(h.glLog, "releases/latest").length, 3, "with the window expired, the garbage TTL probes under the 24h default");
  } finally {
    h.cleanup();
  }
});

test("#498 failure advances the window too: a failed refresh is not retried until the TTL passes", () => {
  const h = moduleHarness({ stubs: [["curl", CURL_STUB]], env: { GL_MODE: "fail22" } });
  try {
    h.run("gitleakspin_refresh");
    assert.equal(logLines(h.glLog, "releases/latest").length, 1);
    const r = h.run("gitleakspin_refresh");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(logLines(h.glLog, "releases/latest").length, 1, "the failed attempt already advanced the window");
  } finally {
    h.cleanup();
  }
});
