// Seam: bin/lib/humantmp.sh — provisioning of the ephemeral shared human
// location (issue #154): tmp/ at the target repo's root (the GLOSSARY's
// "ephemeral shared human location" — where the agent places files the human
// should see; never a git object) plus the root-.gitignore line that keeps it
// out of git. The manual bootstrap (161b5c7) created both in THIS repo only;
// this lib moves that bootstrap into the installer so every provisioned repo
// gets the channel (a fresh self-host clone gets the committed .gitignore
// line but not the folder — correctly — and a foreign target repo got
// neither).
//
// Spec, independent of the implementation:
//   - the dir is created idempotently; existing content is never cleared;
//   - the root .gitignore gains the line merge-with-preservation (#35
//     posture): created if absent, user lines never rewritten/reordered/
//     removed, a missing trailing newline terminated first (no glued lines);
//   - the guard is an exact-line match on the spelling set {tmp/, tmp,
//     /tmp/, /tmp} (tmp/ is the 161b5c7 spelling, so the self-host re-run is
//     the concrete no-duplicate case) modulo TRAILING whitespace — git
//     itself strips trailing spaces/CR from ignore patterns, so "tmp/ " and
//     a CRLF "tmp/\r" already ignore the dir and must not gain a duplicate;
//     LEADING whitespace is NOT tolerated (git does not strip it, so
//     " tmp/" ignores nothing and must gain our line) — and any other
//     spelling (a commented "# tmp/", tmp/*) is not matched and never
//     "fixed": the file only gains the installer's own marked line;
//   - when the installer adds the line it carries a marker comment; when a
//     user's own tmp/ line exists, NOTHING is added (no marker, no duplicate
//     — the installer does not claim a line it did not write);
//   - --clean deliberately leaves BOTH the dir and the line (human channel,
//     not installer machinery — unread files are never destroyed, and
//     removing a generic tmp/ line could un-ignore the user's own tmp/);
//   - the module calls NO installer helper (info/warn/die are defined in
//     bin/init-repo.sh — calling them would close an A1 cycle in the module
//     graph), so status travels on stdout and the caller owns messaging.
// Misses: a full provisioning run (destructive, needs docker + real keys) —
// the wiring statics below pin the installer-side call; the runtime dir
// visibility inside the sandbox needs no test (worktree bind-mount, #154).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const LIB = resolve(import.meta.dirname, "..", "bin", "lib", "humantmp.sh");
const INSTALLER = resolve(import.meta.dirname, "..", "bin", "init-repo.sh");
const MANIFEST = resolve(import.meta.dirname, "..", "bin", "lib", "shipmanifest.sh");
const CLEAN_LIB = resolve(import.meta.dirname, "..", "bin", "lib", "clean.sh");
const COMMITTED_GITIGNORE = resolve(import.meta.dirname, "..", ".gitignore");

// The documented marker (issue #154, keygate-style) — an independent spec:
// the created/appended block must carry exactly this comment above the line.
const MARKER = "# --- added by bin/init-repo.sh: ephemeral shared human location (GLOSSARY) ---";
const MARKED_BLOCK = `${MARKER}\ntmp/\n`;

// Run ensure_human_tmp with cwd = dir. Returns spawn result.
function ensure(dir) {
  return spawnSync("bash", ["-c", 'source "$LIB" && ensure_human_tmp', "ensure_human_tmp"], {
    encoding: "utf8",
    cwd: dir,
    env: { ...process.env, LIB },
  });
}

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "humantmp-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- behavioral: the dir + the gitignore merge --------------------------------

test("fresh fixture: tmp/ created, .gitignore created with only the marked block", () => {
  withDir((dir) => {
    const r = ensure(dir);
    assert.equal(r.status, 0, `ensure_human_tmp failed: ${r.stderr}`);
    assert.equal(r.stdout, "created\n", "a fresh provision must report `created`");
    const st = spawnSync("test", ["-d", join(dir, "tmp")]);
    assert.equal(st.status, 0, "tmp/ must exist after the run");
    assert.equal(readFileSync(join(dir, ".gitignore"), "utf8"), MARKED_BLOCK,
      "a created .gitignore must contain only the marker + the tmp/ line");
  });
});

