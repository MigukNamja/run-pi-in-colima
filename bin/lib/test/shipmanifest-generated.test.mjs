import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { HEX_A, HEX_B, ROOT, STALE } from "../../../harness/lib/shiptopo.mjs";

test("pimirror_stamp_derive fails closed on a present-but-partial values file and tolerates an absent one", () => {
  const dir = mkdtempSync(join(tmpdir(), "shiptopo-derive-"));
  try {
    const call = (values) => spawnSync("bash", ["-c", `source ${JSON.stringify(join(ROOT, "bin", "lib", "image", "pimirrorlib", "stamp.sh"))}\npimirror_stamp_derive ${JSON.stringify(dir)} ${JSON.stringify(values)} || exit 3\necho "[$PIMIRROR_TPL_SHA_DOCKERFILE][$PIMIRROR_TPL_SHA_DOCKERFILE_AFK]"`], { encoding: "utf8" });
    let r = call(join(dir, "absent.sh"));
    assert.equal(r.status, 0);
    assert.equal(r.stdout.trim(), "[][]");
    writeFileSync(join(dir, "partial.sh"), `PIMIRROR_TPL_SHA_DOCKERFILE="${HEX_A}"\n`);
    r = call(join(dir, "partial.sh"));
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /empty or partial stamp values/);
    writeFileSync(join(dir, "empty.sh"), "\n");
    assert.notEqual(call(join(dir, "empty.sh")).status, 0);
    writeFileSync(join(dir, "full.sh"), STALE);
    r = call(join(dir, "full.sh"));
    assert.equal(r.status, 0);
    assert.equal(r.stdout.trim(), `[${HEX_A}][${HEX_B}]`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const READERS = ["bin/lib/slice/shipmanifest.sh", "bin/lib/slice/shipmanifestlib/generated.sh", "bin/lib/test/shipmanifest-generated.test.mjs"];

function mentions(dir) {
  const base = join(ROOT, dir);
  const pruned = (p) => p.split("/").some((s) => s === "node_modules" || s === ".git");
  const kept = (e) => !e.isDirectory() && /\.(sh|mjs|mts|tpl|yml)$/.test(e.name) && !pruned(relative(base, e.parentPath));
  const candidates = readdirSync(base, { recursive: true, withFileTypes: true }).filter(kept).map((e) => join(e.parentPath, e.name));
  return candidates.filter((p) => readFileSync(p, "utf8").includes("SHIPMANIFEST_GENERATED")).map((p) => relative(ROOT, p));
}

test("SHIPMANIFEST_GENERATED is read only inside shipmanifest_required", () => {
  assert.deepEqual(mentions("bin").toSorted(), READERS.filter((f) => f.startsWith("bin/")).toSorted(), "the walk reaches every known reader under bin, so an empty result means a clean tree and not a broken scan");
  const found = ["bin", "test", ".github"].flatMap((d) => mentions(d)).filter((f) => !READERS.includes(f));
  assert.deepEqual(found, [], "only the declaration and shipmanifestlib/generated.sh may mention the array");
  const owner = readFileSync(join(ROOT, READERS[0]), "utf8").split("\n").filter((l) => l.includes("SHIPMANIFEST_GENERATED"));
  assert.equal(owner.length, 1, "the owner file only declares it");
  const body = readFileSync(join(ROOT, READERS[1]), "utf8").match(/^shipmanifest_required\(\) \{\n[\s\S]*?^\}/m)[0];
  const all = readFileSync(join(ROOT, READERS[1]), "utf8").split("SHIPMANIFEST_GENERATED").length - 1;
  assert.equal(body.split("SHIPMANIFEST_GENERATED").length - 1, all, "every read lives inside shipmanifest_required");
  assert.equal(all, 2, "the one expansion (guarded form names it twice)");
});
