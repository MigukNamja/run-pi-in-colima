// Seam: Herdr working/idle detection (issues #43 = M11 + M12, built on the
// #20 bridge). The detection logic ships as .sandcastle/herdr-working.mjs —
// written by bin/init-repo.sh as a sibling of the generated tui.mts, which
// imports it — so this suite drives the REAL shipped bytes: the installer
// heredoc is extracted to a temp file and dynamically imported (plain .mjs,
// zero deps, no tsx needed).
//
// Spec, independent of the implementation:
//   - M11: freshness is an ABSOLUTE time difference — an mtime ahead of the
//     host clock (VM clock drift after suspend/resume, restored file) must
//     not read as fresh forever (the old code: Date.now() - newest < 8000 is
//     trivially true for future mtimes, pinning the pane at "working" until
//     the file changes);
//   - M12: the session dir resolves relative to the module's own location,
//     never the process cwd — direct invocation from another directory (a
//     form the tui.mts header comment itself suggests) must still detect;
//   - only .jsonl session files count; a missing dir reports idle (never
//     throws);
//   - tui.mts (live + installer heredoc) uses the module and no longer
//     inlines the buggy logic.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const INSTALLER = resolve(import.meta.dirname, "..", "bin", "init-repo.sh");
const LIVE_MODULE = resolve(import.meta.dirname, "..", ".sandcastle", "herdr-working.mjs");
const LIVE_TUI = resolve(import.meta.dirname, "..", ".sandcastle", "tui.mts");

// Extract the installer's heredoc for the module (single source of truth)
// and write it to a temp dir for dynamic import.
function shippedModule(dir) {
  const inst = readFileSync(INSTALLER, "utf8");
  const m = inst.match(/cat > \.sandcastle\/herdr-working\.mjs <<'HERDR_WORKING_EOF'\n([\s\S]*?)\nHERDR_WORKING_EOF\n/);
  assert.ok(m, "installer must write .sandcastle/herdr-working.mjs via a quoted HERDR_WORKING_EOF heredoc");
  const p = join(dir, "herdr-working.mjs");
  writeFileSync(p, m[1] + "\n");
  return p;
}

const touch = (file, msFromNow) => utimesSync(file, new Date(), new Date(Date.now() + msFromNow));

function sessionFixture(dir, files) {
  const sdir = join(dir, "pi-sessions");
  mkdirSync(sdir, { recursive: true });
  for (const [name, msFromNow] of Object.entries(files)) {
    const f = join(sdir, name);
    writeFileSync(f, "{}\n");
    touch(f, msFromNow);
  }
  return sdir;
}

test("shipped module exists live, byte-identical to the installer heredoc", () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrworking-"));
  try {
    const shipped = readFileSync(shippedModule(dir), "utf8");
    const live = readFileSync(LIVE_MODULE, "utf8");
    assert.equal(live, shipped, "live .sandcastle/herdr-working.mjs must stay byte-identical to the installer heredoc");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M11: future-dated session file does not pin working", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrworking-"));
  try {
    const mod = await import(shippedModule(dir));
    const sdir = sessionFixture(dir, { "s1.jsonl": 60 * 60 * 1000 }); // mtime 1h ahead
    assert.equal(mod.isSessionWorking(sdir), false, "a future mtime must not read as fresh forever");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fresh session file reads working; stale reads idle (heuristic preserved)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrworking-"));
  try {
    const mod = await import(shippedModule(dir));
    let n = 0; // fresh subdir per case — files must not leak between assertions
    const fx = (files) => sessionFixture(join(dir, `case-${++n}`), files);
    assert.equal(mod.isSessionWorking(fx({ "a.jsonl": 0 })), true, "mtime now → working");
    assert.equal(mod.isSessionWorking(fx({ "a.jsonl": 2_000 })), true, "small future skew stays within the quiet window");
    assert.equal(mod.isSessionWorking(fx({ "a.jsonl": -20_000 })), false, "mtime 20s ago → idle (> QUIET_MS)");
    assert.equal(mod.isSessionWorking(fx({ "a.jsonl": 0, "b.jsonl": -60_000 })), true, "newest of several files wins");
    assert.equal(mod.isSessionWorking(fx({ "notes.txt": 0 })), false, "non-.jsonl files are ignored");
    assert.equal(mod.isSessionWorking(join(dir, "does-not-exist")), false, "missing dir → idle, never throws");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M12: detection works from a non-repo-root cwd (module resolves its own dir)", () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrworking-"));
  const elsewhere = mkdtempSync(join(tmpdir(), "elsewhere-"));
  try {
    writeFileSync(shippedModule(dir), readFileSync(shippedModule(dir)));
    sessionFixture(dir, { "live.jsonl": 0 });
    // Invoke the module's default-resolution entry from a DIFFERENT cwd —
    // the old inline code read ".sandcastle/pi-sessions" relative to cwd and
    // always reported idle (threw) in this situation.
    const r = spawnSync(
      "node",
      ["-e", `import(${JSON.stringify(join(dir, "herdr-working.mjs"))}).then((m) => console.log(m.isSessionWorking() ? "working" : "idle"))`],
      { encoding: "utf8", cwd: elsewhere },
    );
    assert.equal(r.status, 0, `invocation failed: ${r.stderr}`);
    assert.equal(r.stdout.trim(), "working", "direct invocation from another cwd must still detect a live turn");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(elsewhere, { recursive: true, force: true });
  }
});

test("tui.mts (live + heredoc) uses the module; the buggy inline logic is gone", () => {
  const inst = readFileSync(INSTALLER, "utf8");
  const live = readFileSync(LIVE_TUI, "utf8");
  const heredoc = inst.match(/cat > \.sandcastle\/tui\.mts <<TUI_EOF\n([\s\S]*?)\nTUI_EOF\n/);
  assert.ok(heredoc, "installer must generate tui.mts via the TUI_EOF heredoc");
  for (const [name, src] of [["live tui.mts", live], ["tui.mts heredoc", heredoc[1]]]) {
    assert.match(src, /import \{ isSessionWorking \} from "\.\/herdr-working\.mjs";/, `${name} must import the module`);
    assert.match(src, /isSessionWorking\(\)/, `${name} must detect through the module`);
    assert.ok(!src.includes("Date.now() - newest < QUIET_MS"), `${name} must drop the signed-difference freshness check (M11)`);
    assert.ok(!src.includes('readdirSync(".sandcastle/pi-sessions")'), `${name} must drop the cwd-relative session dir (M12)`);
  }
});
