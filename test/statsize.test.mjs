// Seam: the installer's host-side file-size collection for the interactive
// smoke test (issue #36, M3) — extracted to bin/lib/statsize.sh, sourced by
// bin/init-repo.sh, so it is exercisable offline: no docker, no keys, no
// provisioning (a live installer run is destructive and needs real keys).
//
// Spec, independent of the implementation: size collection must work under
// BOTH stat dialects, GNU-first (the proven order of the AFK launcher's
// preflight in bin/afk.sh), and a failed first attempt must contribute
// NOTHING to the output. The old installer line tried BSD syntax first
// (`stat -f %z`), which on GNU/Linux exits 1 WHILE printing a filesystem
// status dump to stdout — command substitution captured dump + size
// concatenated, the in-container wc -c check misparsed, and the installer
// died with "Extension smoke test failed" after a wasted image build.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const LIB = resolve(import.meta.dirname, "..", "bin", "lib", "statsize.sh");
const INSTALLER = resolve(import.meta.dirname, "..", "bin", "init-repo.sh");

// Run the helper: `stat_size FILE`, optionally with a directory of `stat`
// shims prepended to PATH (emulating the other dialect without BSD hardware).
function statSize(file, shimDir) {
  const env = { ...process.env, LIB };
  if (shimDir) env.PATH = `${shimDir}:${process.env.PATH}`;
  return spawnSync("bash", ["-c", 'source "$LIB" && stat_size "$1"', "stat_size", file], {
    encoding: "utf8",
    env,
  });
}

// Write a `stat` shim script into a fresh PATH-shim dir and return the dir.
function withShim(script, fn) {
  const dir = mkdirSync(join(tmpdir(), "statsize-shim-"), { recursive: true });
  writeFileSync(join(dir, "stat"), "#!/bin/sh\n" + script);
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function withFixture(bytes, fn) {
  const dir = mkdirSync(join(tmpdir(), "statsize-"), { recursive: true });
  const f = join(dir, "fixture.bin");
  writeFileSync(f, bytes);
  try {
    return fn(f);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("real GNU stat (this host): helper returns the exact byte size", () => {
  withFixture("hello", (f) => {
    const r = statSize(f);
    assert.equal(r.status, 0, `stat_size failed: ${r.stderr}`);
    assert.equal(r.stdout.trim(), "5", "byte size must be exact");
  });
});

test("real GNU stat: empty file reports 0, multibyte content reports bytes not chars", () => {
  withFixture("", (f) => {
    const r = statSize(f);
    assert.equal(r.status, 0, `stat_size failed: ${r.stderr}`);
    assert.equal(r.stdout.trim(), "0");
  });
  withFixture("äöü", (f) => {
    const r = statSize(f);
    assert.equal(r.status, 0, `stat_size failed: ${r.stderr}`);
    assert.equal(r.stdout.trim(), "6", "must report bytes (3 chars × 2), not chars");
  });
});

test("BSD-only host (shim rejects -c like real BSD: stderr, exit 1, empty stdout): fallback returns the size", () => {
  withFixture("hello", (f) => {
    withShim(
      // BSD stat: no -c option — error text on stderr, nothing on stdout.
      'echo "usage: stat [-f format] file" >&2\nexit 1\n',
      (shim) => {
        const r = statSize(f, shim);
        assert.equal(r.status, 0, `stat_size failed: ${r.stderr}`);
        assert.equal(r.stdout.trim(), "5", "BSD fallback must return the size");
      },
    );
  });
});

test("failed first attempt must not pollute output: GNU-style `stat -f %z` dump (stdout garbage + exit 1) followed by a working GNU stat", () => {
  withFixture("hello", (f) => {
    withShim(
      // Exactly the observed GNU/Linux semantics of the OLD BSD-first line:
      // `stat -f %z <file>` exits 1 but prints a filesystem status dump to
      // stdout. The GNU syntax works. If the helper tried -f first (the
      // regression this test pins), the dump would leak into its output.
      'if [ "$1" = "-f" ]; then\n' +
        '  printf \'  File: "%s\"\\nBlock size: 4096\\nInodes: garbage\\n\' "$3"\n' +
        "  exit 1\n" +
        "fi\n" +
        'if [ "$1" = "-c" ] && [ "$2" = "%s" ]; then\n' +
        '  printf \'%s\' "$(wc -c < "$3")"\n' +
        "  exit 0\n" +
        "fi\n" +
        "exit 64\n",
      (shim) => {
        const r = statSize(f, shim);
        assert.equal(r.status, 0, `stat_size failed: ${r.stderr}`);
        assert.equal(r.stdout.trim(), "5", "failed first attempt must contribute nothing");
        assert.ok(!r.stdout.includes("Inodes"), "filesystem dump must not leak into the size");
      },
    );
  });
});

test("helper is GNU-first, matching the proven AFK-side order", () => {
  const src = readFileSync(LIB, "utf8");
  // Order is a property of the executable code — comment mentions don't count.
  const code = src.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
  const gnu = code.indexOf("stat -c %s");
  const bsd = code.indexOf("stat -f %z");
  assert.ok(gnu !== -1, "helper must use GNU syntax (stat -c %s)");
  assert.ok(bsd !== -1, "helper must keep the BSD fallback (stat -f %z)");
  assert.ok(gnu < bsd, "GNU syntax must be attempted first (AFK-side order)");
});

test("installer sources the lib and the old BSD-first size line is gone", () => {
  // #152 C4: the smoke-leg consumer moved into the interactive build phase
  // module; the installer keeps the source line (and the negative).
  const src = readFileSync(INSTALLER, "utf8");
  const ibuild = readFileSync(resolve(import.meta.dirname, "..", "bin", "lib", "interactivebuild.sh"), "utf8");
  assert.match(src, /^source "\$SCRIPT_DIR\/lib\/statsize\.sh"$/m, "installer must source bin/lib/statsize.sh");
  assert.match(ibuild, /\$\(stat_size /, "interactive smoke test must collect sizes via stat_size");
  assert.ok(!src.includes("stat -f %z") && !ibuild.includes("stat -f %z"), "old BSD-first `stat -f %z` line must be gone from the installer and the module");
});
