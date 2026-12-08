import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnBackstopMs } from "../../harness/lib/spawnbackstop.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const TPL = resolve(ROOT, "bin", "lib", "slice", "tpl", "entrypoint.sh.tpl");
const RENDER = resolve(ROOT, "bin", "lib", "slice", "render.sh");

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));

function bootScene({ pick, staged, live }) {
  const dir = mkdtempSync(join(tmpdir(), "entrypointstage-"));
  const home = join(dir, "home");
  const ws = join(dir, "ws");
  const stage = join(home, ".sandcastle-config");
  mkdirSync(join(stage), { recursive: true });
  mkdirSync(join(ws, ".sandcastle"), { recursive: true });
  writeFileSync(join(home, ".tmux.conf"), "# fixture — the tmux block stays out of the copy under test\n");
  const values = [
    `SEAM_SANDBOX_HOME=${home}`,
    `SEAM_WORKSPACE=${ws}`,
    `SEAM_CONFIG_STAGE=${stage}`,
    "SEAM_PI_CONFIG_TAIL=.pi/agent",
    "SEAM_ADVISOR_PICK_REL=.sandcastle/advisor.pick.json",
  ];
  const rendered = join(dir, "entrypoint.sh");
  const r = spawnSync(
    "bash",
    ["-c", `source "$RENDER" && render_template "$DST" "$TPL" "$@"`, "render-entrypoint", ...values],
    { encoding: "utf8", cwd: dir, env: { ...process.env, RENDER, DST: rendered, TPL } },
  );
  assert.equal(r.status, 0, `render failed: ${r.stderr}`);
  const body = (name, gen) => `${JSON.stringify({ advisor: name, executor: gen }, null, 2)}\n`;
  if (pick) writeFileSync(join(ws, ".sandcastle", "advisor.pick.json"), JSON.stringify(pick, null, 2) + "\n");
  if (staged) writeFileSync(join(stage, "advisor.json"), JSON.stringify(staged, null, 2) + "\n");
  if (live) {
    mkdirSync(join(home, ".pi", "agent"), { recursive: true });
    writeFileSync(join(home, ".pi", "agent", "advisor.json"), JSON.stringify(live, null, 2) + "\n");
  }
  return {
    dir,
    livePath: join(home, ".pi", "agent", "advisor.json"),
    render: () =>
      spawnSync("sh", [rendered, "true"], { encoding: "utf8", cwd: dir, timeout: spawnBackstopMs() }),
    cleanup: () => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
  };
}

test("#617 the boot copy prefers a pending pick over the staged config — live never regresses to the staged generation (AC 2)", () => {
  const s = bootScene({
    pick: { advisor: "tensorx/moonshotai/kimi-k3.1-pro", executor: "greenpt/deepseek-v4.1-flash-1017" },
    staged: { advisor: "greenpt/kimi-k3", executor: "greenpt/glm-5.3-flash" },
    live: { advisor: "greenpt/kimi-k3", executor: "greenpt/glm-5.3-flash" },
  });
  try {
    const r = s.render();
    assert.equal(r.status, 0, `the entrypoint must run through exec: ${r.stderr}`);
    const live = readJson(s.livePath);
    assert.equal(live.advisor, "tensorx/moonshotai/kimi-k3.1-pro", "the boot copies the pick, not the older staged file");
    assert.equal(live.executor, "greenpt/deepseek-v4.1-flash-1017", "both keys ride the pick's generation");
    assert.ok(existsSync(join(s.dir, "ws", ".sandcastle", "advisor.pick.json")), "the entrypoint never consumes the pick — the host promotion owns consumption");
  } finally {
    s.cleanup();
  }
});

test("#617 no pending pick — the boot copy falls back to the staged config (unchanged behavior)", () => {
  const s = bootScene({
    staged: { advisor: "greenpt/kimi-k3", executor: "greenpt/glm-5.3-flash" },
  });
  try {
    const r = s.render();
    assert.equal(r.status, 0, r.stderr);
    const live = readJson(s.livePath);
    assert.equal(live.advisor, "greenpt/kimi-k3", "without a pick the staged config is the newest known generation");
    assert.equal(live.executor, "greenpt/glm-5.3-flash");
  } finally {
    s.cleanup();
  }
});

test("#617 no pending pick — a pick-less in-container advance is ephemeral: the staged generation wins at boot (the documented boundary)", () => {
  const s = bootScene({
    staged: { advisor: "greenpt/kimi-k3", executor: "greenpt/glm-5.3-flash" },
    live: { advisor: "tensorx/moonshotai/kimi-k3.1-pro", executor: "greenpt/deepseek-v4.1-flash-1017" },
  });
  try {
    const r = s.render();
    assert.equal(r.status, 0, r.stderr);
    const live = readJson(s.livePath);
    assert.equal(live.advisor, "greenpt/kimi-k3", "a live advance that never became a durable pick cannot be carried across a boot — the staged copy wins");
  } finally {
    s.cleanup();
  }
});

test("#617 neither pick nor staged config — the boot leaves an existing live config alone (missing config → defaults, unchanged)", () => {
  const s = bootScene({
    live: { advisor: "greenpt/kimi-k3", executor: "greenpt/glm-5.3-flash" },
  });
  try {
    const r = s.render();
    assert.equal(r.status, 0, r.stderr);
    const live = readJson(s.livePath);
    assert.equal(live.advisor, "greenpt/kimi-k3", "nothing to copy — the live file is untouched");
  } finally {
    s.cleanup();
  }
});

test("#617 a fresh boot with no pick copies the staged config; the pick never blocks the models copy", () => {
  const s = bootScene({
    pick: { advisor: "tensorx/moonshotai/kimi-k3.1-pro" },
    staged: { advisor: "greenpt/kimi-k3" },
  });
  try {
    writeFileSync(join(s.dir, "home", ".sandcastle-config", "models.json"), JSON.stringify({ providers: {} }) + "\n");
    const r = s.render();
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readJson(s.livePath).advisor, "tensorx/moonshotai/kimi-k3.1-pro", "the pick wins the advisor copy");
    const models = JSON.parse(readFileSync(join(s.dir, "home", ".pi", "agent", "models.json"), "utf8"));
    assert.deepEqual(models, { providers: {} }, "the models copy is independent of the advisor copy");
  } finally {
    s.cleanup();
  }
});
