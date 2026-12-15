import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { endOfRunSync, STAGING_BRANCH } from "../../src/afksync.mjs";
import { renderedEntryPath } from "../../../harness/lib/renderedentry.mjs";

export const ROOT = resolve(import.meta.dirname, "..", "..", "..");

export const AFKSYNC_SH = resolve(ROOT, "bin", "lib", "afksync.sh");

export const MAIN_MTS = renderedEntryPath("main.mts");

export const OUTCOME_MJS = resolve(import.meta.dirname, "..", "..", "src", "afkoutcome.mjs");

export const AFK_TPL = resolve(ROOT, "bin", "lib", "slice", "tpl", "afk.sh.tpl");

export const AFK_SH = resolve(ROOT, "bin", "afk.sh");

export const BRANCH = STAGING_BRANCH;

export const greenShapeGate = { argv: ["true"], timeoutSecs: 5 };

export const redShapeGate = { argv: ["sh", "-c", "echo 'CRITICAL src/hotspot.mjs:12 fn_runsPostRefusal CCN 25 (was 20)' >&2; exit 1"], timeoutSecs: 5 };

export const skipShapeGate = { argv: ["sh", "-c", "echo '== health'; echo '   SKIP health — install repowise: uv tool install repowise'; exit 0"], timeoutSecs: 5 };

export function makeAfksyncrunnerFixture() {
  const dir = mkdtempSync(join(tmpdir(), "afksynrunner-"));
  const sh = (args) => spawnSync("bash", ["-c", args], { cwd: dir, encoding: "utf8" });
  const git = (args) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  sh("mkdir -p bin/lib .sandcastle");
  writeFileSync(join(dir, ".gitignore"), "bin/\n.sandcastle/\n");
  copyFileSync(AFKSYNC_SH, join(dir, "bin", "lib", "afksync.sh"));
  copyFileSync(join(import.meta.dirname, "..", "fake-capture.cjs"), join(dir, "fake-capture.cjs"));
  const init = git(["init", "-q", "-b", "main"]);
  assert.equal(init.status, 0, init.stderr);
  git(["config", "user.email", "t@t"]);
  git(["config", "user.name", "t"]);
  writeFileSync(join(dir, "base.txt"), "base\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  return {
    dir,
    git,
    sh,
    rev: (ref) => {
      const r = git(["rev-parse", "--verify", "--quiet", ref]);
      return r.status === 0 ? r.stdout.trim() : null;
    },
    commitOn: (file = null) => {
      git(["checkout", "-q", "-B", BRANCH]);
      writeFileSync(join(dir, file ?? `f-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.txt`), file?.endsWith(".mjs") ? "export const work = 1;\n" : "work\n");
      git(["add", "-A"]);
      git(["commit", "-q", "-m", "agent work"]);
      const tip = git(["rev-parse", "HEAD"]).stdout.trim();
      git(["checkout", "-q", "main"]);
      return tip;
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

export function collector() {
  const chunks = [];
  return { stream: { write: (s) => chunks.push(s) }, text: () => chunks.join("") };
}

function withEnv(extra, fn) {
  const saved = {};
  for (const key of Object.keys(extra)) saved[key] = process.env[key];
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return fn().finally(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

export async function runSync(h, opts = {}) {
  const { env: envExtra = {}, ...rest } = opts;
  return withEnv(envExtra, async () => {
    const c = collector();
    if (rest.suiteGate && rest.suiteGate.captureArgv === undefined) {
      rest.suiteGate.captureArgv = ["node", "fake-capture.cjs"];
    }
    const withBash = rest.suiteGate ? { ...rest, suiteGate: { bashVersion: "5.2.15", ...rest.suiteGate } } : rest;
    const r = await endOfRunSync({ repoRoot: h.dir, shapeGate: greenShapeGate, out: c.stream, ...withBash });
    return { r, stderr: c.text() };
  });
}

export function runSyncInChild(h, extraOpts = "") {
  const f = join(h.dir, "sync-child.mjs");
  writeFileSync(f, `import { endOfRunSync } from ${JSON.stringify(resolve(import.meta.dirname, "..", "..", "src", "afksync.mjs"))};
const r = await endOfRunSync({ repoRoot: process.argv[2], shapeGate: { argv: ["true"], timeoutSecs: 5 }${extraOpts ? `, ${extraOpts}` : ""} });
process.stdout.write(JSON.stringify(r));
`);
  const r = spawnSync(process.execPath, [f, h.dir], { cwd: h.dir, encoding: "utf8" });
  rmSync(f, { force: true });
  assert.equal(r.status, 0, `child failed: ${r.stderr}`);
  return { result: JSON.parse(r.stdout), stderr: r.stderr };
}

export const countOf = (s, re) => (s.match(re) ?? []).length;

export { plantCapture } from "../afkqueue/afkqueue-candidate.mjs";

export const greenGate = { gitVersion: "git version 2.39.5", bashVersion: "5.2.15", installArgv: [], testArgv: ["true"], captureArgv: ["node", "fake-capture.cjs"], timeoutSecs: 5 };

export const noCaptureGate = { ...greenGate, captureArgv: [] };

export const darkGate = { ...greenGate, captureArgv: ["node", "fake-capture.cjs", "--dark"] };

export const stderrOf = (r) => r.detail ?? "";

export const PROBE_GREEN_TRANSCRIPT = [
  "== deps", "   PASS deps",
  "== comments", "   PASS comments",
  "== secrets", "   PASS secrets",
  "== workflows", "   PASS workflows",
  "== health", "   PASS health",
  "== complexity", "   PASS complexity",
  "== suite", "   PASS suite",
  "contract group: PASS — 10 cross-domain pins",
].join("\n");

export const greenProbeSandbox = async () => ({
  exec: async (command, { onLine } = {}) => {
    if (onLine) for (const line of PROBE_GREEN_TRANSCRIPT.split("\n")) onLine(line);
    return { stdout: "", stderr: "", exitCode: 0 };
  },
  close: async () => ({}),
});

export const syncedSuiteGate = { gitVersion: "git version 2.39.5", bashVersion: "5.2.15", installArgv: [], testArgv: ["true"], timeoutSecs: 5 };

export const REAL_GIT = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
