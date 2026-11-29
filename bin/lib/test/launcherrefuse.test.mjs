import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { writeStampValues } from "../../../harness/lib/stampvalues.mjs";
import { cpTree } from "../../../harness/lib/cptree.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const LIB = resolve(ROOT, "bin", "lib", "launcherlib.sh");

function fixture(dockerBody) {
  const dir = mkdtempSync(join(tmpdir(), "refuse-"));
  const libdir = join(dir, "bin", "lib");
  mkdirSync(join(libdir, "image"), { recursive: true });
  for (const m of ["launcherlib", "envcheck", "nodedeps", "tsname", "repowisepin", "image/imagebuild", "image/pimirror"]) copyFileSync(resolve(ROOT, "bin", "lib", `${m}.sh`), join(libdir, `${m}.sh`));
  for (const l of ["envchecklib", "image/pimirrorlib", "image/imagebuildlib"]) cpTree(resolve(ROOT, "bin", "lib", l), join(libdir, l), { recursive: true });
  writeStampValues(join(libdir, "image/pimirrorlib"));
  mkdirSync(join(dir, ".sandcastle"));
  writeFileSync(join(dir, ".sandcastle", "main.mts"), "// imageName: \"sandcastle:afk-fixture\"\n");
  writeFileSync(join(dir, ".sandcastle", "Dockerfile.afk"), "FROM base-fixture:1\n");
  writeFileSync(join(dir, ".sandcastle", "entrypoint.sh"), "#!/bin/sh\n");
  writeFileSync(join(dir, ".sandcastle", "models.json"), "{}\n");
  const bin = join(dir, "stubbin");
  mkdirSync(bin);
  writeFileSync(join(bin, "docker"), `#!/bin/sh\necho "$*" >> "${dir}/docker.log"\n${dockerBody}\n`);
  writeFileSync(join(bin, "npx"), `#!/bin/sh\necho "$*" >> "${dir}/npx.log"\nexit 0\n`);
  chmodSync(join(bin, "docker"), 0o755);
  chmodSync(join(bin, "npx"), 0o755);
  return { dir, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } };
}

function launch({ dir, env }) {
  const script = [
    "set -euo pipefail",
    `cd ${JSON.stringify(dir)}`,
    `source ${JSON.stringify(LIB)}`,
    "pimirror_stamp_ok() { return 0; }",
    "pimirror_refresh() { printf unchanged; }",
    "PIMIRROR_TPL_SHA_DOCKERFILE_AFK=stub",
    "REBUILD=0",
    "launcher_ensure_image .sandcastle/main.mts .sandcastle/Dockerfile.afk afk",
  ].join("\n");
  return spawnSync("bash", ["-c", script], { encoding: "utf8", env });
}

const calls = (dir, f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : "");

test("#891 a missing sandbox image refuses naming it, with no build and no pull", () => {
  const f = fixture('case "$*" in "image inspect base-fixture:1") exit 0;; esac\nexit 1');
  try {
    const r = launch(f);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /sandcastle:afk-fixture is missing/);
    assert.equal(calls(f.dir, "npx.log"), "");
    assert.doesNotMatch(calls(f.dir, "docker.log"), /\b(pull|build)\b/);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test("#891 a drifted image refuses with a one-line rebuild remedy and starts no build", () => {
  const f = fixture("exit 0");
  try {
    const r = launch(f);
    assert.notEqual(r.status, 0);
    const lines = r.stderr.trim().split("\n");
    assert.equal(lines.length, 1);
    assert.match(lines[0], /sandcastle:afk-fixture is out of date.*bin\/afk\.sh --rebuild/);
    assert.equal(calls(f.dir, "npx.log"), "");
    assert.doesNotMatch(calls(f.dir, "docker.log"), /\b(pull|build|rmi)\b/);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test("#891 an absent FROM base refuses naming the base and never pulls", () => {
  const f = fixture("exit 1");
  try {
    const r = launch(f);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /base image base-fixture:1 .* absent locally/);
    assert.doesNotMatch(calls(f.dir, "docker.log"), /\bpull\b/);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});
