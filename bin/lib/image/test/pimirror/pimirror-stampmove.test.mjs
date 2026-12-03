import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { probe, sandboxRoot } from "../../../../../harness/lib/stampvalues.mjs";

const OLD_AFK_STAMP = "ad25ab8f87f5f04c9bd713a8d9c6e69aef21b31afbd5e7bebc1e5bacd0b93c37";
const PIMIRROR = resolve(import.meta.dirname, "..", "..", "pimirror.sh");

test("a consumer rendered before the image modules moved is told to re-run bin/init-repo.sh", () => {
  const root = sandboxRoot();
  try {
    const [, afk] = probe(root).stdout.split("\n");
    assert.notEqual(afk, OLD_AFK_STAMP);
    const script = `source ${PIMIRROR}; printf '# render stamp: tpl x sha256:${OLD_AFK_STAMP} — t\\n' > "$1"; pimirror_stamp_ok "$1" "$2"`;
    const f = resolve(root, "old.Dockerfile");
    const r = spawnSync("bash", ["-c", script, "x", f, afk], { encoding: "utf8" });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /run bin\/init-repo\.sh/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
