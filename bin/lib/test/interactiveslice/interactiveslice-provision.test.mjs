import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { makeInteractivesliceRepo, FORK_SRC, runInteractiveslicePhase, readBucket } from "../../../../harness/lib/interactiveslicekit.mjs";

test("#184: a fresh repo gets the broker fork provisioned from the installer checkout", () => {
  const { dir, home } = makeInteractivesliceRepo();
  try {
    const { r } = runInteractiveslicePhase(dir, home);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    const staged = join(dir, ".sandcastle", ".pi", "extensions", "herdr-agent-state.ts");
    assert.ok(existsSync(staged), "the fork must exist in .sandcastle/.pi/extensions/ after a fresh provision");
    assert.ok(readFileSync(staged).equals(readFileSync(FORK_SRC)), "the staged fork must be the byte-exact installer copy");
    assert.match(readFileSync(staged, "utf8"), /REPO-OWNED FORK/, "and it is the fork (review-gate header), not stock");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#184: an existing fork is never clobbered — a drift from the installer copy warns", () => {
  const { dir, home } = makeInteractivesliceRepo();
  try {
    const staged = join(dir, ".sandcastle", ".pi", "extensions", "herdr-agent-state.ts");
    mkdirSync(join(dir, ".sandcastle", ".pi", "extensions"), { recursive: true });
    writeFileSync(staged, readFileSync(FORK_SRC, "utf8") + "\n// deliberate local edit\n");
    const { r, buckets } = runInteractiveslicePhase(dir, home);
    assert.equal(r.status, 0, `the run must survive a differing fork: ${r.stderr}`);
    assert.ok(readFileSync(staged, "utf8").endsWith("// deliberate local edit\n"), "repo-owned: the local edit must survive the re-run");
    assert.match(readBucket(readFileSync(buckets, "utf8"), "warnings"), /differs from the installer/, "the drift must be warned about");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#184: a stock herdr copy staged into the repo is still refused (silent-clobber tripwire kept)", () => {
  const { dir, home } = makeInteractivesliceRepo();
  try {
    const staged = join(dir, ".sandcastle", ".pi", "extensions", "herdr-agent-state.ts");
    mkdirSync(join(dir, ".sandcastle", ".pi", "extensions"), { recursive: true });
    writeFileSync(staged, "// installed by herdr\n// managed by herdr\n// HERDR_INTEGRATION_ID=pi\nexport default function (pi) {}\n");
    const { r } = runInteractiveslicePhase(dir, home);
    assert.equal(r.status, 9, "the stock copy must die with the host die() (exit 9)");
    assert.match(r.stderr, /not the repo's fork/, "the refusal must name the clobber");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("#595: a clean advisor pick promotes to the host config at staging time and is consumed", () => {
  const { dir, home } = makeInteractivesliceRepo();
  try {
    const pickBody = `${JSON.stringify({ advisor: "greenpt/kimi-k3", advisorEffort: "high" }, null, 2)}\n`;
    writeFileSync(join(dir, ".sandcastle", "advisor.pick.json"), pickBody);
    const { r } = runInteractiveslicePhase(dir, home);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    assert.ok(!existsSync(join(dir, ".sandcastle", "advisor.pick.json")), "the pick must be consumed by the promotion");
    assert.equal(readFileSync(join(home, ".pi", "agent", "advisor.json"), "utf8"), pickBody, "the pick replaces the host config");
    assert.ok(readFileSync(join(dir, ".sandcastle", "advisor.json"), "utf8").includes("kimi-k3"), "the promoted config is what stages for the mount");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#595: a dirty advisor pick is refused — the host config is untouched and the pick is removed", () => {
  const { dir, home } = makeInteractivesliceRepo();
  try {
    const homeBefore = readFileSync(join(home, ".pi", "agent", "advisor.json"), "utf8");
    writeFileSync(join(dir, ".sandcastle", "advisor.pick.json"), `${JSON.stringify({ apiKey: "sk-0123456789abcdef" }, null, 2)}\n`);
    const { r, buckets } = runInteractiveslicePhase(dir, home);
    assert.equal(r.status, 0, "a refused pick must not kill the provisioning run");
    assert.ok(!existsSync(join(dir, ".sandcastle", "advisor.pick.json")), "the refused pick must be removed");
    assert.equal(readFileSync(join(home, ".pi", "agent", "advisor.json"), "utf8"), homeBefore, "the host config must be untouched by a refused pick");
    assert.match(readBucket(readFileSync(buckets, "utf8"), "warnings"), /advisor\.pick\.json/, "the refusal must be warned about");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

