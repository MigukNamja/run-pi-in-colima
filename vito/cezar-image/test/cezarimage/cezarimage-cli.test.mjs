import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { scratchDir } from "../../../../harness/lib/tmpsweep.mjs";

const CLI = resolve(import.meta.dirname, "../../src/cezarimage/cezarimage-cli.mjs");
const TREE = resolve(import.meta.dirname, "../..");
const SHA = "c".repeat(40);
const TAG = "cezar-image:cli-test";

function fakeBin({ dockerExit }) {
  const dir = scratchDir("cezarimage-cli-bin-", { cleanup: true });
  const write = (name, body) => {
    const file = join(dir, name);
    writeFileSync(file, body);
    chmodSync(file, 0o755);
  };
  write("git", `#!/bin/sh\n[ "$1" = "-C" ] && shift 2\ncase "$1" in\n  rev-parse) echo "${SHA}" ;;\n  archive) head -c 10240 /dev/zero ;;\nesac\n`);
  write("docker", `#!/bin/sh\nexit ${dockerExit}\n`);
  return dir;
}

const runCli = (bin, args) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });

test("a build docker refuses names the tag it was building and the step to rerun", () => {
  const r = runCli(fakeBin({ dockerExit: 3 }), [SHA, TREE, TAG]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, new RegExp(`docker build of ${TAG} exited 3`));
  assert.match(r.stderr, /rerun build\.sh/);
});

test("a build docker accepts is reported with the tag it built", () => {
  const r = runCli(fakeBin({ dockerExit: 0 }), [SHA, TREE, TAG]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), `built ${TAG}`);
});
