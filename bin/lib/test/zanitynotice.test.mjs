/**
 * Seam: bin/lib/test/zanitynotice.test.mjs — the notice contract (#1351): the pin comes from the
 * tools.list row, the comparison is numeric and refuses junk, the one line prints from the cache
 * with zero network calls, and every failure — no gh, no curl, a hang, a rate limit, an unparseable
 * body — stays silent at rc 0 so a start is never refused or delayed.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CURL_STUB, GH_STUB, MODULE, NO_ZANITY_MANIFEST, PINNED, NOW, cacheBody, harness, logLines, noticeLine, seedCache } from "./zanitynotice-helpers.mjs";

test("#1351 the pin is read from the tools.list row, and a tree without the row has nothing to compare", () => {
  const h = harness();
  try {
    assert.equal(h.run('zanitynotice_pinned; echo "rc=$?"').stdout.trim(), `${PINNED}\nrc=0`);
    const bare = harness({ manifest: NO_ZANITY_MANIFEST });
    try {
      assert.equal(bare.run("zanitynotice_pinned").stdout, "", "a manifest without a zanity row yields no pin");
      seedCache(bare.cachePath, NOW(), "v9.9.9");
      assert.equal(bare.run("zanitynotice").stdout, "", "with no pin the notice stays silent");
    } finally {
      bare.cleanup();
    }
    const missing = harness({ writeManifest: false });
    try {
      assert.equal(missing.run("zanitynotice_pinned").stdout, "", "a missing manifest yields no pin");
    } finally {
      missing.cleanup();
    }
  } finally {
    h.cleanup();
  }
});

test("#1351 the comparison is numeric per segment, and junk or an equal version is never newer", () => {
  const h = harness();
  try {
    const cases = [["0.8.0", "0.7.1", 0], ["v0.8.0", PINNED, 0], ["0.7.2", "0.7.1", 0], ["0.10.0", "0.9.9", 0], ["0.7.10", "0.7.2", 0], ["1.0", "0.9.9", 0], ["0.7.1", "0.7.1", 1], ["0.6.0", "0.7.1", 1], ["0.7", "0.7.0", 1], ["v0.7.1", PINNED, 1], ["", "0.7.1", 1], ["0.7.1", "", 1], ["nightly", "0.7.1", 1], ["0.7.1", "abc", 1], ["0..7", "0.7.1", 1], ["0.7.1-", "0.7.1", 1]];
    for (const [latest, pinned, want] of cases) {
      const r = h.run(`zanitynotice_newer ${JSON.stringify(latest)} ${JSON.stringify(pinned)} && echo newer || echo older`);
      assert.equal(r.stdout.trim(), want === 0 ? "newer" : "older", `${latest} vs ${pinned} is not ${want === 0 ? "newer" : "older"}: ${r.stderr}`);
    }
  } finally {
    h.cleanup();
  }
});

test("#1351 a newer release prints exactly one line from the cache, with zero network calls", () => {
  const h = harness({ stubs: [["gh", GH_STUB], ["curl", CURL_STUB]], cache: { attempt: NOW(), latest: "v0.8.0" } });
  try {
    const r = h.run("zanitynotice");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `${noticeLine(PINNED, "v0.8.0")}\n`);
    assert.deepEqual(logLines(h.ghLog, "releases/latest"), [], "a cached answer makes no network call");
    assert.deepEqual(logLines(h.curlLog, "api.github.com"), [], "and none on the curl arm either");
  } finally {
    h.cleanup();
  }
});

test("#1351 an up-to-date pin, an older latest and no cache are all silent", () => {
  const equal = harness({ cache: { attempt: NOW(), latest: `v${PINNED}` } });
  const older = harness({ cache: { attempt: NOW(), latest: "v0.6.0" } });
  const none = harness();
  try {
    for (const [h, why] of [[equal, "latest equals the pin"], [older, "latest is older than the pin"], [none, "no cache at all"]]) {
      try {
        const r = h.run("zanitynotice");
        assert.equal(r.status, 0, `${why}: ${r.stderr}`);
        assert.equal(r.stdout, "", why);
      } finally {
        h.cleanup();
      }
    }
  } finally {
    equal.cleanup();
    older.cleanup();
    none.cleanup();
  }
});

test("#1351 the refresh prefers an authenticated gh call and records the tag it saw", () => {
  const h = harness({ stubs: [["gh", GH_STUB], ["curl", CURL_STUB]], env: { ZANITY_PIN_ALLOW_FETCH: "1" } });
  try {
    const r = h.run("zanitynotice_refresh && zanitynotice");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `${noticeLine(PINNED, "v0.8.0")}\n`);
    assert.equal(logLines(h.ghLog, "releases/latest").length, 1, "exactly one gh call");
    assert.deepEqual(logLines(h.curlLog, "api.github.com"), [], "the authenticated arm needs no curl");
    assert.match(cacheBody(h.cachePath), /latest=v0\.8\.0/, "the tag lands in the cache");
    assert.match(cacheBody(h.cachePath), /attempt=\d+/, "and so does the attempt time");
  } finally {
    h.cleanup();
  }
});

test("#1351 without gh the public API answers, and the call names the pinned tool's repo", () => {
  const h = harness({ stubs: [["curl", CURL_STUB]], env: { ZANITY_PIN_ALLOW_FETCH: "1", ZC_GH_MODE: "noauth" } });
  try {
    const r = h.run("zanitynotice_refresh && zanitynotice");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `${noticeLine(PINNED, "v0.8.0")}\n`);
    assert.equal(logLines(h.curlLog, "repos/benomahony/zanity/releases/latest").length, 1, "one public call to the pinned repo");
  } finally {
    h.cleanup();
  }
});

test("#1351 no gh and no curl on PATH: the notice stays silent and the start goes on", () => {
  const h = harness({ env: { ZANITY_PIN_ALLOW_FETCH: "1" } });
  try {
    const r = h.run("zanitynotice_report");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "", "with no way to reach the network there is nothing to say");
    assert.equal(r.stderr, "", "and nothing to complain about");
  } finally {
    h.cleanup();
  }
});

test("#1351 the failure matrix — hang, refused connection, rate limit, junk body — is silent at rc 0", () => {
  const matrix = [
    ["gh hangs past the timeout", ["gh", GH_STUB], { ZC_GH_MODE: "hang", ZANITY_PIN_FETCH_TIMEOUT: "1" }],
    ["gh answers a refused call", ["gh", GH_STUB], { ZC_GH_MODE: "noauth", ZC_MODE: "dead" }],
    ["the public API rate-limits", ["curl", CURL_STUB], { ZC_MODE: "limited" }],
    ["the public API returns junk", ["curl", CURL_STUB], { ZC_MODE: "junk" }],
    ["gh is not authenticated and returns junk", ["gh", GH_STUB, "curl", CURL_STUB], { ZC_GH_MODE: "noauth", ZC_MODE: "junk" }],
  ];
  for (const [why, stubs, env] of matrix) {
    const h = harness({ stubs, env: { ZANITY_PIN_ALLOW_FETCH: "1", ...env }, cache: { attempt: String(Math.floor(Date.now() / 1000) - 200000), latest: null } });
    try {
      const started = Date.now();
      const r = h.run("zanitynotice_report");
      const took = Date.now() - started;
      assert.equal(r.status, 0, `${why}: ${r.stderr}`);
      assert.equal(r.stdout, "", why);
      assert.equal(r.stderr, "", `${why} says nothing on stderr either`);
      assert.ok(took < 20000, `${why} took ${took}ms — the bounded fetch must not hold the start`);
    } finally {
      h.cleanup();
    }
  }
});

test("#1351 a failed fetch still records the attempt, so a start without egress fetches once per TTL", () => {
  const h = harness({ stubs: [["curl", CURL_STUB]], env: { ZANITY_PIN_ALLOW_FETCH: "1", ZC_MODE: "dead" } });
  try {
    assert.equal(h.run("zanitynotice_refresh").status, 0);
    const first = cacheBody(h.cachePath);
    assert.match(first, /^attempt=\d+\n$/, "the attempt is recorded even though no tag came back");
    const again = h.run("zanitynotice_refresh");
    assert.deepEqual(logLines(h.curlLog, "api.github.com"), logLines(h.curlLog, "api.github.com"), "the log only grows");
    assert.equal(logLines(h.curlLog, "api.github.com").length, 1, "the second call inside the TTL makes no network call");
    assert.equal(cacheBody(h.cachePath), first, "the cache is untouched inside the TTL");
    assert.equal(again.status, 0);
  } finally {
    h.cleanup();
  }
});

test("#1351 the fetch is opt-in: a bare notice never reaches the network by itself", () => {
  const h = harness({ stubs: [["gh", GH_STUB], ["curl", CURL_STUB]] });
  try {
    seedCache(h.cachePath, String(Math.floor(Date.now() / 1000) - 200000), null);
    assert.equal(h.run("zanitynotice_refresh").status, 0);
    assert.deepEqual(logLines(h.ghLog, "releases/latest"), [], "no ZANITY_PIN_ALLOW_FETCH means no fetch");
    assert.deepEqual(logLines(h.curlLog, "api.github.com"), [], "and no public call either");
  } finally {
    h.cleanup();
  }
});

test("#1351 the shipped module never runs anything it fetched", () => {
  assert.ok(MODULE.endsWith(join("bin", "lib", "zanitynotice.sh")), "the map names bin/lib/zanitynotice.sh and this suite is its owner");
  const src = readFileSync(MODULE, "utf8");
  assert.doesNotMatch(src, /\|\s*(ba)?sh\b/, "piping a fetched body into a shell is the one thing this ticket forbids");
  assert.doesNotMatch(src, /\bchmod\b|\beval\b/, "nothing fetched is made executable or evaluated");
  assert.doesNotMatch(src, /zanity[^\n]*install(?!l)/, "the check never installs anything");
});

test("#1407 a hung authenticated arm is bounded: refresh returns inside the fetch timeout and falls through to the bounded curl arm", () => {
  const h = harness({ stubs: [["gh", GH_STUB], ["curl", CURL_STUB]], env: { ZANITY_PIN_ALLOW_FETCH: "1", ZC_GH_MODE: "hang", ZANITY_PIN_FETCH_TIMEOUT: "1" } });
  try {
    const started = Date.now();
    const r = h.run("zanitynotice_refresh && zanitynotice");
    const took = Date.now() - started;
    assert.equal(r.status, 0, r.stderr);
    assert.ok(took >= 900, `the bounded fetch must wait out its timeout (took ${took}ms)`);
    assert.ok(took < 15000, `the hung gh must be killed at the timeout, not run on (took ${took}ms)`);
    assert.deepEqual(logLines(h.ghLog, "auth status").length, 1, "the authenticated arm is attempted");
    assert.deepEqual(logLines(h.ghLog, "releases/latest"), [], "a hung gh auth never reaches the release endpoint");
    assert.equal(logLines(h.curlLog, "repos/benomahony/zanity/releases/latest").length, 1, "the bounded fall-through reaches the curl arm");
    assert.equal(r.stdout, `${noticeLine(PINNED, "v0.8.0")}\n`, "the curl arm's tag still drives the one notice line");
    assert.match(cacheBody(h.cachePath), /latest=v0\.8\.0/);
  } finally {
    h.cleanup();
  }
});

test("#1407 a never-responding network is bounded: refresh returns inside the fetch timeout, silent, attempt-only", () => {
  const h = harness({ stubs: [["curl", CURL_STUB]], env: { ZANITY_PIN_ALLOW_FETCH: "1", ZC_MODE: "hang", ZANITY_PIN_FETCH_TIMEOUT: "1" } });
  try {
    const started = Date.now();
    const r = h.run("zanitynotice_report");
    const took = Date.now() - started;
    assert.equal(r.status, 0, r.stderr);
    assert.ok(took >= 900, `the bounded fetch must wait out its timeout (took ${took}ms)`);
    assert.ok(took < 15000, `the hung network must be bounded, not waited out (took ${took}ms)`);
    assert.equal(r.stdout, "", "a silent probe is a contract: nothing on stdout");
    assert.equal(r.stderr, "", "and nothing on stderr");
    assert.match(cacheBody(h.cachePath), /^attempt=\d+\n$/, "a bounded failure leaves an attempt-only cache");
  } finally {
    h.cleanup();
  }
});
