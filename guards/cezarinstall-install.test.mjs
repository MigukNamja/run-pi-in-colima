import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isolatedPath, makeFixture, run, stub } from "./cezarinstall-fixture.mjs";

function withNpm(fx) {
  const log = join(fx.base, "npm.log");
  stub(fx.bin, "npm", `echo "$@" >> "${log}"; mkdir -p node_modules; echo '{}' > node_modules/.package-lock.json`);
  return log;
}

test("install copies the workflow into .ai/cezar/workflows and runs npm ci in the target", () => {
  const fx = makeFixture();
  const log = withNpm(fx);
  rmSync(join(fx.target, "node_modules"), { recursive: true });
  const r = run(fx, []);
  const dest = join(fx.target, ".ai/cezar/workflows/afk-ticket.yaml");
  assert.equal(readFileSync(dest, "utf8"), readFileSync(join(fx.target, "vito/cezar/afk-ticket.yaml"), "utf8"));
  assert.match(readFileSync(log, "utf8"), /^ci\b/);
  assert.match(r.out, /ok\s+libs/);
});

test("a second install changes nothing: no npm ci, workflow untouched", () => {
  const fx = makeFixture();
  const log = withNpm(fx);
  rmSync(join(fx.target, "node_modules/.package-lock.json"));
  run(fx, []);
  const dest = join(fx.target, ".ai/cezar/workflows/afk-ticket.yaml");
  const before = { npm: readFileSync(log, "utf8"), mtime: statSync(dest).mtimeMs, stamp: existsSync(join(fx.target, "node_modules/.cezar-install-stamp")) };
  assert.ok(before.stamp);
  const second = run(fx, []);
  assert.equal(second.status, 0, second.out + second.err);
  assert.equal(readFileSync(log, "utf8"), before.npm);
  assert.equal(statSync(dest).mtimeMs, before.mtime);
});

test("a changed lockfile re-runs npm ci", () => {
  const fx = makeFixture();
  const log = withNpm(fx);
  rmSync(join(fx.target, "node_modules/.package-lock.json"));
  run(fx, []);
  writeFileSync(join(fx.target, "package-lock.json"), '{"changed":true}\n');
  run(fx, []);
  assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 2);
});

test("--check never writes: no workflow copy, no npm", () => {
  const fx = makeFixture();
  const log = withNpm(fx);
  const r = run(fx, ["--check"]);
  assert.equal(r.status, 1);
  assert.ok(!existsSync(join(fx.target, ".ai")));
  assert.ok(!existsSync(log));
});

test("a missing gitleaks is fetched, sha256-checked, and a bad digest installs nothing", () => {
  const fx = makeFixture();
  withNpm(fx);
  rmSync(join(fx.bin, "gitleaks"));
  stub(fx.bin, "curl", 'while [ "$#" -gt 0 ]; do [ "$1" = -o ] && out="$2"; shift; done; echo not-a-tarball > "$out"');
  const r = run(fx, [], { PATH: isolatedPath(fx) });
  assert.equal(r.status, 1);
  assert.match(r.err, /gitleaks download or sha256 check failed/);
  assert.ok(!existsSync(join(fx.bin, "gitleaks")));
  assert.match(r.out, /missing\s+gitleaks/);
});
