import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { committedBytes } from "./lib/committedbytes.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const LIB = join(ROOT, "bin", "lib", "afkrenderparity.sh");
const SYNC = join(ROOT, "bin", "lib", "afksync.sh");
const GUARD = "delete process.env.ANTHROPIC_API_KEY;\n";
const ANCHOR = "delete process.env.TENSORX_API_KEY;\n";
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };

let dir, repo, modelsThree, modelsFour;

function sh(cwd, script, extraEnv = {}) {
  return spawnSync("bash", ["-c", script], { cwd, encoding: "utf8", env: { ...GIT_ENV, ...extraEnv } });
}

function withGuard(text) {
  assert.ok(text.includes(ANCHOR), "the committed render lost its provider-delete block — the fixture's anchor moved");
  return text.replace(ANCHOR, ANCHOR + GUARD);
}

function dirty(main = true, tui = true) {
  if (main) writeFileSync(join(repo, ".sandcastle", "main.mts"), withGuard(committedBytes(repo, ".sandcastle/main.mts").toString("utf8")));
  if (tui) writeFileSync(join(repo, ".sandcastle", "tui.mts"), withGuard(committedBytes(repo, ".sandcastle/tui.mts").toString("utf8")));
}

function restore() {
  const r = sh(repo, "git checkout -q -- . && git status --porcelain --untracked-files=no");
  assert.equal(r.stdout.trim(), "", r.stderr);
}

function home(name, text) { mkdirSync(join(dir, name, ".pi", "agent"), { recursive: true });
  writeFileSync(join(dir, name, ".pi", "agent", "models.json"), text); return join(dir, name);
}

function recognise(homeDir = modelsFour) {
  return sh(repo, `source ${JSON.stringify(LIB)}; afkrender_is_own_render`, { HOME: homeDir });
}

before(() => {
  dir = mkdtempSync(join(tmpdir(), "afkrenderparity-"));
  repo = join(dir, "repo");
  const seed = sh(ROOT, `mkdir -p ${JSON.stringify(repo)} && git archive HEAD bin tui-run/src comment-gate package-lock.json .sandcastle/main.mts .sandcastle/tui.mts | tar -x -C ${JSON.stringify(repo)}`);
  assert.equal(seed.status, 0, seed.stderr);
  const init = sh(repo, "git init -q . && git add -A && git commit -q -m seed");
  assert.equal(init.status, 0, init.stderr);
  symlinkSync(join(ROOT, "node_modules"), join(repo, "node_modules"));
  const three = JSON.parse(readFileSync(join(ROOT, "test", "fixtures", "models.json"), "utf8"));
  modelsThree = home("three", JSON.stringify(three));
  const four = structuredClone(three);
  four.providers.anthropic = { ...four.providers.greenpt, apiKey: "${ANTHROPIC_API_KEY}" };
  modelsFour = home("four", JSON.stringify(four));
});

after(() => rmSync(dir, { recursive: true, force: true }));

test("#711: the exact render of the new provider set is recognised as the preflight's own", () => {
  dirty();
  try {
    const r = recognise();
    assert.equal(r.status, 0, r.stderr);
  } finally {
    restore();
  }
});

test("#711: a one-byte change to either file refuses", () => {
  for (const file of ["main.mts", "tui.mts"]) {
    dirty();
    try {
      const p = join(repo, ".sandcastle", file);
      writeFileSync(p, readFileSync(p, "utf8").replace(GUARD, "delete process.env.ANTHROPIC_API_KEY ;\n"));
      assert.notEqual(recognise().status, 0, `${file} with one extra byte must refuse`);
    } finally {
      restore();
    }
  }
});

test("#711: a provider-input change without a re-render refuses", () => {
  dirty();
  try {
    assert.notEqual(recognise(modelsThree).status, 0, "the render carries a guard the current provider set does not declare");
  } finally {
    restore();
  }
});

test("#711: one file of the pair rendered and the other not refuses — the pair is judged together", () => {
  dirty(true, false);
  try {
    assert.notEqual(recognise().status, 0);
  } finally {
    restore();
  }
});

test("#711: an extra dirty tracked file refuses", () => {
  dirty();
  try {
    writeFileSync(join(repo, "package-lock.json"), " ");
    assert.notEqual(recognise().status, 0);
  } finally {
    restore();
  }
});

test("#711: a missing or unparsable provider source refuses", () => {
  dirty();
  try {
    assert.notEqual(recognise(join(dir, "absent")).status, 0);
    assert.notEqual(recognise(home("bad", "{ not json")).status, 0);
  } finally {
    restore();
  }
});

test("#711: the preflight passes on the recognised render and still refuses other dirt", () => {
  dirty();
  try {
    const ok = sh(repo, `source ${JSON.stringify(SYNC)}; die() { printf '%s\\n' "$*" >&2; exit 1; }; afksync_preflight`, { HOME: modelsFour });
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stderr, /provider-set render/);
    writeFileSync(join(repo, "package-lock.json"), " ");
    const refused = sh(repo, `source ${JSON.stringify(SYNC)}; die() { printf '%s\\n' "$*" >&2; exit 1; }; afksync_preflight`, { HOME: modelsFour });
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /uncommitted changes/);
  } finally {
    restore();
  }
});

test("#711: the twin guards read the committed bytes, so a recognised render does not fail them", () => {
  dirty();
  try {
    const live = readFileSync(join(repo, ".sandcastle", "main.mts"));
    const committed = committedBytes(repo, ".sandcastle/main.mts");
    assert.ok(!live.equals(committed));
    assert.ok(!committed.toString("utf8").includes(GUARD));
  } finally {
    restore();
  }
});
