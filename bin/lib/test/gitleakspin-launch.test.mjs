/**
 * Seam: bin/lib/test/gitleakspin-launch.test.mjs — the launchers' contract: the notice prints
 * from the cache with zero network calls and never reaches the child, the probe arms
 * make zero calls even with a stale pin cached, a never-answering network still
 * completes promptly because the refresh is backgrounded and bounded, a wedged gh auth
 * status guard (#565) never holds the launcher, and the notice rides the launcher's
 * stdout only — never the child's env, stdin, or argv (#498).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { CACHE_REL, NOW, NOTICE_LINE, seedCache, cacheBody, logLines } from "./gitleakspin-helpers.mjs";
import { launcherSandbox, launchLauncher } from "./gitleakspin-launchers.mjs";

const walkFiles = (root) => {
  const out = [];
  const walk = (d) => {
    for (const f of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, f.name);
      if (f.isDirectory()) walk(p);
      else out.push(p);
    }
  };
  if (existsSync(root)) walk(root);
  return out;
};

test("#498 the launchers print the notice from the cache with zero network calls, and the notice never reaches the child", () => {
  const dir = launcherSandbox();
  try {
    seedCache(dir, NOW(), "v8.99.9");
    const t = launchLauncher(dir, "tui.sh");
    assert.equal(t.status, 0, `tui.sh: ${t.stderr}`);
    const notice = NOTICE_LINE("8.30.1", "v8.99.9");
    assert.equal((t.stdout.match(new RegExp(notice.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")) || []).length, 1, `the notice prints exactly once on the launcher's own stdout; got:\n${t.stdout}`);
    assert.deepEqual(logLines(join(dir, "gh.log"), "releases/latest"), [], "a cached answer makes no network call");
    assert.equal(existsSync(join(dir, "gl.log")), false, "no curl arm call either");
    assert.match(cacheBody(dir), /latest=v8\.99\.9/, "the cache is untouched by a cached notice");

    const a = launchLauncher(dir, "afk.sh");
    assert.equal(a.status, 0, `afk.sh: ${a.stderr}`);
    assert.ok(a.stdout.includes(notice), `afk.sh prints the notice on its own stdout; got:\n${a.stdout}`);
    assert.deepEqual(logLines(join(dir, "gh.log"), "releases/latest"), [], "afk.sh likewise makes no network call");
    const leaked = walkFiles(join(dir, ".sandcastle", "logs")).filter((p) => readFileSync(p, "utf8").includes("gitleaks: pinned"));
    assert.deepEqual(leaked, [], "the notice must not leak through the run's tee chains into the human log");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#498 the launcher probe arms make zero calls and print no notice, even with a stale pin cached", () => {
  const dir = launcherSandbox();
  try {
    seedCache(dir, NOW(), "v8.99.9");
    const beforeProbe = cacheBody(dir);
    const t0 = Date.now();
    const p = launchLauncher(dir, "afk.sh", { args: ["--preflight"], env: { GH_MODE: "hang" } });
    assert.equal(p.status, 0, `afk.sh --preflight: ${p.stderr}`);
    assert.ok(p.stdout.includes("AFK preflight: OK"), p.stdout);
    assert.ok(Date.now() - t0 < 15000, "the probe arm must not have hung on the network");
    assert.ok(!p.stdout.includes("gitleaks:"), "no notice on the probe arm");
    assert.deepEqual(logLines(join(dir, "gh.log"), "releases/latest"), [], "the probe arm makes no release call");
    assert.equal(cacheBody(dir), beforeProbe, "no cache write on the probe arm");

    const t = launchLauncher(dir, "tui.sh", { args: ["--preflight"], env: { GH_MODE: "hang" } });
    assert.equal(t.status, 0, `tui.sh --preflight: ${t.stderr}`);
    assert.ok(t.stdout.includes("TUI preflight: OK"), t.stdout);
    assert.ok(!t.stdout.includes("gitleaks:"), "no notice on the tui probe arm");
    assert.deepEqual(logLines(join(dir, "gh.log"), "releases/latest"), [], "the tui probe arm makes no release call");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#892 a launch makes no release-tag fetch, with or without a cache, even on a hanging network", () => {
  const dir = launcherSandbox();
  try {
    for (const [name, env] of [["tui.sh", { GH_MODE: "hang" }], ["afk.sh", { GH_MODE: "hang" }], ["tui.sh", { GH_AUTH_MODE: "hang" }]]) {
      const t0 = Date.now();
      const r = launchLauncher(dir, name, { env });
      assert.equal(r.status, 0, `${name}: ${r.stderr}`);
      assert.ok(Date.now() - t0 < 5000, `${name} must not wait on the network`);
      assert.ok(!r.stdout.includes("gitleaks:"), "no cache, no claim — silence");
    }
    assert.deepEqual(logLines(join(dir, "gh.log"), "releases/latest"), [], "no gh release call");
    assert.equal(existsSync(join(dir, "gl.log")), false, "no curl arm call");
    assert.equal(cacheBody(dir), null, "no cache written by a launch");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#498 stream containment: the notice rides the launcher's stdout only — never the child's env, stdin, or argv", () => {
  const dir = launcherSandbox();
  try {
    seedCache(dir, NOW(), "v8.99.9");
    const stdinDump = join(dir, "stdin.dump");
    const envDump = join(dir, "env.dump");
    const t = launchLauncher(dir, "tui.sh", {
      env: { NPX_ENV_DUMP: envDump, NPX_STDIN_DUMP: stdinDump },
      input: "STDIN-MARKER\n",
    });
    assert.equal(t.status, 0, t.stderr);
    assert.ok(t.stdout.includes(NOTICE_LINE("8.30.1", "v8.99.9")), "the notice is on the launcher's stdout");
    const dump = readFileSync(envDump, "utf8");
    assert.doesNotMatch(dump, /^GITLEAKS_/m, "no gitleaks variable is exported into the child environment");
    assert.ok(!dump.includes("gitleaks: pinned"), "the notice text is in no environment value");
    const childStdin = readFileSync(stdinDump, "utf8");
    assert.ok(childStdin.includes("STDIN-MARKER"), "fixture: the stdin capture must have worked");
    assert.ok(!childStdin.includes("gitleaks:"), "the child's stdin carries no notice");
    assert.ok(!readFileSync(join(dir, "npx.log"), "utf8").includes("gitleaks:"), "the child's argv carries no notice");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
