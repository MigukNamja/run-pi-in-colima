/**
 * Seam: the no-comments policy gate's python fixtures — python3 decides
 * what parses and what is a comment (part of the
 * comment-gate/src/nocomments.mjs spec family).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, flaggedLines, scratch, TOOL, ROOT } from "./lib/gate-harness.mjs";

/** ----- python ----- */
test("py differential: strings and f-strings never flagged, comments flagged", () => {
  const code = [
    '#!/usr/bin/env python3',
    'S = "# not a comment"',
    'F = f"{x} # still a string"',
    "D = '# also'",
    'def f(a):  # trailing',
    '    return a',
    '',
  ].join("\n");
  const py = spawnSync("python3", ["-c", `import ast; ast.parse(${JSON.stringify(code)})`]);
  assert.equal(py.status, 0, "fixture must be valid python");
  const r = check("probe.py", code);
  assert.equal(r.status, 1);
  assert.deepEqual(flaggedLines(r), [5]);
  assert.match(r.stdout, /# trailing/);
});

test("py differential: docstrings are not comments", () => {
  const r = check("probe.py", 'def f():\n    """Doc, not a comment."""\n    return 1\n');
  assert.equal(r.status, 0);
});

test("py differential: a file tokenize cannot read is an internal error, exit 2", () => {
  const file = scratch("probe.py", "x = (1,\n");
  const r = spawnSync(process.execPath, [TOOL, "check", file], { encoding: "utf8", cwd: ROOT });
  assert.equal(r.status, 2, `tool said:\n${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /python3 tokenize failed/);
  assert.match(r.stderr, /multi-line statement/, "the report names what python3's tokenizer could not read, not a stand-in for it");
});

function onPath(name) {
  const hit = (process.env.PATH ?? "").split(":").map((d) => join(d, name)).find((p) => existsSync(p));
  assert.ok(hit, `${name} is on this machine's PATH`);
  return hit;
}

function probeSandbox(fn) {
  const dir = join(tmpdir(), `nocomments-probe-${process.pid}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  try {
    const run = (file) => spawnSync(process.execPath, [TOOL, "check", file], {
      encoding: "utf8",
      cwd: ROOT,
      env: { ...process.env, PATH: dir },
    });
    return fn(dir, run);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("py: a python3 the machine cannot run is named as a probe that never answered", () => {
  const file = scratch("probe.py", "x = 1\n");
  probeSandbox((dir, run) => {
    symlinkSync(onPath("git"), join(dir, "git"));
    const r = run(file);
    assert.equal(r.status, 2, `tool said:\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /the python3 probe never answered/);
    assert.match(r.stderr, /install python3 and put it on PATH/, "a probe that never started is named with its remedy, not as a tokenize failure");
  });
});

test("py: a python3 that answers for the wrong number of sources is named as a mismatch", () => {
  const file = scratch("probe.py", "x = 1\n");
  probeSandbox((dir, run) => {
    symlinkSync(onPath("git"), join(dir, "git"));
    writeFileSync(join(dir, "python3"), "#!/bin/sh\nwhile IFS= read -r line; do :; done\nprintf '[[],[],[]]'\n", { mode: 0o755 });
    const r = run(file);
    assert.equal(r.status, 2, `tool said:\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /the python3 probe answered 3 for the 1 sources asked for/, "the report says what came back, not a stand-in for it");
  });
});

const WIDER_THAN_A_PIPE = ["# leading comment", ...Array.from({ length: 20000 }, (_, i) => `x_${i} = ${i}`), ""].join("\n");

function shim(dir, answer, exitStatus = 0) {
  symlinkSync(onPath("git"), join(dir, "git"));
  writeFileSync(join(dir, "python3"), `#!/bin/sh\nprintf '${answer}'\nexit ${exitStatus}\n`, { mode: 0o755 });
}

test("py: an answer that landed before a refused write still decides the outcome", () => {
  const file = scratch("probe.py", WIDER_THAN_A_PIPE);
  probeSandbox((dir, run) => {
    shim(dir, "[[[1,0,1,17]]]");
    const r = run(file);
    assert.equal(r.status, 1, `the probe answered, so its answer is the finding: ${r.stdout}${r.stderr}`);
    assert.deepEqual(flaggedLines(r), [1]);
  });
});

test("py: an answer cut off mid-JSON is not an answer", () => {
  const file = scratch("probe.py", WIDER_THAN_A_PIPE);
  probeSandbox((dir, run) => {
    shim(dir, "[[1,0,1,17]");
    const r = run(file);
    assert.equal(r.status, 2, `tool said:\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /the python3 probe never answered/);
    assert.match(r.stderr, /EPIPE/, "the fixture is wide enough that the write is refused, so this pins the half answer, not a quiet run");
  });
});

test("py: an answer from a probe that then reported failure is not trusted", () => {
  const file = scratch("probe.py", WIDER_THAN_A_PIPE);
  probeSandbox((dir, run) => {
    shim(dir, "[[[1,0,1,17]]]", 1);
    const r = run(file);
    assert.equal(r.status, 2, `the probe reported failure, so its answer is not the finding: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /the python3 probe never answered/);
    assert.match(r.stderr, /EPIPE/);
  });
});
