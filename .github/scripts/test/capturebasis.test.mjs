import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const denyUrl = new URL("../../../.github/scripts/egress-deny.mjs", import.meta.url);
const { planForTree, wrapArgv, FORWARDED_ENV, CONTAINER_ALIAS } = await import(denyUrl.href);

const SYNC_DIR = join(ROOT, "afk-run", "src");
const afksyncFiles = [join(SYNC_DIR, "afksync.mjs"), ...readdirSync(join(SYNC_DIR, "afksync")).map((f) => join(SYNC_DIR, "afksync", f))];
const afksyncSrc = afksyncFiles.map((f) => readFileSync(f, "utf8")).join("\n");
const convSrc = readFileSync(join(ROOT, "harness", "lib", "v8tolcov.mjs"), "utf8");

function fakeDeps(handlers) {
  return {
    spawnSync: (cmd, args) => {
      for (const h of handlers) {
        const r = h(cmd, args);
        if (r) return r;
      }
      return { status: 0, stdout: "", stderr: "" };
    },
  };
}
const unshareEperm = (cmd, args) =>
  cmd === "unshare" && args[0] === "-n" ? { status: 1, stdout: "", stderr: "unshare: unshare failed: Operation not permitted" } : null;
const dockerOk = (cmd, args) => (cmd === "docker" && args[0] === "version" ? { status: 0, stdout: "27.3.1", stderr: "" } : null);
const imageOk = (cmd, args) => (cmd === "docker" && args[0] === "image" ? { status: 0, stdout: "[]", stderr: "" } : null);
const gitTop = (cmd) => (cmd === "git" ? { status: 0, stdout: "/tmp/repo\n", stderr: "" } : null);

test("the egress rung carries the capture's dump path verbatim — no rewrite, one-line reason", () => {
  const entry = FORWARDED_ENV.find((e) => e.key === "NODE_V8_COVERAGE");
  assert.ok(entry, "without this entry the docker rung drops NODE_V8_COVERAGE and the boundary records a degenerate 1-file capture (the #663 strand)");
  assert.equal(entry.rewrite, undefined, "the value is workdir-relative — it must cross the boundary unchanged, never rewritten");
  assert.match(entry.because, /workdir/, "the reason names why a relative path is safe to carry");
});

test("the container alias is one constant, pinned across the wrapper and the converter", () => {
  const m = convSrc.match(/const DUMP_ALIAS = "([^"]+)"/);
  assert.ok(m, "v8tolcov names the alias");
  assert.equal(m[1], CONTAINER_ALIAS, "the converter's alias must equal the wrapper's CONTAINER_ALIAS — dumps carry the alias prefix only inside the rung");
  assert.match(convSrc, /!absPath\.startsWith\(ROOT \+ sep\) && absPath\.startsWith\(DUMP_ALIAS \+ sep\)/, "the strip is guarded: a path already under ROOT (sandbox and worktree runs sit under the alias) must attribute directly, never re-prefixed");
});

test("afksync sets the capture env workdir-relative and bounds the conversion", () => {
  assert.match(afksyncSrc, /NODE_V8_COVERAGE = "coverage\/v8"/, "relative value: resolves against the worktree cwd in every rung");
  assert.doesNotMatch(afksyncSrc, /join\(wt, "coverage", "v8"\)/, "the absolute worktree join is gone — it never survived the docker env allowlist");
  assert.match(afksyncSrc, /"--min-files", "\d+"/, "the boundary's conversion carries a degenerate-capture floor");
});

test("the docker rung forwards the relative value unchanged", () => {
  const plan = planForTree("/tmp/repo-tree", { PWD: "/tmp/repo-tree" }, fakeDeps([unshareEperm, dockerOk, imageOk, gitTop]));
  assert.equal(plan.mode, "docker");
  const argv = wrapArgv(["node", "suite-guard.mjs"], plan, { NODE_V8_COVERAGE: "coverage/v8" });
  const i = argv.indexOf("NODE_V8_COVERAGE=coverage/v8");
  assert.ok(i > 0, `the container env must carry the relative value verbatim, got: ${argv.filter((a) => a.includes("NODE_V8_COVERAGE")).join(" ")}`);
  assert.equal(argv[i - 1], "-e", "the value rides a -e docker flag, never a rewrite");
});

