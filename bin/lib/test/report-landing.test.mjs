import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixture, green, run } from "./report-helpers.mjs";

const MARKER = '{"kind":"untraceable","tickets":[661,662],"detail":"x"}\n';
const SHAS = { Dockerfile: "a".repeat(64), "Dockerfile.afk": "b".repeat(64) };
const STAMP_SHAS = { PIMIRROR_TPL_SHA_DOCKERFILE: SHAS.Dockerfile, PIMIRROR_TPL_SHA_DOCKERFILE_AFK: SHAS["Dockerfile.afk"] };
const refusedRows = (summary) => [...summary.matchAll(/^- \*\*REFUSED\*\* `landing`/gm)].length;
const renderNotes = (summary) => [...summary.matchAll(/^- \*\*NOTE\*\* `host render`/gm)].length;

function repoWith({ marker = MARKER, hosts = {} } = {}) {
  const f = fixture();
  const repo = join(f.dir, "repo");
  mkdirSync(join(repo, ".sandcastle"), { recursive: true });
  Object.entries(hosts).forEach(([name, body]) => writeFileSync(join(repo, ".sandcastle", name), body));
  spawnSync("git", ["init", "-q"], { cwd: repo });
  if (marker) writeFileSync(join(repo, ".sandcastle", "landing-refused.json"), marker);
  return { ...f, repo };
}

const freshHosts = () => ({
  Dockerfile: `FROM scratch\n# render stamp: tpl Dockerfile.tpl sha256:${SHAS.Dockerfile} — template changed? run bin/init-repo.sh\n`,
  "Dockerfile.afk": `FROM scratch\n# render stamp: tpl Dockerfile.afk.tpl sha256:${SHAS["Dockerfile.afk"]} — template changed? run bin/init-repo.sh\n`,
});

test("#693: a landing-refused marker gives SUMMARY.md its own REFUSED status line and never changes the verdict counts", () => {
  const f = repoWith();
  try {
    const out = join(f.dir, "reports");
    const r = run(["--only", "tests", "--trace", "--out", out], green(f), f.repo);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.match(summary, /^- \*\*REFUSED\*\* `landing` — .*kind untraceable, tickets 661,662\) — ready-for-human: the run exited 3/m);
    assert.match(summary, /2 passed, 0 failed, 1 skipped/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#1988: both Dockerfiles present, one refused landing writes exactly one REFUSED row", () => {
  const f = repoWith({ hosts: freshHosts() });
  try {
    const out = join(f.dir, "reports");
    const r = run(["--only", "tests", "--trace", "--out", out], green(f, STAMP_SHAS), f.repo);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.equal(refusedRows(summary), 1, `one refused landing is one row:\n${summary}`);
    assert.equal(renderNotes(summary), 0, `both stamps read ok, the only path the triple write took:\n${summary}`);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#1988: with neither Dockerfile present the single call still fires, so the row count is 1", () => {
  const f = repoWith();
  try {
    const out = join(f.dir, "reports");
    const r = run(["--only", "tests", "--trace", "--out", out], green(f), f.repo);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(refusedRows(readFileSync(join(out, "SUMMARY.md"), "utf8")), 1);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#693: no marker, no REFUSED line", () => {
  const f = repoWith({ marker: null });
  try {
    const out = join(f.dir, "reports");
    run(["--only", "tests", "--trace", "--out", out], green(f), f.repo);
    assert.ok(!readFileSync(join(out, "SUMMARY.md"), "utf8").includes("REFUSED"));
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});
