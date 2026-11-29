import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { writeStampValues } from "../../../harness/lib/stampvalues.mjs";
import { cpTree } from "../../../harness/lib/cptree.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const LIB = resolve(ROOT, "bin", "lib", "launcherlib.sh");
const LOCK = '{"lockfileVersion":3}\n';
const LOCK_SHA = "d8d6ad4f6e5e6e8c1a5f3f2a0b1b0f33";

function fixture({ label, baked }) {
  const dir = mkdtempSync(join(tmpdir(), "launcherdeps-"));
  const libdir = join(dir, "bin", "lib");
  mkdirSync(join(libdir, "image"), { recursive: true });
  for (const m of ["launcherlib", "envcheck", "nodedeps", "tsname", "repowisepin", "image/imagebuild", "image/pimirror"]) copyFileSync(resolve(ROOT, "bin", "lib", `${m}.sh`), join(libdir, `${m}.sh`));
  for (const lib of ["envchecklib", "image/pimirrorlib", "image/imagebuildlib"]) cpTree(resolve(ROOT, "bin", "lib", lib), join(libdir, lib), { recursive: true });
  writeStampValues(join(libdir, "image/pimirrorlib"));
  writeFileSync(join(dir, "package-lock.json"), LOCK);
  const stub = join(dir, "stub");
  mkdirSync(stub);
  writeFileSync(join(stub, "docker"), [
    "#!/bin/sh",
    'echo "$*" >> "$DOCKER_LOG"',
    'case "$1 $2" in',
    '  "image inspect") case "$*" in *Config.Labels*) printf "%s\\n" "$LABEL" ;; esac; exit 0 ;;',
    '  "run --pull=never") printf "%s\\n" "$BAKED"; exit 0 ;;',
    "esac",
    "exit 0",
  ].join("\n"));
  chmodSync(join(stub, "docker"), 0o755);
  const env = { ...process.env, PATH: `${stub}:${process.env.PATH}`, DOCKER_LOG: join(dir, "docker.log"), LABEL: label, BAKED: baked };
  return { dir, env };
}

const check = (f) => spawnSync("bash", ["-c", `set -euo pipefail; cd ${JSON.stringify(f.dir)}; source ${JSON.stringify(LIB)}; launcher_deps_check img:1`], { encoding: "utf8", env: f.env });
const hash = () => spawnSync("sha256sum", { input: LOCK, encoding: "utf8" }).stdout.split(" ")[0];

test("#896 a lockfile that differs from the image label and baked marker refuses with a one-line rebuild remedy and starts no build", () => {
  const f = fixture({ label: LOCK_SHA, baked: LOCK_SHA });
  try {
    const r = check(f);
    assert.equal(r.status, 1);
    assert.equal(r.stderr.trim().split("\n").length, 1, r.stderr);
    assert.match(r.stderr, /rebuild the image: bin\/afk\.sh --rebuild/);
    assert.doesNotMatch(readFileSync(f.env.DOCKER_LOG, "utf8"), /^build/m, "no docker build ran");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#896 a matching label passes without a container run", () => {
  const f = fixture({ label: hash(), baked: "" });
  try {
    const r = check(f);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(readFileSync(f.env.DOCKER_LOG, "utf8"), /^run/m);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#896 a current baked marker with no label restamps the label instead of refusing", () => {
  const f = fixture({ label: "", baked: hash() });
  try {
    const r = check(f);
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(f.env.DOCKER_LOG, "utf8"), /^commit --change LABEL /m, "the label is committed onto the image");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});
