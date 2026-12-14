import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { GATE, REPAIR, gateFixture, cleanEnv } from "../gatefixture.mjs";
import { cleanEnv as envHalf } from "../cezarenv.mjs";

const LIBDIR = "vito/cezar/lib";

function treeUnder(root, dir = root) {
  const pending = [dir];
  const files = [];
  while (pending.length > 0) {
    const current = pending.pop();
    for (const e of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, e.name);
      if (e.isDirectory()) pending.push(full);
      else files.push(relative(root, full));
    }
  }
  return files.sort();
}

test("the default fixture lays down the gate script and the six gate libs, in the layout the suites build by hand", () => {
  const root = gateFixture();
  const expected = [GATE, ...["gate-common.sh", "gate-preflight.sh", "gate-env.sh", "gate-slots.sh", "gate-lazybase.sh", "gate-load.sh"].map((l) => `${LIBDIR}/${l}`)].sort();
  const got = treeUnder(root);
  assert.deepEqual(got, expected, `fixture tree ${JSON.stringify(got)} is not the hand-built layout ${JSON.stringify(expected)}`);
});

test("the fixture's default lib list is exactly the gate-*.sh modules the repository ships", () => {
  const shipped = readdirSync(LIBDIR).filter((f) => f.startsWith("gate-") && f.endsWith(".sh")).sort();
  const copied = treeUnder(gateFixture()).filter((f) => f.startsWith(`${LIBDIR}/`)).map((f) => f.slice(LIBDIR.length + 1)).sort();
  assert.deepEqual(copied, shipped, `copied libs ${JSON.stringify(copied)} are not the shipped gate libs ${JSON.stringify(shipped)}`);
});

test("a suite that asks for one script and one lib gets exactly those, so a partial fixture stays partial", () => {
  const root = gateFixture({ scripts: [REPAIR], libs: ["gate-common.sh"], dirs: ["tmp"], files: { "tmp/fork.sha": "abc\n" } });
  const got = treeUnder(root);
  assert.deepEqual(got, [REPAIR, "tmp/fork.sha", `${LIBDIR}/gate-common.sh`].sort(), `partial fixture tree ${JSON.stringify(got)} over- or under-copies`);
});

test("the fixture creates the dirs and writes the files a suite names, a value or a function of the root", () => {
  const root = gateFixture({ dirs: [".github/scripts", "tmp"], files: { "tmp/step-baseline.txt": "", ".github/scripts/verify-local.sh": (r) => `echo x >> "${join(r, "counter")}"\n` } });
  assert.equal(readdirSync(join(root, ".github", "scripts")).join(), "verify-local.sh", "verify-local.sh is missing from .github/scripts, which holds " + readdirSync(join(root, ".github", "scripts")).join());
  assert.equal(readdirSync(join(root, "tmp")).join(), "step-baseline.txt", "step-baseline.txt is missing from tmp, which holds " + readdirSync(join(root, "tmp")).join());
  assert.equal(readFileSync(join(root, ".github", "scripts", "verify-local.sh"), "utf8"), `echo x >> "${join(root, "counter")}"\n`, "a function value is not written with the root it was given");
});

test("the fixture re-exports the env half rather than copying it, so one idle-load cache serves every suite", () => {
  assert.equal(cleanEnv, envHalf, `gatefixture's cleanEnv ${cleanEnv.name} is not cezarenv's ${envHalf.name}`);
});
