import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readAllFiles } from "../../../../harness/lib/readall.mjs";
import { PAIR_SRC, ROOT, makeInteractivesliceRepo, runInteractiveslicePhase, readBucket } from "../../../../harness/lib/interactiveslicekit.mjs";

const stagedPairPath = (dir, rel) => join(dir, ".sandcastle", ".pi", "extensions", ...rel.split("/"));

test("#374: a fresh repo gets prompt-history.ts, ask-user-question.ts and subagent/ provisioned from the installer checkout", () => {
  const { dir, home } = makeInteractivesliceRepo();
  try {
    const { r } = runInteractiveslicePhase(dir, home);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    const pairRel = (rel) => join(".sandcastle", ".pi", "extensions", ...rel.split("/"));
    const rels = ["prompt-history.ts", "ask-user-question.ts", "subagent/index.ts", "subagent/agents.ts"];
    const staged = readAllFiles(dir, rels.map(pairRel)), sources = readAllFiles(ROOT, rels.map(pairRel));
    for (const rel of rels) {
      assert.ok(existsSync(stagedPairPath(dir, rel)), `the repo-owned extension must exist after a fresh provision: ${rel}`);
      assert.ok(
        staged.get(pairRel(rel)).equals(sources.get(pairRel(rel))),
        `the staged ${rel} must be the byte-exact installer copy (the repo file is the source of truth)`,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#556 a deliberate edit inside an existing ask-user-question.ts is never clobbered — the drift warns", () => {
  const { dir, home } = makeInteractivesliceRepo();
  try {
    mkdirSync(join(dir, ".sandcastle", ".pi", "extensions"), { recursive: true });
    writeFileSync(stagedPairPath(dir, "ask-user-question.ts"), readFileSync(join(PAIR_SRC, "ask-user-question.ts"), "utf8") + "\n// deliberate local edit\n");
    const { r, buckets } = runInteractiveslicePhase(dir, home);
    assert.equal(r.status, 0, `the run must survive a differing file: ${r.stderr}`);
    assert.ok(
      readFileSync(stagedPairPath(dir, "ask-user-question.ts"), "utf8").endsWith("// deliberate local edit\n"),
      "repo-owned: the local edit must survive the re-run",
    );
    assert.match(readBucket(readFileSync(buckets, "utf8"), "warnings"), /ask-user-question\.ts differs from the installer's/, "the file drift must be warned about");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#374: an existing prompt-history.ts is never clobbered — a drift from the installer copy warns", () => {
  const { dir, home } = makeInteractivesliceRepo();
  try {
    mkdirSync(join(dir, ".sandcastle", ".pi", "extensions"), { recursive: true });
    writeFileSync(stagedPairPath(dir, "prompt-history.ts"), readFileSync(join(PAIR_SRC, "prompt-history.ts"), "utf8") + "\n// deliberate local edit\n");
    const { r, buckets } = runInteractiveslicePhase(dir, home);
    assert.equal(r.status, 0, `the run must survive a differing file: ${r.stderr}`);
    assert.ok(
      readFileSync(stagedPairPath(dir, "prompt-history.ts"), "utf8").endsWith("// deliberate local edit\n"),
      "repo-owned: the local edit must survive the re-run",
    );
    assert.match(readBucket(readFileSync(buckets, "utf8"), "warnings"), /prompt-history\.ts differs from the installer's/, "the file drift must be warned about");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#374: a deliberate edit inside an existing subagent/ is never clobbered — the DIRECTORY drift warns (recursively compared)", () => {
  const { dir, home } = makeInteractivesliceRepo();
  try {
    mkdirSync(join(dir, ".sandcastle", ".pi", "extensions", "subagent"), { recursive: true });
    writeFileSync(stagedPairPath(dir, "subagent/index.ts"), readFileSync(join(PAIR_SRC, "subagent", "index.ts"), "utf8") + "\n// deliberate local edit\n");
    const { r, buckets } = runInteractiveslicePhase(dir, home);
    assert.equal(r.status, 0, `the run must survive a directory drift: ${r.stderr}`);
    assert.ok(
      readFileSync(stagedPairPath(dir, "subagent/index.ts"), "utf8").endsWith("// deliberate local edit\n"),
      "repo-owned: the local edit must survive the re-run (a host mirror would have reverted it)",
    );
    const warns = readBucket(readFileSync(buckets, "utf8"), "warnings");
    assert.match(warns, /subagent differs from the installer's/, "the warn names the compared item, not just the directory");
    assert.match(warns, /index\.ts differ|Only in/, "the warn carries the recursive diff's evidence — a file-only cmp -s on the directory exits 2 on both identical and differing copies, so this shape pins diff -r");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#374: a byte-identical provisioned set re-runs clean — no false drift warning from the directory case", () => {
  const { dir, home } = makeInteractivesliceRepo();
  try {
    const first = runInteractiveslicePhase(dir, home);
    assert.equal(first.r.status, 0, `first provision must succeed: ${first.r.stderr}`);
    const { r, buckets } = runInteractiveslicePhase(dir, home);
    assert.equal(r.status, 0, `second provision must succeed: ${r.stderr}`);
    const warns = readBucket(readFileSync(buckets, "utf8"), "warnings");
    assert.ok(!warns.includes("differs from the installer's"), `byte-identical copies must not warn — cmp -s on identical FILES exits 0, but on DIRECTORIES it exits 2, so the directory case demands diff -rq; warnings were: ${warns}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