test("existing .gitignore without tmp/ (trailing newline): user lines verbatim, exactly one marked tmp/ line", () => {
  withDir((dir) => {
    const user = "# my ignores\nnode_modules/\ndocs/research/\n";
    writeFileSync(join(dir, ".gitignore"), user);
    const r = ensure(dir);
    assert.equal(r.status, 0, `ensure_human_tmp failed: ${r.stderr}`);
    assert.equal(r.stdout, "appended\n", "an extended file must report `appended`");
    const out = readFileSync(join(dir, ".gitignore"), "utf8");
    assert.ok(out.startsWith(user), "user lines must survive verbatim as a byte-prefix");
    assert.equal(out, user + MARKED_BLOCK, "the appended block must be exactly marker + tmp/");
    assert.equal(out.split("\n").filter((l) => l === "tmp/").length, 1, "exactly one tmp/ line");
  });
});

test("existing .gitignore without tmp/ and without a trailing newline: no glued lines", () => {
  withDir((dir) => {
    writeFileSync(join(dir, ".gitignore"), "node_modules/"); // no trailing newline
    const r = ensure(dir);
    assert.equal(r.status, 0, `ensure_human_tmp failed: ${r.stderr}`);
    assert.equal(
      readFileSync(join(dir, ".gitignore"), "utf8"),
      "node_modules/\n" + MARKED_BLOCK,
      "the user's last line must be terminated before the appended block, not glued onto",
    );
  });
});

test("empty (0-byte) .gitignore gains the marked block with no leading blank line", () => {
  withDir((dir) => {
    writeFileSync(join(dir, ".gitignore"), "");
    const r = ensure(dir);
    assert.equal(r.status, 0, `ensure_human_tmp failed: ${r.stderr}`);
    assert.equal(readFileSync(join(dir, ".gitignore"), "utf8"), MARKED_BLOCK,
      "an empty file must receive exactly the marked block (no newline terminator first)");
  });
});

test("pre-existing bare tmp/ line (the 161b5c7 self-host shape): byte-identical, no marker, no duplicate", () => {
  withDir((dir) => {
    const user = "# Not part of the repo\n.DS_Store\n.scratch/\nnode_modules/\ntmp/\n";
    writeFileSync(join(dir, ".gitignore"), user);
    const r = ensure(dir);
    assert.equal(r.status, 0, `ensure_human_tmp failed: ${r.stderr}`);
    assert.equal(r.stdout, "", "a covered file must report nothing (the caller stays silent)");
    assert.equal(readFileSync(join(dir, ".gitignore"), "utf8"), user,
      "the installer must not claim ownership of a line it did not write — no marker, no duplicate");
  });
});

test("the committed root .gitignore is a fixed point of the merge (#141 drift class)", () => {
  // The installer merges into the TRACKED root .gitignore on every self-host
  // re-run, so a change that drops the tmp/ line would silently re-add it
  // (with a marker) on the next run. The guard runs the REAL merge against a
  // temp copy of the committed file and requires byte-stability.
  const committed = readFileSync(COMMITTED_GITIGNORE, "utf8");
  withDir((dir) => {
    writeFileSync(join(dir, ".gitignore"), committed);
    const r = ensure(dir);
    assert.equal(r.status, 0, `ensure_human_tmp failed: ${r.stderr}`);
    assert.equal(readFileSync(join(dir, ".gitignore"), "utf8"), committed,
      "the committed .gitignore is not a fixed point — the tmp/ line is missing or misspelled; " +
      "restore it (the installer would re-add a marked block on the next self-host run)");
  });
});

