// Seam: the installer's merged-.dockerignore maintenance (issue #35) —
// extracted to bin/lib/dockerignore.sh, sourced by bin/init-repo.sh, so it is
// exercisable offline: pure file editing in a temp dir, no docker, no keys,
// no provisioning (a live installer run is destructive and needs real keys).
//
// Spec, independent of the implementation: BOTH docker build contexts must
// exclude key material and agent output unconditionally, merged into any
// existing file (never skipped — the old create-only-if-absent root behavior
// silently left .sandcastle/.env exposed behind a pre-existing user
// .dockerignore; the interactive context had no .dockerignore at all, so
// every build shipped the keys, session transcripts, logs and worktrees).
//   - Interactive context = .sandcastle/ (both the installer's build and
//     bin/tui.sh build-if-needed pass .sandcastle/ as the context — verified
//     in @ai-hero/sandcastle dist/chunk-CP3TYXZA.js buildImage(); docker
//     reads .dockerignore from the context root).
//   - Root context = repo root (Dockerfile.afk builds pass --dockerfile,
//     whose documented context is the current working directory).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const LIB = resolve(import.meta.dirname, "..", "bin", "lib", "dockerignore.sh");
const INSTALLER = resolve(import.meta.dirname, "..", "bin", "init-repo.sh");
const PHASE = resolve(import.meta.dirname, "..", "bin", "lib", "afkslice.sh");
const DOCKERIGNORE_FILE = resolve(import.meta.dirname, "..", ".dockerignore");
const SANDCASTLE_DOCKERIGNORE_FILE = resolve(import.meta.dirname, "..", ".sandcastle", ".dockerignore");

// The required per-context entry sets (issue #35 acceptance criteria),
// hand-derived from the documented contexts — an independent spec, not a
// copy of the implementation's arrays.
const INTERACTIVE_REQUIRED = [
  ".env", // live GreenPT key + GH token
  "pi-sessions/", // session transcripts
  "logs/",
  "worktrees/",
  ".image-build-hash", // image-hash state
  ".image-build-hash-afk",
  ".pi-state", // pi-state freshness manifests (#153) — build state, not context
  ".pi-state-afk",
  "ssh/", // legacy deploy-key dir (pre-ADR-0012 leftovers stay ignored)
];
const ROOT_REQUIRED = [
  "node_modules",
  ".git",
  ".sandcastle/.env",
  ".sandcastle/pi-sessions/",
  ".sandcastle/logs/",
  ".sandcastle/worktrees/",
  ".sandcastle/.image-build-hash",
  ".sandcastle/.image-build-hash-afk",
  ".sandcastle/.pi-state", // pi-state freshness manifests (#153)
  ".sandcastle/.pi-state-afk",
  ".sandcastle/ssh/", // legacy deploy-key dir (pre-ADR-0012 leftovers stay ignored)
];

// Run the helper: `ensure_dockerignore FILE ENTRY...` in a bash that sources
// the lib. Returns the spawn result (status/stdout/stderr).
function ensure(file, entries) {
  return spawnSync(
    "bash",
    ["-c", 'source "$LIB" && ensure_dockerignore "$@"', "ensure_dockerignore", file, ...entries],
    { encoding: "utf8", env: { ...process.env, LIB } },
  );
}

function linesOf(file) {
  return readFileSync(file, "utf8").split("\n").filter((l) => l !== "");
}

// Parse a `NAME=( 'a' 'b' )` array out of the installer source (all entries
// single-quoted by convention), or null if the installer does not define it.
test("dockerignore_entries is the single source of truth and matches the independent spec (#141)", () => {
  // The callers no longer carry arrays: both pass $(dockerignore_entries …)
  // to ensure_dockerignore, so this output IS the list the installer uses.
  // ROOT_REQUIRED / INTERACTIVE_REQUIRED above stay the hand-derived
  // independent spec (issue #35) — the function must match it exactly.
  for (const [variant, spec] of [
    ["root", ROOT_REQUIRED],
    ["interactive", INTERACTIVE_REQUIRED],
  ]) {
    const r = spawnSync(
      "bash",
      ["-c", 'source "$LIB" && dockerignore_entries "$1"', "dockerignore_entries", variant],
      { encoding: "utf8", env: { ...process.env, LIB } },
    );
    assert.equal(r.status, 0, `dockerignore_entries ${variant} must succeed: ${r.stderr}`);
    assert.deepEqual(
      r.stdout.split("\n").filter((l) => l !== ""),
      spec,
      `dockerignore_entries ${variant} drifted from the independent per-context spec`,
    );
  }
  const bad = spawnSync(
    "bash",
    ["-c", 'source "$LIB" && dockerignore_entries nope >/dev/null', "dockerignore_entries", "nope"],
    { encoding: "utf8", env: { ...process.env, LIB } },
  );
  assert.notEqual(bad.status, 0, "an unknown variant must fail loud, not guess");
});