function fixtureTree() {
  const root = mkdtempSync(join(tmpdir(), "capturebasis-"));
  const src = "export function add(a, b) {\n  return a + b;\n}\n";
  mkdirSync(join(root, "herdr", "src"), { recursive: true });
  writeFileSync(join(root, "herdr", "src", "tiny.mjs"), src);
  const v8 = join(root, "coverage", "v8");
  mkdirSync(v8, { recursive: true });
  writeFileSync(
    join(v8, "dump.json"),
    JSON.stringify({
      result: [
        {
          url: `file://${CONTAINER_ALIAS}/herdr/src/tiny.mjs`,
          functions: [{ functionName: "", ranges: [{ startOffset: 0, endOffset: src.length, count: 1 }], isBlockCoverage: false }],
        },
      ],
    }),
  );
  return { root, v8 };
}

test("dumps written inside the rung attribute to the tree through the alias prefix", () => {
  const { root, v8 } = fixtureTree();
  const out = join(root, "coverage", "out");
  mkdirSync(out, { recursive: true });
  const r = spawnSync(process.execPath, [join(ROOT, "harness", "lib", "v8tolcov.mjs"), "--v8", v8, "--out", out, "--root", root], {
    encoding: "utf8",
    cwd: ROOT,
  });
  try {
    assert.equal(r.status, 0, `converter failed: ${r.stderr}`);
    const lcov = readFileSync(join(out, "js-lcov.info"), "utf8");
    assert.match(lcov, /SF:herdr\/src\/tiny\.mjs/, `the alias-prefixed URL must map to the tracked path, got:\n${lcov}`);
    assert.match(lcov, /DA:2,1/, "the covered line is measured");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a near-copy one newline longer contributes no line past the tracked file", () => {
  const { root, v8 } = fixtureTree();
  const copyDir = mkdtempSync(join(tmpdir(), "v8copy-"));
  const tracked = readFileSync(join(root, "herdr", "src", "tiny.mjs"), "utf8");
  writeFileSync(join(copyDir, "tiny.mjs"), `${tracked}\n`);
  const out = join(root, "coverage", "out");
  mkdirSync(out, { recursive: true });
  writeFileSync(
    join(v8, "dump.json"),
    JSON.stringify({ result: [{ url: `file://${join(copyDir, "tiny.mjs")}`, functions: [{ functionName: "", ranges: [{ startOffset: 0, endOffset: tracked.length + 1, count: 1 }], isBlockCoverage: false }] }] }),
  );
  const r = spawnSync(process.execPath, [join(ROOT, "harness", "lib", "v8tolcov.mjs"), "--v8", v8, "--out", out, "--root", root], { encoding: "utf8", cwd: ROOT });
  try {
    assert.equal(r.status, 0, `converter failed: ${r.stderr}`);
    const lcov = readFileSync(join(out, "js-lcov.info"), "utf8");
    assert.match(lcov, /SF:herdr\/src\/tiny\.mjs/, "the near-copy attributes to its tracked twin by basename");
    assert.match(lcov, /DA:3,1/, "the tracked file's own last line stays measured");
    assert.doesNotMatch(lcov, /DA:4,/, "no line past the tracked file may be recorded — a copy's extra newline is not a line of this tree (it is what #663's key-verify refused)");
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(copyDir, { recursive: true, force: true });
  }
});

test("a capture under the floor refuses at the converter and records nothing", () => {
  const { root, v8 } = fixtureTree();
  const out = join(root, "coverage", "out");
  const r = spawnSync(process.execPath, [join(ROOT, "harness", "lib", "v8tolcov.mjs"), "--v8", v8, "--out", out, "--root", root, "--min-files", "2"], {
    encoding: "utf8",
    cwd: ROOT,
  });
  try {
    assert.equal(r.status, 3, `a degenerate capture must exit 3, got ${r.status}: ${r.stderr}`);
    assert.match(r.stderr, /degenerate capture: 1 measured file\(s\) < floor 2/);
    assert.equal(existsSync(join(out, "js-lcov.info")), false, "no lcov is written for a degenerate capture — nothing to record");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
