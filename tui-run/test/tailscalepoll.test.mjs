import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tsxSkipOption } from "../../test/lib/tsx-runtime.mjs";

const ROOT = join(import.meta.dirname, "..", "..");
const tsxSkip = tsxSkipOption();
const TPL = join(ROOT, "tui-run", "src", "tui-tailscale.mts");
const RENDERED = join(ROOT, ".sandcastle", "tui-tailscale.mts");
const TSX = join(ROOT, "node_modules", ".bin", "tsx");

const extract = (src) => {
  const m = src.match(/const TS_STATUS_FILE[\s\S]*?^tsPoll\(\);$/m);
  if (!m) throw new Error("#419 tailscale-poll block not found (status file + deadline + warn + poller + first poll)");
  return m[0];
};

const RM_LINE = "try { rmSync(TS_STATUS_FILE, { force: true }); } catch {  }";
const DEADLINE_LINE = "const TS_WARN_DEADLINE = Date.now() + 120_000;";
const EXPIRED_DEADLINE = "const TS_WARN_DEADLINE = Date.now() - 1;";

const harness = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tspoll-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const writeStatus = (dir, content) => {
  mkdirSync(join(dir, "logs"), { recursive: true });
  writeFileSync(join(dir, "logs", "tailscale-status"), content);
};

const buildModule = (dir, block) => {
  writeFileSync(
    join(dir, "poll.mts"),
    [
      'import { readFileSync, rmSync } from "node:fs";',
      'import { join, dirname } from "node:path";',
      'import { fileURLToPath } from "node:url";',
      block,
      'console.log("POLLER-CLEARED=" + (tsPoller === undefined));',
      'console.log("STATUS-SEEN=" + tsStatusSeen);',
    ].join("\n"),
  );
};

const run = (dir, block) => {
  buildModule(dir, block);
  const { TSX_RUNTIME_PROBE: _p, ...hostEnv } = process.env;
  return spawnSync(TSX, [join(dir, "poll.mts")], {
    encoding: "utf8",
    cwd: dir,
    timeout: 30000,
    env: hostEnv,
  });
};

test("template and rendered tui.mts carry the byte-identical tailscale-poll block", () => {
  assert.equal(extract(readFileSync(RENDERED, "utf8")), extract(readFileSync(TPL, "utf8")));
});

test("#419 contract: no status line ever appears → the no-key warning fires at the deadline (never silent)", { skip: tsxSkip }, () => {
  const dir = harness(test);
  let block = extract(readFileSync(TPL, "utf8"));
  assert.ok(block.includes(DEADLINE_LINE), "deadline expression changed shape — fix the declared surgery");
  block = block.replace(DEADLINE_LINE, EXPIRED_DEADLINE);
  const r = run(dir, block);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /no status line ever appeared/, "the absent-file branch must warn — a keyless launch may not degrade in silence");
  assert.match(r.stderr, /TAILSCALE_AUTHKEY/, "the warning must name the missing credential");
  assert.match(r.stderr, /forwards\.env/, "the warning must name the store file (ADR-0020)");
  assert.match(r.stdout, /^POLLER-CLEARED=true$/m, "the poller must stop after the deadline warning");
  assert.match(r.stdout, /^STATUS-SEEN=false$/m);
});

test("#419 contract: a pending line that outlives the deadline stays silent — the absent-file warning must not over-fire", { skip: tsxSkip }, () => {
  const dir = harness(test);
  let block = extract(readFileSync(TPL, "utf8"));
  assert.ok(block.includes(RM_LINE), "the rmSync scrub line changed shape — fix the declared surgery");
  block = block.replace(RM_LINE, "").replace(DEADLINE_LINE, EXPIRED_DEADLINE);
  writeStatus(dir, "pending\n");
  const r = run(dir, block);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /no status line ever appeared/);
  assert.doesNotMatch(r.stderr, /WARNING/);
  assert.match(r.stdout, /^STATUS-SEEN=true$/m);
});

test("ok status → silent, no warning, no poll scheduled", { skip: tsxSkip }, () => {
  const dir = harness(test);
  let block = extract(readFileSync(TPL, "utf8"));
  block = block.replace(RM_LINE, "");
  writeStatus(dir, "ok\n");
  const r = run(dir, block);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /WARNING/);
  assert.match(r.stdout, /^POLLER-CLEARED=true$/m);
  assert.match(r.stdout, /^STATUS-SEEN=true$/m);
});

test("degraded status → the degraded-tailnet warning carries the status line and the store remedy", { skip: tsxSkip }, () => {
  const dir = harness(test);
  let block = extract(readFileSync(TPL, "utf8"));
  block = block.replace(RM_LINE, "");
  writeStatus(dir, "degraded: tailscale up failed after 5 attempts — auth error\n");
  const r = run(dir, block);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /Tailscale is DEGRADED in this sandbox/);
  assert.match(r.stderr, /degraded: tailscale up failed after 5 attempts — auth error/, "the entrypoint's status line must ride the warning verbatim");
  assert.match(r.stderr, /sandcastle-secrets\/forwards\.env/, "the warning must name the store file (ADR-0020)");
  assert.match(r.stdout, /^POLLER-CLEARED=true$/m);
});