test("each covering spelling is individually a byte-identical no-op (dir still created)", () => {
  // The 161b5c7 self-host line plus the broader spellings a user might have:
  // all four mean the directory is already ignored or user-managed.
  for (const spelling of ["tmp/\n", "tmp\n", "/tmp/\n", "/tmp\n"]) {
    withDir((dir) => {
      writeFileSync(join(dir, ".gitignore"), spelling);
      const r = ensure(dir);
      assert.equal(r.status, 0, `ensure_human_tmp failed for ${JSON.stringify(spelling)}: ${r.stderr}`);
      assert.equal(r.stdout, "", `a covering line ${JSON.stringify(spelling)} must not report an append`);
      assert.equal(readFileSync(join(dir, ".gitignore"), "utf8"), spelling,
        `the line ${JSON.stringify(spelling)} is the user's — never rewritten or "fixed"`);
      const st = spawnSync("test", ["-d", join(dir, "tmp")]);
      assert.equal(st.status, 0, "the dir creation is still safe (step 1 of the spec)");
    });
  }
});

test("trailing-space and CRLF variants of tmp/ are covering too (git strips both) — byte-identical no-ops", () => {
  for (const [name, content] of [
    ["trailing space", "node_modules/\ntmp/ \n"],
    ["CRLF", "node_modules/\r\ntmp/\r\n"],
  ]) {
    withDir((dir) => {
      writeFileSync(join(dir, ".gitignore"), content);
      const r = ensure(dir);
      assert.equal(r.status, 0, `ensure_human_tmp failed (${name}): ${r.stderr}`);
      assert.equal(r.stdout, "", `${name}: git already ignores tmp/ — no duplicate block`);
      assert.equal(readFileSync(join(dir, ".gitignore"), "utf8"), content,
        `${name}: the file must stay byte-identical (never rewritten)`);
    });
  }
});

test("a commented '# tmp/' and a leading-space ' tmp/' do NOT cover — the line is appended", () => {
  // git does not strip leading whitespace from patterns (" tmp/" ignores a
  // path literally named " tmp/"), and a commented line ignores nothing — in
  // both cases tmp/ is NOT yet ignored, so the channel needs our line.
  for (const [name, content] of [
    ["commented", "# tmp/\n"],
    ["leading space", " tmp/\n"],
  ]) {
    withDir((dir) => {
      writeFileSync(join(dir, ".gitignore"), content);
      const r = ensure(dir);
      assert.equal(r.status, 0, `ensure_human_tmp failed (${name}): ${r.stderr}`);
      assert.equal(r.stdout, "appended\n", `${name}: tmp/ is not ignored — our line must be added`);
      assert.equal(readFileSync(join(dir, ".gitignore"), "utf8"), content + MARKED_BLOCK,
        `${name}: user line preserved verbatim, marked block appended`);
    });
  }
});

test("idempotent: a second run is a no-op and tmp/ content is untouched", () => {
  withDir((dir) => {
    writeFileSync(join(dir, ".gitignore"), "node_modules/\n");
    assert.equal(ensure(dir).stdout, "appended\n");
    writeFileSync(join(dir, "tmp", "finding.md"), "# findings for the human\n");
    const before = readFileSync(join(dir, ".gitignore"), "utf8");
    const r = ensure(dir);
    assert.equal(r.status, 0, `second run failed: ${r.stderr}`);
    assert.equal(r.stdout, "", "the second run must report nothing");
    assert.equal(readFileSync(join(dir, ".gitignore"), "utf8"), before, "no duplicate line on re-run");
    assert.equal(readFileSync(join(dir, "tmp", "finding.md"), "utf8"), "# findings for the human\n",
      "existing tmp/ content is never cleared or rewritten");
  });
});

test("a file named tmp blocks the dir creation: non-zero, no stdout status, diagnostic on stderr", () => {
  withDir((dir) => {
    writeFileSync(join(dir, "tmp"), "not a directory");
    const r = ensure(dir);
    assert.notEqual(r.status, 0, "the failure must be loud (the caller dies on it)");
    assert.equal(r.stdout, "", "no status may be emitted on failure");
    assert.ok(r.stderr.includes("ensure_human_tmp"), "the diagnostic must name the module");
  });
});

