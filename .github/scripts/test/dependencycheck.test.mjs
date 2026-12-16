import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { compareVersions, allows } from "../../../.github/scripts/semver.mjs";
import { withNpmCache } from "../../../.github/scripts/dependency-check.mjs";
import { baseWorld, calls, cleanUp, run, dependencySandbox, stubEnv, ticket, writes } from "./dependencycheckharness.mjs";

const NOW_MS = Date.UTC(2026, 0, 15, 12, 0, 0);

const overrideTmpDir = (dir) => { const was = process.env.TMPDIR; process.env.TMPDIR = dir; return () => { if (was === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = was; }; };

test("#1445: a GitHub release read decides current or stale, tag prefix and all", () => {
  const dir = dependencySandbox();
  try {
    const world = baseWorld();
    world.reads["repos/sharkdp/fd/releases/latest"] = { body: { tag_name: "v10.5.2", published_at: "2020-01-01T00:00:00Z" } };
    const r = run(dir, world);
    assert.equal(r.status, 0, r.verdict);
    assert.match(r.stdout, /stale fd — pinned 10\.5\.0, latest v10\.5\.2 \(the pin is exact, so no range applies\)/, "a v-prefixed tag is compared by semver, not by byte");
    assert.doesNotMatch(r.stdout, /stale rg|unreadable rg/, "ripgrep reading its own pin is current, never stale");
    assert.equal(compareVersions("v10.5.2", "10.5.0"), 1, "the prefix is normalised before the compare");
    assert.equal(compareVersions("v0.27.2", "0.27.2"), 0, "two spellings of one version are one version");
    assert.equal(compareVersions("0.12.0", "0.19.0"), -1);
    assert.equal(compareVersions("1.0.0-alpha.10", "1.0.0-alpha.9"), 1, "prerelease identifiers compare by number, not by byte");
    assert.equal(compareVersions("1.0.0-rc.1", "1.0.0"), -1, "a prerelease sits below its release");
  } finally {
    cleanUp(dir);
  }
});

test("#1445: an npm row is judged against its lockfile pin and reports whether the declared range still allows the release", () => {
  const dir = dependencySandbox();
  try {
    const world = baseWorld();
    assert.match(run(dir, world).stdout, /8 row\(s\) — 5 current, 0 stale/, "a tree reading its own pins is all current");
    world.npm["pkg-exact"] = { body: "1.2.0\n" };
    world.npm["pkg-ranged"] = { body: "1.4.0\n" };
    const r = run(dir, world);
    assert.equal(r.status, 0, r.verdict);
    assert.match(r.stdout, /stale pkg-exact — pinned 1\.0\.0, latest 1\.2\.0 \(the declared range excludes it\)/, "an exact pin leaves no room, so any move excludes the release");
    assert.match(r.stdout, /stale pkg-ranged .* \(the declared range still allows it\)/, "^1.0.0 still allows 1.4.0, so this move needs the range widened, not a bump");
  } finally {
    cleanUp(dir);
  }
});

test("#1445: allows() reads a declared range the way npm reads it — a caret, a floor, a tilde and an open star", () => {
  assert.equal(allows("^1.0.0", "1.4.0"), true);
  assert.equal(allows("^1.0.0", "2.0.0"), false);
  assert.equal(allows("^0.12.0", "0.19.0"), false, "a caret on a 0.x range allows the patch line only — the reason npm outdated reads clean here");
  assert.equal(allows("^0.12.0", "0.12.9"), true);
  assert.equal(allows("1.0.0", "1.0.1"), false);
  assert.equal(allows(">=1.0.0", "1.4.0"), true, "a floor range is not an equality");
  assert.equal(allows(">=1.0.0", "0.9.0"), false);
  assert.equal(allows("~1.2.0", "1.2.9"), true);
  assert.equal(allows("~1.2.0", "1.3.0"), false);
  assert.equal(allows("*", "1.4.0"), true, "an open range allows anything readable");
});

test("#1445: a declared-uncheckable row is reported every run and exits 0 — the #1403 lesson", () => {
  const dir = dependencySandbox();
  try {
    const r = run(dir, baseWorld());
    assert.equal(r.status, 0, r.verdict);
    assert.match(r.stdout, /unchecked repowise — its pin is a PyPI version and PyPI is unreachable/);
    assert.match(r.stdout, /unchecked gitleaks/);
    assert.match(r.stdout, /unchecked pi — external row — its pin is PI_CLI_PKG/, "a row this checker cannot read is declared, never dropped in silence");
    assert.match(r.stdout, /3 declared uncheckable/);
    const asked = calls(dir).filter((c) => c[0] === "npm").map((c) => c[2]);
    assert.deepEqual(asked.sort(), ["pkg-exact", "pkg-ranged"], "an unchecked row is never read");
    assert.equal(calls(dir).some((c) => c[0] === "api" && /gitleaks|repowise|\/pi\b/.test(c[1])), false);
  } finally {
    cleanUp(dir);
  }
});

test("#1445: a 403, a proxy refusal, an empty payload and a malformed one are unreadable — exit 1, and the rest of the tree still gets judged", () => {
  const dir = dependencySandbox();
  try {
    const cases = {
      "a 403": { status: 1, stderr: "gh: Forbidden (HTTP 403)\n" },
      "a proxy refusal": { body: "egressproxy: method POST is not allowed on this route\n" },
      "an empty payload": { body: "" },
      "a malformed payload": { body: "{not json" },
    };
    for (const [label, hit] of Object.entries(cases)) {
      const world = baseWorld();
      world.reads["repos/benomahony/zanity/releases/latest"] = hit;
      world.npm["pkg-exact"] = { body: "1.2.0\n" };
      const r = run(dir, world);
      assert.equal(r.status, 1, `${label} must exit 1, never read as a clean tree`);
      assert.match(r.stdout, /unreadable zanity/, `${label} names its row`);
      assert.match(r.stdout, /stale pkg-exact/, `${label} does not suppress the rows after it`);
      assert.match(r.stdout, /1 unreadable/);
    }
    const npmCases = {
      "a 403": { body: "npm error 403 Forbidden\n", status: 1, stderr: "npm error code E403\n" },
      "a proxy refusal": { body: "egressproxy: method POST is not allowed on this route\n" },
      "an empty payload": { body: "" },
      "a malformed payload": { body: "{not json" },
    };
    for (const [label, hit] of Object.entries(npmCases)) {
      const world = baseWorld();
      world.npm["pkg-exact"] = hit;
      world.npm["pkg-ranged"] = { body: "1.4.0\n" };
      const r = run(dir, world);
      assert.equal(r.status, 1, `npm: ${label} must exit 1`);
      assert.match(r.stdout, /unreadable pkg-exact/, `npm: ${label} names its row`);
      assert.match(r.stdout, /stale pkg-ranged/, `npm: ${label} does not suppress the rows after it`);
    }
  } finally {
    cleanUp(dir);
  }
});

test("#1464: the npm rows carry a writable cache, so a read-only $HOME never blanks them into unreadable", () => {
  const dir = dependencySandbox();
  try {
    const world = baseWorld();
    world.npm["pkg-exact"] = { body: "1.2.0\n" };
    const roHome = join(dir, "ro-home");
    mkdirSync(roHome, { recursive: true });
    chmodSync(roHome, 0o555);
    const env = { ...stubEnv(dir), HOME: roHome };
    delete env.npm_config_cache;
    const r = run(dir, world, ["--dry-run"], env);
    assert.equal(r.status, 0, r.verdict);
    assert.match(r.stdout, /8 row\(s\) — 4 current, 1 stale, 0 in soak, 3 declared uncheckable, 0 unreadable/);
    assert.match(r.stdout, /stale pkg-exact/, "the npm row is a real read even with $HOME read-only");
    assert.doesNotMatch(r.stdout, /dependency-check: unreadable/);
    const mine = join(dir, "my-cache");
    mkdirSync(mine);
    const kept = withNpmCache({ npm_config_cache: mine }, (e) => { assert.equal(existsSync(mine), true, "the caller's cache is there for the read"); return e.npm_config_cache; });
    assert.equal(kept, mine, "a cache the environment already set is honored");
    assert.equal(existsSync(mine), true, "and is never removed — the checker only removes the directory it made");
  } finally {
    chmodSync(join(dir, "ro-home"), 0o755);
    cleanUp(dir);
  }
});

test("#1470: every run reads npm through a cache of its own, and no run leaves one behind", (t) => {
  const dir = dependencySandbox();
  const under = mkdtempSync(join(tmpdir(), "dependency-check-tmp-"));
  const restoreTmp = overrideTmpDir(under);
  t.after(() => {
    restoreTmp();
    cleanUp(dir);
    cleanUp(under);
  });
  let named = "";
  const readable = withNpmCache({}, (e) => { named = e.npm_config_cache; return existsSync(e.npm_config_cache); });
  assert.equal(readable, true, "the cache exists for the duration of the read");
  assert.ok(named.startsWith(join(under, "dependency-check-npm-cache-")), `the cache lives under tmpdir(), got ${named}`);
  assert.equal(existsSync(named), false, "and is gone when the run ends, so no later run reads a warm cache as the registry's answer");
  assert.notEqual(named, withNpmCache({}, (e) => e.npm_config_cache), "two runs never share one cache directory");

  let thrown = "";
  assert.throws(() => withNpmCache({}, (e) => { thrown = e.npm_config_cache; throw new Error("the manifest could not be read"); }), /manifest/);
  assert.equal(existsSync(thrown), false, "the cleanup covers an early throw, not only the clean path");

  const before = readdirSync(under);
  const r = run(dir, baseWorld(), ["--dry-run"], { ...stubEnv(dir), TMPDIR: under });
  assert.equal(r.status, 0, r.verdict);
  assert.deepEqual(readdirSync(under), before, "a whole run takes its cache with it");
});

test("#1445: a release inside the soak window is held, not proposed — but a current pin still reads current", () => {
  const dir = dependencySandbox();
  try {
    const fresh = new Date(NOW_MS - 3600_000).toISOString();
    const world = baseWorld();
    world.reads["repos/benomahony/zanity/releases/latest"] = { body: { tag_name: "v0.7.22", published_at: fresh } };
    const held = run(dir, world, ["--now", String(NOW_MS)]);
    assert.equal(held.status, 0, held.verdict);
    assert.match(held.stdout, /held zanity — released .* inside the 24h soak window/);
    assert.match(held.stdout, /1 in soak/);

    const gone = run(dir, world, ["--now", String(NOW_MS), "--soak-hours", "0"]);
    assert.equal(gone.status, 0, gone.verdict);
    assert.match(gone.stdout, /stale zanity/, "with no window the same release is a finding");

    const current = baseWorld();
    current.reads["repos/benomahony/zanity/releases/latest"] = { body: { tag_name: "v0.7.19", published_at: fresh } };
    const r = run(dir, current, ["--now", String(NOW_MS), "--soak-hours", "48"]);
    assert.match(r.stdout, /0 in soak/, "a row whose pin is current is current even inside the window — its ticket must be able to close");
    assert.doesNotMatch(r.stdout, /held zanity/);
    current.tickets = [ticket(51, "zanity", { version: "0.7.18" })];
    assert.equal(run(dir, current, ["--now", String(NOW_MS), "--soak-hours", "48"]).status, 0, "the run still exits 0");
    assert.equal(writes(dir, "close").length, 1, "so the standing ticket closes on that read");
  } finally {
    cleanUp(dir);
  }
});
