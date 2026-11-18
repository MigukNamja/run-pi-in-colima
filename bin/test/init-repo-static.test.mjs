import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const INSTALLER = resolve(import.meta.dirname, "..", "..", "bin", "init-repo.sh");

test("#150: the pi-list probe uses mktemp — no /tmp/init-pi-list.$$ literal remains", () => {
  const src = readFileSync(INSTALLER, "utf8");
  assert.ok(
    !src.includes("/tmp/init-pi-list.$$"),
    "the probe must not redirect through the PID-guessable /tmp/init-pi-list.$$ (CWE-377, #150) — capture the path with mktemp instead",
  );
});

test("#150: the pi-list probe captures its output path via mktemp with the TMPDIR fallback", () => {
  const ibuild = readFileSync(resolve(import.meta.dirname, "..", "..", "bin", "lib", "interactivebuild.sh"), "utf8");
  assert.ok(
    ibuild.includes('mktemp "${TMPDIR:-/tmp}/init-pi-list.XXXXXX"'),
    "the probe must capture its output path once via mktemp \"${TMPDIR:-/tmp}/init-pi-list.XXXXXX\" (#150) — the repo convention (clean.sh) and the || die guard",
  );
});

test("#150: no redirect into a PID-suffixed /tmp path exists anywhere in the installer", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const hits = [...src.matchAll(/>\s*\/tmp\/\S*\$\$/g)];
  assert.deepEqual(
    hits,
    [],
    `no >/tmp/….pid redirect may exist in bin/init-repo.sh (#150 guards the whole class) — found: ${hits.map((m) => m[0]).join(", ")}`,
  );
});

test("#666: the entry sources the initrepolib topic modules and prints the done summary through the module dispatch", () => {
  const src = readFileSync(INSTALLER, "utf8");
  for (const mod of ["payload", "preflight", "repodeps", "context", "donesummary"]) {
    const re = new RegExp(`^source "\\$SCRIPT_DIR/lib/initrepolib/${mod}\\.sh"$`, "m");
    assert.match(src, re, `the entry must source bin/lib/initrepolib/${mod}.sh exactly at line start`);
    assert.equal((src.match(re) ?? []).length, 1, `bin/lib/initrepolib/${mod}.sh sourced exactly once`);
  }
  assert.match(src, /^usage\(\) \{ cat "\$SCRIPT_DIR\/lib\/initrepolib\/usage\.txt"; \}$/m,
    "usage() must cat the extracted header (bin/lib/initrepolib/usage.txt), not awk the installer's own bytes");
  const lines = src.split("\n");
  assert.equal(lines[lines.length - 2], "print_done_banner",
    "the installer's last statement must be the done-summary module dispatch — the banner is the run's receipt");
});

test("#666: the done-summary module renders through render.sh with the #150 mktemp convention — no heredoc, no /dev/stdout", () => {
  const mod = readFileSync(resolve(import.meta.dirname, "..", "..", "bin", "lib", "initrepolib", "donesummary.sh"), "utf8");
  assert.match(mod, /mktemp "\$\{TMPDIR:-\/tmp\}\/done-summary\.XXXXXX"/,
    "the render target must be a mktemp file with the TMPDIR fallback (the #150 convention, same as the pi-list probe)");
  assert.ok(!mod.includes("<<"), "the banner must not be a second heredoc — bin/lib/tpl/done-summary.tpl is the one definition");
  assert.ok(!mod.includes("/dev/stdout"), "render_template writes files — /dev/stdout reopen fails under pipes");
});
