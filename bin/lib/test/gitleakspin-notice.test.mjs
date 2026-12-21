/**
 * Seam: bin/lib/test/gitleakspin-notice.test.mjs — the notice contract: the one-line stale-pin
 * notice prints from the cache with zero network calls, a fresh pin is silent at rc 0,
 * and with no cache at all the notice stays silent while the first refresh runs one call
 * away (#498).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { CACHE_REL, now, noticeLine, logLines, moduleHarness } from "./gitleakspin-helpers.mjs";
import { seedReleaseCache } from "./releasecheckcache.mjs";
import { CURL_STUB, GH_STUB } from "./gitleakspin-stubs.mjs";

test("#498 stale pin + seeded cache: the notice prints its exact one line from the cache, with zero network calls", () => {
  const h = moduleHarness({ stubs: [["curl", CURL_STUB], ["gh", GH_STUB]] });
  try {
    seedReleaseCache(join(h.dir, CACHE_REL), now(), "v8.31.0");
    const r = h.run("gitleakspin_report_sync");
    assert.equal(r.status, 0, `the report never changes the caller's exit status: ${r.stderr}`);
    assert.equal(r.stdout, `${noticeLine("8.30.1", "v8.31.0")}\n`, "the notice is exactly the one line");
    assert.deepEqual(logLines(h.glLog, "releases"), [], "a cached answer must make no network call");
    assert.deepEqual(logLines(h.ghLog, "releases"), [], "a cached answer must make no network call (gh arm)");
  } finally {
    h.cleanup();
  }
});

test("#498 fresh pin: the cache's latest equals the pinned version — silent, rc 0", () => {
  const h = moduleHarness({ stubs: [["curl", CURL_STUB], ["gh", GH_STUB]] });
  try {
    seedReleaseCache(join(h.dir, CACHE_REL), now(), "v8.30.1");
    const r = h.run("gitleakspin_notice && gitleakspin_report_sync");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "", "a matching latest must print nothing");
  } finally {
    h.cleanup();
  }
});

test("#498 no cache at all: notice is silent; the first refresh runs and its notice is one call away", () => {
  const h = moduleHarness({ stubs: [["curl", CURL_STUB]] });
  try {
    const r = h.run("gitleakspin_notice");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "", "no cache means no claim — silence");
    const r2 = h.run("gitleakspin_refresh && gitleakspin_notice");
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(r2.stdout, `${noticeLine("8.30.1", "v8.31.0")}\n`);
    assert.equal(logLines(h.glLog, "releases/latest").length, 1, "exactly one call for the first refresh");
  } finally {
    h.cleanup();
  }
});

test("#2257 the stale notice names every production pin site the parity guard checks, and the single-owner follow-up", () => {
  const h = moduleHarness({ stubs: [["curl", CURL_STUB], ["gh", GH_STUB]] });
  try {
    seedReleaseCache(join(h.dir, CACHE_REL), now(), "v8.31.0");
    const r = h.run("gitleakspin_notice");
    assert.equal(r.status, 0, r.stderr);
    for (const site of [
      "bin/lib/gitleakspin.sh",
      "bin/lib/image/imagebuild.sh",
      "bin/lib/slice/tpl/Dockerfile.afk.tpl",
      "bin/lib/slice/tpl/gitleaks.tpl",
      ".githooks/pre-commit",
      "harness/fixtures/templates/Dockerfile.afk.golden",
      "harness/fixtures/templates/Dockerfile.golden",
    ]) {
      assert.ok(r.stdout.includes(site), `the notice must name ${site}: ${r.stdout}`);
    }
    assert.ok(r.stdout.includes("guards/gitleakspinparity.test.mjs"), "the notice must point at the guard that keeps the set drift-free");
    assert.ok(r.stdout.includes("#2258"), "the notice must point at the single-owner follow-up instead of implying a one-file bump is complete");
    assert.doesNotMatch(r.stdout, /then re-run bin\/init-repo\.sh/, "a one-file bump followed by init-repo.sh is exactly the incomplete remedy #2257 retires");
  } finally {
    h.cleanup();
  }
});
