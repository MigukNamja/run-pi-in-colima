import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const DIR_REL = ".github/scripts/depgraph";
const WRAPPER = join(ROOT, DIR_REL, "depgraph.mjs");

function scratch(files, { baseline = [], tool = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "depgraph-"));
  mkdirSync(join(dir, DIR_REL), { recursive: true });
  cpSync(join(ROOT, DIR_REL, "depcruise.config.cjs"), join(dir, DIR_REL, "depcruise.config.cjs"));
  writeFileSync(join(dir, DIR_REL, "baseline.json"), JSON.stringify({ edges: baseline }));
  if (tool) symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  const git = (...a) => spawnSync("git", a, { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  git("add", "-A", "-f");
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "x");
  return dir;
}

function depgraph(dir, ...args) {
  return spawnSync("node", [WRAPPER, ...args], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, DEPGRAPH_ROOT: dir, DEPGRAPH_BASE_REF: "HEAD" },
  });
}

const withDir = (dir, fn) => {
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const cycle = { "a.mjs": 'import "./b.mjs";\n', "b.mjs": 'import "./a.mjs";\n' };
const ab = [["a.mjs", "b.mjs"], ["b.mjs", "a.mjs"]];

test("#916 the real tree is clean against its baseline", () => {
  const r = depgraph(ROOT);
  assert.equal(r.status, 0, r.stderr);
});

test("#916 a clean scratch tree exits 0, a baselined cycle exits 0", () => {
  withDir(scratch({ "a.mjs": "export const a = 1;\n" }), (d) => assert.equal(depgraph(d).status, 0));
  withDir(scratch(cycle, { baseline: ab }), (d) => assert.equal(depgraph(d).status, 0));
});

test("#916 a new cycle-closing edge refuses with exit 1 and names the edge", () => {
  withDir(scratch(cycle), (d) => {
    const r = depgraph(d);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /new import cycle edge: a\.mjs -> b\.mjs/);
  });
});

test("#916 an edge added inside a baselined component refuses", () => {
  const files = { ...cycle, "c.mjs": 'import "./a.mjs";\n', "a.mjs": 'import "./b.mjs";\nimport "./c.mjs";\n', "b.mjs": 'import "./a.mjs";\n' };
  withDir(scratch(files, { baseline: ab }), (d) => {
    const r = depgraph(d);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /new import cycle edge: a\.mjs -> c\.mjs/);
  });
});

test("#916 a stale baseline entry refuses until deleted", () => {
  withDir(scratch({ "a.mjs": 'import "./b.mjs";\n', "b.mjs": "export const b = 1;\n" }, { baseline: ab }), (d) => {
    const r = depgraph(d);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /stale baseline entry/);
  });
});

test("#916 a renamed module in a baselined cycle refuses and names the rebaseline remedy", () => {
  withDir(scratch({ "a.mjs": 'import "./c.mjs";\n', "c.mjs": 'import "./a.mjs";\n' }, { baseline: ab }), (d) => {
    const r = depgraph(d);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /no longer tracked/);
    assert.match(r.stderr, /--rebaseline/);
  });
});

test("#916 more than 255 violations still exit 1", () => {
  const files = {};
  for (let i = 0; i < 300; i++) {
    files[`a${i}.mjs`] = `import "./b${i}.mjs";\n`;
    files[`b${i}.mjs`] = `import "./a${i}.mjs";\n`;
  }
  withDir(scratch(files), (d) => assert.equal(depgraph(d).status, 1));
});

test("#916 a missing depcruise exits 3 and never fetches", () => {
  withDir(scratch(cycle, { tool: false }), (d) => {
    const r = depgraph(d);
    assert.equal(r.status, 3);
    assert.match(r.stderr, /safeinstall\.sh host ci/);
  });
});

test("#916 a rebaseline that adds entries main's baseline lacks refuses — the baseline never grows", () => {
  withDir(scratch(cycle), (d) => {
    assert.equal(depgraph(d, "--rebaseline").status, 0);
    const r = depgraph(d);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /baseline grew: a\.mjs -> b\.mjs/);
  });
});

test("#916 a depcruise that emits no JSON refuses with exit 1 and names the failure", () => {
  withDir(scratch({ "a.mjs": "export const a = 1;\n" }, { tool: false }), (d) => {
    mkdirSync(join(d, "node_modules", ".bin"), { recursive: true });
    const stub = join(d, "node_modules", ".bin", "depcruise");
    writeFileSync(stub, "#!/bin/sh\necho oops >&2\nexit 2\n", { mode: 0o755 });
    const r = depgraph(d);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /depgraph: depcruise produced no JSON \(exit 2\)/);
  });
});

test("#916 with no main ref resolving the run warns and still passes", () => {
  withDir(scratch({ "a.mjs": "export const a = 1;\n" }), (d) => {
    spawnSync("git", ["branch", "-m", "trunk"], { cwd: d });
    const env = { ...process.env, DEPGRAPH_ROOT: d };
    delete env.DEPGRAPH_BASE_REF;
    const r = spawnSync("node", [WRAPPER], { cwd: d, encoding: "utf8", env });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /no main ref resolves/);
  });
});