test("the committed root .dockerignore is a fixed point of the installer's merge (#141)", () => {
  // The #140/#35 drift class, second file: ensure_dockerignore rewrites the
  // TRACKED root .dockerignore on every installer run, so a code change that
  // alters an entry leaves the repo shipping a stale copy — silently, exactly
  // as 4cb9f10 shipped a stale .env.example. The guard runs the REAL merge
  // with the REAL list (dockerignore_entries root — the same source the
  // installer passes) against a temp copy of the committed file and requires
  // byte-stability. Scope: the root context only (triage) — .sandcastle/
  // .dockerignore has the same class but is out of bounds for this ticket.
  const committed = readFileSync(DOCKERIGNORE_FILE, "utf8");
  const merged = withDir((dir) => {
    const copy = join(dir, ".dockerignore");
    writeFileSync(copy, committed);
    const r = spawnSync(
      "bash",
      [
        "-c",
        'source "$LIB" && ensure_dockerignore "$1" $(dockerignore_entries root)',
        "fixed-point",
        copy,
      ],
      { encoding: "utf8", env: { ...process.env, LIB } },
    );
    assert.equal(r.status, 0, `the real merge must run clean: ${r.stderr}`);
    return readFileSync(copy, "utf8");
  });
  assert.equal(
    merged,
    committed,
    `the committed .dockerignore is not a fixed point of the installer's merge — ` +
      `missing required entries: ` +
      `${ROOT_REQUIRED.filter((e) => !committed.split("\n").includes(e)).join(", ") || "(ordering/whitespace drift)"} ` +
      `— regenerate the committed file (run bin/init-repo.sh once and commit, or append the named lines)`,
  );
});

test("the committed interactive .sandcastle/.dockerignore is a fixed point of the installer's merge (#149)", () => {
  // Same drift class #141 fixed for the root file, now guarding the SECOND
  // committed file: the installer rewrites .sandcastle/.dockerignore on every
  // run (interactive context = .sandcastle/), so a code change that alters an
  // entry would leave the repo shipping a stale copy. The guard runs the REAL
  // merge with the REAL list (dockerignore_entries interactive — the same
  // source the installer passes) against a temp copy of the committed file
  // and requires byte-stability. Until #149 the interactive file had only
  // source-shape assertions; this is its fixed-point guard.
  const committed = readFileSync(SANDCASTLE_DOCKERIGNORE_FILE, "utf8");
  const merged = withDir((dir) => {
    const copy = join(dir, ".dockerignore");
    writeFileSync(copy, committed);
    const r = spawnSync(
      "bash",
      [
        "-c",
        'source "$LIB" && ensure_dockerignore "$1" $(dockerignore_entries interactive)',
        "fixed-point",
        copy,
      ],
      { encoding: "utf8", env: { ...process.env, LIB } },
    );
    assert.equal(r.status, 0, `the real merge must run clean: ${r.stderr}`);
    return readFileSync(copy, "utf8");
  });
  assert.equal(
    merged,
    committed,
    `the committed .sandcastle/.dockerignore is not a fixed point of the installer's merge — ` +
      `missing required entries: ` +
      `${INTERACTIVE_REQUIRED.filter((e) => !committed.split("\n").includes(e)).join(", ") || "(ordering/whitespace drift)"} ` +
      `— regenerate the committed file (run bin/init-repo.sh once and commit, or append the named lines)`,
  );
});

