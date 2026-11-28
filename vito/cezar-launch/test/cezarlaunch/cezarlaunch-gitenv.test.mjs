import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { githubUrlOf, gitConfigParameters } from "../../src/cezarlaunch/cezarlaunch-gitenv.mjs";
import { createArgs } from "../../src/cezarlaunch/cezarlaunch-args.mjs";

test("a GitHub remote becomes the canonical https URL and credentials and proxies are dropped", () => {
  const want = "https://github.com/o/r.git";
  for (const r of ["https://github.com/o/r", "https://github.com/o/r.git\n", "git@github.com:o/r.git", "ssh://git@github.com/o/r.git", "https://user:tok@github.com/o/r.git"]) assert.equal(githubUrlOf(r), want, r);
});

test("anything that is not a plain github.com repo yields no URL", () => {
  for (const r of ["", undefined, "/seed/seed.bundle", "https://ghrwproxy:8443/o/r.git", "https://github.com:8443/o/r.git", "https://evil.com/github.com/o/r", "https://github.com/o/../r", "https://github.com/o/r/extra", "https://github.com/o/r.git'x"]) assert.equal(githubUrlOf(r), null, String(r));
});

test("safe.directory names exactly the clone target, never a wildcard", () => {
  const p = gitConfigParameters({ cloneTarget: "/work/r", remote: "https://github.com/o/r.git" });
  assert.ok(p.startsWith("'safe.directory'='/work/r' "));
  assert.ok(!p.includes("'*'"));
});

test("without a GitHub remote only safe.directory and the seed push block are set", () => {
  const p = gitConfigParameters({ cloneTarget: "/work/r", remote: "" });
  assert.ok(!p.includes("insteadOf'='/seed") && !p.includes("https://github.com"));
  assert.ok(p.includes("pushInsteadOf'='/seed/seed.bundle'"));
});

test("the variable reaches the cockpit container and carries no key-shaped name", () => {
  const gitConfig = gitConfigParameters({ cloneTarget: "/work/r", remote: "git@github.com:o/r.git" });
  const a = createArgs({ name: "n", tag: "t", network: "net", proxyEnv: {}, caMount: "/c:/ca:ro", dataMounts: [], cloneDir: "/h/clone", cloneTarget: "/work/r", gitConfig });
  assert.ok(a.includes(`GIT_CONFIG_PARAMETERS=${gitConfig}`));
  assert.ok(!/KEY|TOKEN|SECRET|PASSWORD/i.test("GIT_CONFIG_PARAMETERS"));
});

test("real git: origin reads as GitHub, the clone is trusted, and a push has no local block", () => {
  const dir = mkdtempSync(join(tmpdir(), "gitenv-"));
  const g = (cwd, args, env = {}) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", ...env } });
  const src = join(dir, "src");
  mkdirSync(src);
  g(src, ["init", "-q"]);
  g(src, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"]);
  const bundle = join(dir, "seed.bundle");
  g(src, ["bundle", "create", bundle, "--all"]);
  const clone = join(dir, "clone");
  g(dir, ["clone", "-q", bundle, clone]);
  const params = gitConfigParameters({ cloneTarget: clone, remote: "https://github.com/o/r" }).replaceAll("/seed/seed.bundle", bundle);
  const env = { GIT_CONFIG_PARAMETERS: params, HTTPS_PROXY: "http://127.0.0.1:1" };
  assert.equal(g(clone, ["remote", "get-url", "origin"], env).trim(), "https://github.com/o/r.git");
  assert.ok(params.includes("'http.https://github.com/.extraHeader'='Authorization: Basic placeholder'"));
  assert.ok(!params.includes("pushblocked"));
  const noRemote = gitConfigParameters({ cloneTarget: clone, remote: "" }).replaceAll("/seed/seed.bundle", bundle);
  assert.throws(() => g(clone, ["push", "origin", "HEAD"], { GIT_CONFIG_PARAMETERS: noRemote }), /pushblocked/);
});
