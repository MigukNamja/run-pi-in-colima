import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const WRAPPER = resolve(import.meta.dirname, "../../../cezar/md2html.sh");

function withStubPython(fn) {
  const dir = mkdtempSync(join(tmpdir(), "md2html-"));
  try {
    const py = join(dir, "python");
    writeFileSync(py, '#!/usr/bin/env bash\nif [ "$1" = -c ]; then echo "markdown 3.10.2"; else printf "ran %s\\n" "$*"; fi\n');
    chmodSync(py, 0o755);
    return fn(dir, py);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const runWrapper = (env, args) => spawnSync("bash", [WRAPPER, ...args], { encoding: "utf8", env: { ...process.env, ...env } });

test("md2html reports the venv's markdown version for the census", () => {
  withStubPython((dir, py) => {
    const r = runWrapper({ MD2HTML_PYTHON: py, MD2HTML_SCRIPT: join(dir, "absent.py") }, ["--markdown-version"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "markdown 3.10.2\n");
  });
});

test("md2html runs the skill's script from the mount, passing every argument through", () => {
  withStubPython((dir, py) => {
    const script = join(dir, "md2html.py");
    writeFileSync(script, "");
    const r = runWrapper({ MD2HTML_PYTHON: py, MD2HTML_SCRIPT: script }, ["in.md", "-o", "out.html"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `ran ${script} in.md -o out.html\n`);
  });
});

test("md2html names the missing skills mount instead of a python traceback", () => {
  withStubPython((dir, py) => {
    const r = runWrapper({ MD2HTML_PYTHON: py, MD2HTML_SCRIPT: join(dir, "absent.py") }, ["in.md"]);
    assert.equal(r.status, 3);
    assert.match(r.stderr, /skills mount from the host is missing/);
  });
});
