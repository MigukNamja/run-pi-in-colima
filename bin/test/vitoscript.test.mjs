import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");
const SCRIPT = join(ROOT, "bin", "vito.sh");

function run(args, { env = process.env } = {}) {
  return spawnSync("/bin/bash", [SCRIPT, ...args], { cwd: ROOT, encoding: "utf8", timeout: 20_000, env });
}

test("bin/vito.sh is an executable entrypoint whose --help documents the one surface", () => {
  assert.ok(statSync(SCRIPT).mode & 0o111, "bin/vito.sh must carry the executable bit");
  const r = run(["--help"]);
  assert.equal(r.status, 0, `--help must exit 0: ${r.stderr}`);
  assert.match(r.stdout, /No arguments starts the Vito steward and the cockpit/, "the default mode must be documented");
  assert.match(r.stdout, /vito\/back-end\/src\/server\.mjs|steward/, "the help names what the default starts");
  assert.match(r.stdout, /--cockpit/, "--cockpit must be documented (as the accepted no-op alias)");
  assert.match(r.stdout, /VITO_STEWARD_PORT/, "the steward port env var must be documented");
  assert.match(r.stdout, /VITO_WEB_PORT/, "the web port env var must be documented");
  assert.ok(!/--static/.test(r.stdout), "--static is gone: the fixture stub is a front-end test fixture, not a launcher mode");
  assert.ok(!/has no source/.test(r.stdout), "the stale 'the back-end has no source' wording is gone");
});

test("bad usage exits 2 with a named reason", () => {
  const unknown = run(["--bogus"]);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /unknown argument '--bogus'/);
  for (const flag of ["--api-port", "--web-port", "--logs", "--spawn"]) {
    const missing = run([flag]);
    assert.equal(missing.status, 2, `${flag} without a value must exit 2`);
    assert.match(missing.stderr, new RegExp(`${flag} needs`));
  }
});

test("--cockpit is an accepted no-op alias, and the two ports must differ", () => {
  const alias = run(["--cockpit", "--bogus"]);
  assert.equal(alias.status, 2, `--cockpit must parse as a flag: ${alias.stderr}`);
  assert.match(alias.stderr, /unknown argument '--bogus'/, "the alias must be consumed, not die as unknown");
  const same = run(["--api-port", "4444", "--web-port", "4444"]);
  assert.equal(same.status, 2, `api and web ports must differ: ${same.stdout}`);
  assert.match(same.stderr, /must differ/, "the port comparison runs in the one default mode");
  const notNumber = run(["--api-port", "forty"]);
  assert.equal(notNumber.status, 2);
  assert.match(notNumber.stderr, /ports must be numbers/);
});

test("a bad steward port is refused before anything is started", () => {
  const r = run([], { env: { ...process.env, VITO_STEWARD_PORT: "not-a-port" } });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /ports must be numbers/);
  assert.match(r.stderr, /api=not-a-port/, "the refusal names the value it refused");
});

test("a host without node is refused with the preflight exit code", () => {
  const r = run([], { env: { ...process.env, PATH: "" } });
  assert.equal(r.status, 3, `a preflight refusal exits 3: ${r.stderr}`);
  assert.match(r.stderr, /node is not on PATH/);
});

test("#666 the entry sources the topic modules from its own dir; every vito function is defined exactly once across the set", () => {
  const entry = readFileSync(SCRIPT, "utf8");
  const modules = ["fail.sh", "net.sh", "proc.sh", "servers.sh", "ui.sh"];
  const defs = new Map();
  const track = (name, where) => defs.set(name, [...(defs.get(name) ?? []), where]);
  for (const m of entry.matchAll(/^([a-z][a-z0-9]*_[a-z0-9_]+)\(\)/gm)) track(m[1], "vito.sh");
  for (const f of modules) {
    const src = readFileSync(join(ROOT, "bin", "lib", "vitolib", f), "utf8");
    assert.equal(
      [...entry.matchAll(new RegExp(`^source "\\$vito_lib/${f}"$`, "gm"))].length,
      1,
      `${f} must be sourced exactly once from the entry's own dir`,
    );
    for (const m of src.matchAll(/^([a-z][a-z0-9]*_[a-z0-9_]+)\(\)/gm)) track(m[1], f);
  }
  assert.deepEqual(
    [...defs.entries()].filter(([, sites]) => sites.length > 1),
    [],
    "one definition site per vito function across entry + modules",
  );
  assert.match(entry, /vito_lib="\$here\/lib\/vitolib"/, "the lib dir anchors to the entry's own dir");
  assert.ok(!/^die\(\)/m.test(entry), "the unprefixed die is gone — refusals go through vito_die in fail.sh");
});

test("the script resolves the repo root from its own path, not the cwd", () => {
  const fromElsewhere = spawnSync("/bin/bash", [SCRIPT, "--help"], { cwd: "/", encoding: "utf8", timeout: 20_000 });
  assert.equal(fromElsewhere.status, 0);
  assert.match(fromElsewhere.stdout, /usage: bin\/vito\.sh/);
  const bytes = readFileSync(SCRIPT, "utf8");
  assert.match(bytes, /root="\$\(cd "\$here\/\.\." && pwd\)"/, "the root anchor is the script's own parent");
  assert.ok(!/\$PWD/.test(bytes), "the root must never come from $PWD");
});