// --- static: installer wiring + the --clean decision ---------------------------

function installerSource() {
  return readFileSync(INSTALLER, "utf8");
}

test("the installer sources the lib and calls it in the provisioning sequence, after cd \"$REPO\"", () => {
  const src = installerSource();
  assert.match(src, /^source "\$SCRIPT_DIR\/lib\/humantmp\.sh"$/m, "installer must source bin/lib/humantmp.sh");
  const callAt = src.indexOf('HT_STATUS="$(ensure_human_tmp)"');
  assert.ok(callAt > -1, "the provisioning call site is missing");
  const cdAt = src.indexOf('cd "$REPO"');
  assert.ok(cdAt > -1 && cdAt < callAt, "the call must be cwd-relative AFTER cd \"$REPO\" (#148 ordering)");
  // Since #152 phase C2 the uninstall leg lives in bin/lib/clean.sh and the
  // installer keeps only the dispatch — the entry always exits (pinned in
  // test/clean.test.mjs), so reaching the dispatch still means --clean can
  // never fall through to provisioning.
  const cleanDispatchAt = src.indexOf('if [[ "$CLEAN" -eq 1 ]]; then');
  assert.ok(cleanDispatchAt > -1 && cleanDispatchAt < callAt,
    "the call must be after the --clean dispatch (the uninstall must exit before provisioning)");
  const dispatch = src.slice(cleanDispatchAt, callAt);
  assert.ok(dispatch.includes("phase_clean"),
    "the dispatch must reach the module entry (phase_clean always exits — provisioning stays unreachable under --clean)");
  assert.match(src, /case "\$HT_STATUS" in/, "the call site must case-match the status tokens");
  for (const bucket of ["created)", "appended)"]) {
    assert.ok(src.includes(bucket), `the call site must message the ${bucket.replace(")", "")} bucket`);
  }
});

test("--clean leaves tmp/ and the root .gitignore alone (the #154 first-class decision)", () => {
  const src = installerSource();
  // The dispatch is all the installer keeps (#152 C2); the leg itself is
  // bin/lib/clean.sh, so the not-touched pins run against the module source.
  const cleanBranch = src.slice(
    src.indexOf('if [[ "$CLEAN" -eq 1 ]]; then'),
    src.indexOf("\nfi", src.indexOf('if [[ "$CLEAN" -eq 1 ]]; then')),
  );
  assert.ok(cleanBranch.includes("phase_clean"), "the branch must be the module dispatch (#152 C2) — the leg lives in bin/lib/clean.sh");
  const cleanSrc = readFileSync(CLEAN_LIB, "utf8");
  assert.ok(!cleanSrc.includes(".gitignore"), "--clean must never touch the root .gitignore");
  assert.ok(!/rm\b[^\n]*\btmp\//.test(cleanSrc), "--clean must never remove tmp/ (the dockerignore scratch file is $tmp, no slash)");
  const manifest = readFileSync(MANIFEST, "utf8").match(/^SHIPMANIFEST_ENTRIES=\(([\s\S]*?)^\)/m);
  assert.ok(manifest, "the shipped set must be sliceable from bin/lib/shipmanifest.sh (#152 C1)");
  assert.ok(!/tmp\/|\.gitignore/.test(manifest[1]),
    "tmp/ and the root .gitignore are not installer machinery — never in the removal manifest");
});

test("the module calls no installer helper (no humantmp → init-repo edge — an A1 cycle with the source edge)", () => {
  const lib = readFileSync(LIB, "utf8");
  // Comment-stripped, like the module-graph scanner: the header DOCUMENTS the
  // constraint (it names the helpers); only code must obey it.
  const code = lib.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
  for (const helper of ["info", "warn", "die", "have"]) {
    assert.ok(!new RegExp(`\\b${helper}\\b`).test(code), `humantmp.sh must not call ${helper} — the helper lives in bin/init-repo.sh, and a call would close an A1 cycle in the module graph`);
  }
});
