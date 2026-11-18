/**
 * Seam: bin/lib/test/gitleakspin-bounds.test.mjs — every branch is bounded: single-flight makes
 * exactly one call among six concurrent refreshes and a held lock makes losers return
 * immediately, a 60s-stale lock is broken once, a never-answering network returns within
 * the fetch timeout, and a wedged gh auth status guard (#565) is killed near its bound
 * and falls through to the bounded curl arm — never with timeout(1) on PATH.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MODULE, CACHE_REL, cacheBody, logLines, moduleHarness } from "./gitleakspin-helpers.mjs";
import { CURL_STUB, GH_STUB, stamp } from "./gitleakspin-stubs.mjs";

test("#498 single-flight: six concurrent refreshes against a slow stub make exactly one call, and a held lock makes losers return immediately", () => {
  const h = moduleHarness({ stubs: [["curl", CURL_STUB]], env: { GL_MODE: "slow" } });
  try {
    const r = h.run("for i in 1 2 3 4 5 6; do gitleakspin_refresh & done; wait");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(logLines(h.glLog, "releases/latest").length, 1, "the mkdir lock must serialize six racers into one call");
    assert.equal(existsSync(join(h.dir, `${CACHE_REL}.lock`)), false, "the winner releases the lock");
    assert.match(cacheBody(h.dir), /latest=v8\.31\.0/);

    mkdirSync(join(h.dir, `${CACHE_REL}.lock`));
    const held = h.run("gitleakspin_refresh");
    assert.equal(held.status, 0, held.stderr);
    assert.equal(logLines(h.glLog, "releases/latest").length, 1, "a lock without a stamp while the attempt is fresh: the loser returns 0 with no call");

    writeFileSync(join(h.dir, `${CACHE_REL}.lock`, "ts"), `${Math.floor(Date.now() / 1000)}\n`);
    rmSync(join(h.dir, CACHE_REL));
    const stamped = h.run("gitleakspin_refresh");
    assert.equal(stamped.status, 0, stamped.stderr);
    assert.equal(logLines(h.glLog, "releases/latest").length, 1, "a lock with a fresh stamp is held even when the attempt is expired — find(1) semantics are not involved");
  } finally {
    h.cleanup();
  }
});

test("#498 a lock stamped over 60s ago is broken once — the refresh proceeds, and never with timeout(1) in PATH", () => {
  const h = moduleHarness({ stubs: [["curl", CURL_STUB]] });
  try {
    mkdirSync(join(h.dir, `${CACHE_REL}.lock`));
    writeFileSync(join(h.dir, `${CACHE_REL}.lock`, "ts"), `${Math.floor(Date.now() / 1000) - 7200}\n`);
    const r = h.run("gitleakspin_refresh");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(logLines(h.glLog, "releases/latest").length, 1, "the stale lock is broken and the probe proceeds");
    assert.equal(existsSync(join(h.dir, `${CACHE_REL}.lock`)), false, "and the lock does not survive the refresh");
    const src = readFileSync(MODULE, "utf8");
    assert.doesNotMatch(src, /(^|[;&|!\(\s])timeout(\s|$)/, "the module must not invoke timeout(1) — its own sleep-and-kill watchdog is the bound");
    assert.doesNotMatch(src, /(^|[;&|!\(\s])jq(\s|$)/, "the module must not invoke jq — the tag is parsed with sed (gh's --jq flag is not a jq dependency)");
  } finally {
    h.cleanup();
  }
});

test("#498 a never-answering network is bounded: the refresh returns within its fetch timeout, silent, attempt-only — no timeout(1) on PATH", () => {
  const h = moduleHarness({ stubs: [["curl", CURL_STUB]], env: { GL_MODE: "hang", GITLEAKS_PIN_FETCH_TIMEOUT: "1" } });
  try {
    const t0 = Date.now();
    const r = h.run("gitleakspin_refresh");
    const wall = Date.now() - t0;
    assert.equal(r.status, 0, r.stderr);
    assert.ok(wall < 15000, `the watchdog must kill the hanging fetch near its 1s bound — took ${wall}ms`);
    assert.ok(wall >= 1000, `the bound must actually hold the fetch open for its window — took ${wall}ms`);
    assert.match(cacheBody(h.dir), /^attempt=\d+\n$/, "a killed fetch leaves attempt only");
    assert.equal(existsSync(join(h.dir, `${CACHE_REL}.lock`)), false, "and the lock is released");
  } finally {
    h.cleanup();
  }
});

test("#565 a wedged gh auth status guard is bounded: the refresh returns near its fetch timeout, attempt-only, no curl on PATH", () => {
  const h = moduleHarness({ stubs: [["gh", GH_STUB]], env: { GH_AUTH_MODE: "hang", GITLEAKS_PIN_FETCH_TIMEOUT: "1" } });
  try {
    const t0 = Date.now();
    const r = h.run("gitleakspin_refresh");
    const wall = Date.now() - t0;
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "", "silence");
    assert.equal(r.stderr, "", "nothing on stderr either");
    assert.ok(wall >= 1000, `the bound must hold the wedged guard open for its window — took ${wall}ms`);
    assert.ok(wall < 15000, `the watchdog must kill the wedged guard near its 1s bound — took ${wall}ms`);
    assert.match(cacheBody(h.dir), /^attempt=\d+\n$/, "a killed auth guard leaves attempt only");
    assert.equal(existsSync(join(h.dir, `${CACHE_REL}.lock`)), false, "and the lock is released");
    assert.deepEqual(logLines(h.ghLog, "releases/latest"), [], "the release fetch never runs while the guard is wedged");
  } finally {
    h.cleanup();
  }
});

test("#565 a wedged gh auth status guard falls through to the bounded curl arm inside its bound", () => {
  const h = moduleHarness({ stubs: [["gh", GH_STUB], ["curl", CURL_STUB]], env: { GH_AUTH_MODE: "hang", GITLEAKS_PIN_FETCH_TIMEOUT: "1" } });
  try {
    const t0 = Date.now();
    const r = h.run("gitleakspin_refresh");
    const wall = Date.now() - t0;
    assert.equal(r.status, 0, r.stderr);
    assert.ok(wall < 15000, `the fallback must stay inside the guard's 1s bound — took ${wall}ms`);
    assert.match(cacheBody(h.dir), /^attempt=\d+\nlatest=v8\.31\.0\n$/, "the curl arm answers after the wedged guard is killed");
    assert.equal(logLines(h.ghLog, "releases/latest").length, 0, "the gh release fetch never runs");
    assert.equal(logLines(h.glLog, "releases/latest").length, 1, "exactly one curl call");
  } finally {
    h.cleanup();
  }
});
