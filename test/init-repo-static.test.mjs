// Static source-shape assertions for bin/init-repo.sh — the installer cannot
// be executed offline (destructive; needs real keys, docker, GitHub), so its
// risky idioms are pinned at the source level (precedent:
// test/clean.test.mjs reads a script as text and asserts its shape).
//
// This file guards the predictable-/tmp-path class (#150, bug hunt F4): the
// pi-list smoke probe used to redirect through /tmp/init-pi-list.$$ — a
// PID-guessable path in world-writable /tmp, so a local user could pre-create
// a symlink there and turn the redirect into an arbitrary-write primitive
// (classic CWE-377). The fix captures the path once with mktemp; these
// assertions pin the shape and the whole class, not just the one instance.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const INSTALLER = resolve(import.meta.dirname, "..", "bin", "init-repo.sh");

test("#150: the pi-list probe uses mktemp — no /tmp/init-pi-list.$$ literal remains", () => {
  const src = readFileSync(INSTALLER, "utf8");
  assert.ok(
    !src.includes("/tmp/init-pi-list.$$"),
    "the probe must not redirect through the PID-guessable /tmp/init-pi-list.$$ (CWE-377, #150) — capture the path with mktemp instead",
  );
});

test("#150: the pi-list probe captures its output path via mktemp with the TMPDIR fallback", () => {
  // #152 C4: the probe moved (byte-verbatim) into the interactive build
  // phase module — the pin follows the code.
  const ibuild = readFileSync(resolve(import.meta.dirname, "..", "bin", "lib", "interactivebuild.sh"), "utf8");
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
