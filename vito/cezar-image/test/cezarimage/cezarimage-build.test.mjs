import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildImage } from "../../src/cezarimage/cezarimage-build.mjs";

const SHA = "c".repeat(40);
const PINS = {
  PI_CLI_PKG: "@earendil-works/pi-coding-agent@1.6.1",
  WEB_ACCESS_PKG: "pi-web-access@0.48.0",
  GITLEAKS_VERSION: "8.30.1",
  GITLEAKS_SHA256_X64: "a".repeat(64),
  GITLEAKS_SHA256_ARM64: "b".repeat(64),
  RW_VERSION: "9.9.9",
  NPM_VERSION: "12.2.3",
  MARKDOWN_VERSION: "3.10.2",
};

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

const dockerfileEntryFiles = () => {
  const df = readFileSync(new URL("../../Dockerfile", import.meta.url), "utf8");
  const line = df.split("\n").find((l) => l.startsWith("COPY src/cezarimage/"));
  return line.split(/\s+/).slice(1, -1).map((p) => p.split("/").pop());
};

test("a pinned clean tree builds a context that carries every file the Dockerfile copies", () => {
  const f = fakes();
  let ctxSeen;
  const docker = (a) => {
    ctxSeen = a.at(-1);
    assert.ok(existsSync(join(ctxSeen, "Dockerfile")));
    assert.ok(existsSync(join(ctxSeen, "src", "cezarimage", "cezarimage-entry.mjs")));
    for (const f of dockerfileEntryFiles()) assert.ok(existsSync(join(ctxSeen, "src", "cezarimage", f)), f);
    assert.ok(existsSync(join(ctxSeen, "image", "image-install.sh")));
    assert.ok(existsSync(join(ctxSeen, "image", "lib", "tools.sh")));
    assert.ok(existsSync(join(ctxSeen, "image", "lib", "tools.list")));
    assert.ok(existsSync(join(ctxSeen, "image", "lib", "release.sh")));
    f.docker(a);
  };
  buildImage({ tree: "/t", sha: SHA, docker, git: f.git, run: f.run, makeDir: f.makeDir, pins: PINS });
  assert.equal(f.calls.docker.length, 1);
});

test("a pinned clean tree builds with the pinned sha and removes the context", () => {
  const f = fakes();
  let ctxSeen;
  const docker = (a) => { ctxSeen = a.at(-1); f.docker(a); };
  const r = buildImage({ tree: "/t", sha: SHA, docker, git: f.git, run: f.run, makeDir: f.makeDir, pins: PINS });
  assert.equal(f.calls.docker.length, 1);
  assert.ok(f.calls.docker[0].includes(`CEZAR_SHA=${SHA}`));
  assert.equal(existsSync(ctxSeen), false);
  assert.equal(r.args.at(-1), ctxSeen);
  assert.match(f.calls.run[0][1].join(" "), /archive/);
});

test("an unpinned sha, a dirty tree and a moved HEAD never reach docker", () => {
  for (const [sha, opts] of [["vito", {}], [SHA, { porcelain: "?? x" }], [SHA, { head: "d".repeat(40) }]]) {
    const f = fakes(opts);
    assert.throws(() => buildImage({ tree: "/t", sha, docker: f.docker, git: f.git, run: f.run, makeDir: f.makeDir, pins: PINS }));
    assert.equal(f.calls.docker.length, 0);
  }
});

test("the shell wrapper only delegates to the cli", () => {
  const sh = readFileSync(new URL("../../build.sh", import.meta.url), "utf8");
  assert.match(sh, /cezarimage-cli\.mjs/);
});

test("every pin crosses to docker as a build arg", () => {
  const f = fakes();
  const r = buildImage({ tree: "/t", sha: SHA, docker: f.docker, git: f.git, run: f.run, makeDir: f.makeDir, pins: PINS });
  for (const [k, v] of Object.entries(PINS)) assert.ok(r.args.includes(`${k}=${v}`), k);
});

test("an unversioned pi package or an empty pin never reaches docker", () => {
  for (const bad of [{ PI_CLI_PKG: "@earendil-works/pi-coding-agent" }, { WEB_ACCESS_PKG: "pi-web-access" }, { RW_VERSION: "" }]) {
    const f = fakes();
    assert.throws(() => buildImage({ tree: "/t", sha: SHA, docker: f.docker, git: f.git, run: f.run, makeDir: f.makeDir, pins: { ...PINS, ...bad } }));
    assert.equal(f.calls.docker.length, 0);
  }
});

test("pins are read from the repo's own pin files when none are given", () => {
  const f = fakes();
  const run = (cmd, a) => { f.calls.run.push([cmd, a]); return cmd === "bash" ? Object.entries(PINS).map(([k, v]) => `${k}=${v}`).join("\n") : ""; };
  const r = buildImage({ tree: "/t", sha: SHA, docker: f.docker, git: f.git, run, makeDir: f.makeDir });
  assert.ok(r.args.includes(`RW_VERSION=${PINS.RW_VERSION}`));
  assert.ok(r.args.includes(`NPM_VERSION=${PINS.NPM_VERSION}`));
});
