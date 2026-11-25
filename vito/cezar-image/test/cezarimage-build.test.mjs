import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildImage } from "../src/cezarimage/cezarimage-build.mjs";

const SHA = "c".repeat(40);

function fakes({ head = SHA, porcelain = "" } = {}) {
  const calls = { git: [], run: [], docker: [] };
  return {
    calls,
    git: (dir, a) => { calls.git.push(a); return a[0] === "rev-parse" ? head : porcelain; },
    run: (cmd, a) => { calls.run.push([cmd, a]); return ""; },
    docker: (a) => { calls.docker.push(a); },
    makeDir: () => mkdtempSync(join(tmpdir(), "cezarimage-test-")),
  };
}

test("a pinned clean tree builds with the pinned args and removes the context", () => {
  const f = fakes();
  let ctxSeen;
  const docker = (a) => {
    ctxSeen = a.at(-1);
    assert.ok(existsSync(join(ctxSeen, "Dockerfile")));
    assert.ok(existsSync(join(ctxSeen, "src", "cezarimage", "cezarimage-entry.mjs")));
    f.docker(a);
  };
  const r = buildImage({ tree: "/t", sha: SHA, docker, git: f.git, run: f.run, makeDir: f.makeDir });
  assert.equal(f.calls.docker.length, 1);
  assert.ok(f.calls.docker[0].includes(`CEZAR_SHA=${SHA}`));
  assert.equal(existsSync(ctxSeen), false);
  assert.equal(r.args.at(-1), ctxSeen);
  assert.match(f.calls.run[0][1].join(" "), /archive/);
});

test("an unpinned sha, a dirty tree and a moved HEAD never reach docker", () => {
  for (const [sha, opts] of [["vito", {}], [SHA, { porcelain: "?? x" }], [SHA, { head: "d".repeat(40) }]]) {
    const f = fakes(opts);
    assert.throws(() => buildImage({ tree: "/t", sha, docker: f.docker, git: f.git, run: f.run, makeDir: f.makeDir }));
    assert.equal(f.calls.docker.length, 0);
  }
});

test("the shell wrapper only delegates to the cli", () => {
  const sh = readFileSync(new URL("../build.sh", import.meta.url), "utf8");
  assert.match(sh, /cezarimage-cli\.mjs/);
});
