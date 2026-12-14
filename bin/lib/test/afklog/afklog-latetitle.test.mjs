import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const AWK = resolve(import.meta.dirname, "..", "..", "..", "..", "bin", "lib", "afklog.awk");

test("#815 a ticket labeled after launch: a map line appended while the log runs shows its title on the next banner", () => {
  const dir = mkdtempSync(join(tmpdir(), "afklog-late-"));
  const mapfile = join(dir, "titles.tsv");
  writeFileSync(mapfile, "186\tthe launch-time ticket\n");
  const script = `{ printf 'AFK▶ #186 x\\n'; printf '190\\tthe late ticket\\n' >> "${mapfile}"; printf 'AFK▶ #190 y\\n'; } | awk -v titlemap="${mapfile}" -f "${AWK}"`;
  const r = spawnSync("bash", ["-c", script], { encoding: "utf8" });
  rmSync(dir, { recursive: true, force: true });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes("▶ ISSUE #186 : the launch-time ticket"));
  assert.ok(r.stdout.includes("▶ ISSUE #190 : the late ticket"), r.stdout);
});
