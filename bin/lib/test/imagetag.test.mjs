import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const INSTALLER = resolve(ROOT, "bin", "init-repo.sh");

function derivationBlock(src) {
  const lines = src.split("\n");
  const start = lines.findIndex((l) => l.startsWith('IMAGE_NAME="$(printf'));
  assert.ok(start >= 0, "installer must define IMAGE_NAME from the repo basename");
  const end = lines.findIndex((l, i) => i > start && l.startsWith("IMAGE_AFK="));
  assert.ok(end > start, "installer must define IMAGE_AFK after IMAGE_NAME");
  return lines.slice(start, end + 1).join("\n");
}

function derive(dir) {
  const block = derivationBlock(readFileSync(INSTALLER, "utf8"));
  const script = [
    'die() { printf "REFUSAL: %s\\n" "$*" >&2; exit 9; }',
    `REPO=${JSON.stringify(dir)}`,
    block,
    'printf "%s\\n" "$IMAGE_NAME"',
  ].join("\n");
  const r = spawnSync("bash", ["-c", script], { encoding: "utf8" });
  return { status: r.status, out: r.stdout.trim(), err: r.stderr };
}

const DOCKER_TAG = /^[a-z0-9_][a-z0-9._-]{0,127}$/;

test("#121: derived image tags are docker-valid for hostile repo dir names", () => {
  const base = mkdtempSync(join(tmpdir(), "imagetag-"));
  try {
    for (const name of ["-repo", ".repo", "+repo", "_repo", "9repo", "My.Proj-1", "a".repeat(200)]) {
      const dir = join(base, name);
      mkdirSync(dir, { recursive: true });
      const r = derive(dir);
      assert.equal(r.status, 0, `derivation failed for ${JSON.stringify(name)}: ${r.err}`);
      assert.match(
        r.out,
        DOCKER_TAG,
        `basename ${JSON.stringify(name)} must yield a docker-valid tag (got ${JSON.stringify(r.out)})`,
      );
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("#121: a basename with no usable character is refused, naming the derivation", () => {
  const base = mkdtempSync(join(tmpdir(), "imagetag-"));
  try {
    const dir = join(base, "----");
    mkdirSync(dir, { recursive: true });
    const r = derive(dir);
    assert.equal(r.status, 9, "a basename that sanitizes to nothing must be refused, not built");
    assert.match(r.err, /image tag/, "the refusal names the derivation");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
