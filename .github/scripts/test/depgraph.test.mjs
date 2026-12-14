import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { runCaptured } from "../../../harness/lib/runcaptured.mjs";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cpTree } from "../../../harness/lib/cptree.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const DIR_REL = ".github/scripts/depgraph";
const WRAPPER = join(ROOT, DIR_REL, "depgraph.mjs");

function scratch(files, { baseline = [], tool = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "depgraph-"));
  mkdirSync(join(dir, DIR_REL), { recursive: true });
  cpTree(join(ROOT, DIR_REL, "depcruise.config.cjs"), join(dir, DIR_REL, "depcruise.config.cjs"));
  writeFileSync(join(dir, DIR_REL, "baseline.json"), JSON.stringify({ edges: baseline }));
  if (tool) symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  const git = (words) => spawnSync("git", words, { cwd: dir, encoding: "utf8" });
  git(["init", "-q"]);
  git(["add", "-A", "-f"]);
  git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "x"]);
  return dir;
}

function depgraph(dir, words = []) {
  return spawnSync("node", [WRAPPER, ...words], {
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
    assert.match(r.stderr, /worktreeprovision\.sh/);
    assert.doesNotMatch(r.stderr, /safeinstall/);
  });
});

test("#916 a rebaseline that adds entries main's baseline lacks refuses — the baseline never grows", () => {
  withDir(scratch(cycle), (d) => {
    assert.equal(depgraph(d, ["--rebaseline"]).status, 0);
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

let plainLoaded = null;

async function inProcess(dir, argv = []) {
  let code;
  let err = "";
  process.argv = [process.argv[0], WRAPPER, ...argv];
  process.env.DEPGRAPH_ROOT = dir;
  delete process.env.DEPGRAPH_BASE_REF;
  process.exit = (c) => {
    code = c;
  };
  process.stderr.write = (s) => {
    err += s;
    return true;
  };
  try {
    plainLoaded = await import(WRAPPER);
  } finally {
    const saved = { argv: process.argv, exit: process.exit, write: process.stderr.write, root: process.env.DEPGRAPH_ROOT, ref: process.env.DEPGRAPH_BASE_REF };
    Object.assign(process, { argv: saved.argv, exit: saved.exit });
    process.stderr.write = saved.write;
    process.env.DEPGRAPH_ROOT = saved.root;
    if (saved.ref !== undefined) process.env.DEPGRAPH_BASE_REF = saved.ref;
  }
  return { code, err };
}

function stubbed(body) {
  const d = scratch({ "a.mjs": "export const a = 1;\n" }, { tool: false });
  mkdirSync(join(d, "node_modules", ".bin"), { recursive: true });
  writeFileSync(join(d, "node_modules", ".bin", "depcruise"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return d;
}

test("#916 in-process: a non-git root, junk depcruise output and an unresolvable main ref are each reported", async () => {
  const bare = mkdtempSync(join(tmpdir(), "depgraph-bare-"));
  mkdirSync(join(bare, "node_modules", ".bin"), { recursive: true });
  writeFileSync(join(bare, "node_modules", ".bin", "depcruise"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const gitless = await inProcess(bare);
  rmSync(bare, { recursive: true, force: true });
  assert.equal(gitless.code, 1);
  assert.match(gitless.err, /depgraph: /);

  const direct = stubbed("echo oops >&2; exit 2");
  assert.throws(() => plainLoaded.cruise(direct, ["a.mjs"]), /depcruise produced no JSON \(exit 2\)/);
  rmSync(direct, { recursive: true, force: true });

  const silent = stubbed("exit 4");
  assert.throws(() => plainLoaded.cruise(silent, ["a.mjs"]), /depcruise produced no JSON \(exit 4\): $/);
  rmSync(silent, { recursive: true, force: true });

  const ok = stubbed('echo \'{"modules":[]}\'');
  await runCaptured("git", ["branch", "-m", "trunk"], { cwd: ok });
  const saved = process.stderr.write;
  let warn = "";
  process.stderr.write = (t) => ((warn += t), true);
  delete process.env.DEPGRAPH_BASE_REF;
  const base = plainLoaded.mainBaseline(ok);
  process.stderr.write = saved;
  rmSync(ok, { recursive: true, force: true });
  assert.equal(base, null);
  assert.match(warn, /no main ref resolves/);
});

test("#916 a depcruise that prints no JSON refuses with exit 1 and names its exit", () => {
  withDir(scratch({ "a.mjs": "export const a = 1;\n" }, { tool: false }), (d) => {
    mkdirSync(join(d, "node_modules", ".bin"), { recursive: true });
    const bin = join(d, "node_modules", ".bin", "depcruise");
    writeFileSync(bin, "#!/bin/sh\necho boom >&2\nexit 2\n");
    chmodSync(bin, 0o755);
    const r = depgraph(d);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /depgraph: depcruise produced no JSON \(exit 2\).*boom/);
  });
});

test("#916 with no main ref resolving the never-grows check is skipped with a warning", () => {
  withDir(scratch({ "a.mjs": "export const a = 1;\n" }), (d) => {
    spawnSync("git", ["branch", "-m", "trunk"], { cwd: d });
    const env = { ...process.env, DEPGRAPH_ROOT: d };
    delete env.DEPGRAPH_BASE_REF;
    const r = spawnSync("node", [WRAPPER], { cwd: d, encoding: "utf8", env });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /no main ref resolves/);
  });
});