function withDir(fn) {
  const dir = mkdirSync(join(tmpdir(), "dockerignore-"), { recursive: true });
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("helper sources cleanly and creates the file with all required entries when absent", () => {
  withDir((dir) => {
    const f = join(dir, ".dockerignore");
    const r = ensure(f, INTERACTIVE_REQUIRED);
    assert.equal(r.status, 0, `helper failed: ${r.stderr}`);
    const lines = linesOf(f);
    for (const e of INTERACTIVE_REQUIRED) {
      assert.ok(lines.includes(e), `interactive context missing required entry: ${e}`);
    }
  });
});

test("merge into an existing user file: required entries appended, user entries and order preserved", () => {
  withDir((dir) => {
    const f = join(dir, ".dockerignore");
    writeFileSync(f, "# my build context exclusions\ndist\n*.log\n");
    const r = ensure(f, INTERACTIVE_REQUIRED);
    assert.equal(r.status, 0, `helper failed: ${r.stderr}`);
    const lines = linesOf(f);
    assert.deepEqual(
      lines.slice(0, 3),
      ["# my build context exclusions", "dist", "*.log"],
      "user-authored entries must survive untouched at the top",
    );
    for (const e of INTERACTIVE_REQUIRED) {
      assert.ok(lines.includes(e), `merge did not add required entry: ${e}`);
    }
  });
});

test("root context: pre-existing user file gains the .sandcastle/ data exclusions (not skipped)", () => {
  withDir((dir) => {
    const f = join(dir, ".dockerignore");
    // The old installer-created shape (and any user variant): no logs,
    // worktrees, or image-hash exclusions — and the old installer skipped
    // the file entirely, leaving .sandcastle/.env exposed.
    writeFileSync(f, "node_modules\n.git\n");
    const r = ensure(f, ROOT_REQUIRED);
    assert.equal(r.status, 0, `helper failed: ${r.stderr}`);
    const lines = linesOf(f);
    for (const e of ROOT_REQUIRED) {
      assert.ok(lines.includes(e), `root context missing required entry: ${e}`);
    }
    assert.deepEqual(lines.slice(0, 2), ["node_modules", ".git"], "user entries must survive");
  });
});

test("idempotent: a complete file is byte-identical after another run (no duplicates)", () => {
  withDir((dir) => {
    const f = join(dir, ".dockerignore");
    writeFileSync(f, "dist\n");
    ensure(f, INTERACTIVE_REQUIRED);
    const before = readFileSync(f, "utf8");
    const r = ensure(f, INTERACTIVE_REQUIRED);
    assert.equal(r.status, 0, `helper failed: ${r.stderr}`);
    assert.equal(readFileSync(f, "utf8"), before, "second run must not change a complete file");
  });
});

test("user file without a trailing newline: appended entries land on their own lines", () => {
  withDir((dir) => {
    const f = join(dir, ".dockerignore");
    writeFileSync(f, "dist"); // no trailing newline
    const r = ensure(f, [".env"]);
    assert.equal(r.status, 0, `helper failed: ${r.stderr}`);
    assert.deepEqual(linesOf(f), ["dist", ".env"], "must not concatenate onto the last user line");
  });
});

test("missing parent directory is created, not a silent partial append", () => {
  withDir((dir) => {
    const f = join(dir, "missing", "sub", ".dockerignore");
    const r = ensure(f, INTERACTIVE_REQUIRED);
    assert.equal(r.status, 0, `helper failed: ${r.stderr}`);
    assert.deepEqual(linesOf(f).sort(), [...INTERACTIVE_REQUIRED].sort());
  });
});

test("installer sources the lib and wires BOTH contexts (root merge, not skip-if-absent)", () => {
  // #127: the root-context wiring rides the AFK phase module now (installer-
  // private, one entry function); the interactive-context wiring stays at the
  // installer's scaffold section.
  const src = readFileSync(INSTALLER, "utf8");
  const phase = readFileSync(PHASE, "utf8");
  assert.match(src, /^source "\$SCRIPT_DIR\/lib\/dockerignore\.sh"$/m, "installer must source bin/lib/dockerignore.sh");
  assert.match(phase, /ensure_dockerignore \.dockerignore\b/m, "root-context wiring missing from the AFK phase module");
  assert.match(src, /ensure_dockerignore \.sandcastle\/\.dockerignore\b/m, "interactive-context wiring missing");
  assert.ok(
    !src.includes("if [[ ! -f .dockerignore ]]") && !phase.includes("if [[ ! -f .dockerignore ]]"),
    "old create-only-if-absent root guard must be gone (it skipped user files)",
  );
});

test("the installer wires BOTH contexts through dockerignore_entries — no local copies of the lists (#141)", () => {
  // The arrays are gone (single source of truth in bin/lib/dockerignore.sh);
  // what must remain is the wiring: both call sites feed the function's
  // output to ensure_dockerignore, and no DOCKERIGNORE_* array may come back.
  const src = readFileSync(INSTALLER, "utf8");
  const phase = readFileSync(PHASE, "utf8");
  assert.match(src, /ensure_dockerignore \.sandcastle\/\.dockerignore \$\(dockerignore_entries interactive\)/);
  assert.match(phase, /ensure_dockerignore \.dockerignore \$\(dockerignore_entries root\)/);
  assert.ok(!src.includes("DOCKERIGNORE_"), "installer must not carry its own copy of the entry lists");
  assert.ok(!phase.includes("DOCKERIGNORE_"), "the AFK phase must not carry its own copy of the entry lists");
});
