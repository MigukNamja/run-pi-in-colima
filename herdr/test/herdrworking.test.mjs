import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const LIVE_MODULE = resolve(import.meta.dirname, "..", "..", ".sandcastle", "herdr-working.mjs");
const LIVE_TUI = resolve(import.meta.dirname, "..", "..", ".sandcastle", "tui.mts");
const TPL_HERDR_WORKING = resolve(import.meta.dirname, "..", "src", "herdr-working.mjs");
const TPL_TUI_MTS = resolve(import.meta.dirname, "..", "..", "tui-run", "src", "tui.mts.tpl");

function shippedModule(dir) {
  const p = join(dir, "herdr-working.mjs");
  writeFileSync(p, readFileSync(TPL_HERDR_WORKING, "utf8"));
  return p;
}

const touch = (file, msFromNow) => utimesSync(file, new Date(), new Date(Date.now() + msFromNow));

function sessionFile(sdir, name, msFromNow) {
  const f = join(sdir, name);
  writeFileSync(f, "{}\n");
  touch(f, msFromNow);
}

function sessionFixture(dir, files) {
  const sdir = join(dir, "pi-sessions");
  mkdirSync(sdir, { recursive: true });
  Object.entries(files).forEach(([name, msFromNow]) => sessionFile(sdir, name, msFromNow));
  return sdir;
}

test("shipped module exists live, byte-identical to the herdr folder source", () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrworking-"));
  try {
    const shipped = readFileSync(shippedModule(dir), "utf8");
    const live = readFileSync(LIVE_MODULE, "utf8");
    assert.equal(live, shipped, "live .sandcastle/herdr-working.mjs must stay byte-identical to herdr/src/herdr-working.mjs");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M11: future-dated session file does not pin working", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrworking-"));
  try {
    const mod = await import(shippedModule(dir));
    const sdir = sessionFixture(dir, { "s1.jsonl": 60 * 60 * 1000 });
    assert.equal(mod.isSessionWorking(sdir), false, "a future mtime must not read as fresh forever");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fresh session file reads working; stale reads idle (heuristic preserved)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrworking-"));
  try {
    const mod = await import(shippedModule(dir));
    let n = 0;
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

test("tui.mts (live + folder source) uses the module; the buggy inline logic is gone", () => {
  const live = readFileSync(LIVE_TUI, "utf8");
  const tpl = readFileSync(TPL_TUI_MTS, "utf8");
  for (const [name, src] of [["live tui.mts", live], ["tui.mts template", tpl]]) {
    assert.match(src, /import \{ isSessionWorking(, sessionsDir)? \} from "\.\/herdr-working\.mjs";/, `${name} must import the module (sessionsDir joined in by #66's restore leg)`);
    assert.match(src, /isSessionWorking\(\)/, `${name} must detect through the module`);
    assert.ok(!src.includes("Date.now() - newest < QUIET_MS"), `${name} must drop the signed-difference freshness check (M11)`);
    assert.ok(!src.includes('readdirSync(".sandcastle/pi-sessions")'), `${name} must drop the cwd-relative session dir (M12)`);
  }
});
