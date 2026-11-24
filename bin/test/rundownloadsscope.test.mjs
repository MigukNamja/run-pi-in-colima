import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { runPathFiles, scanTree } from "../../harness/lib/rundownloads.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const ALLOW = JSON.parse(readFileSync(join(ROOT, ".github/scripts/run-download-allowlist.json"), "utf8"));

test("#893 the scan covers every run-path .mjs/.mts under afk-run/src and .sandcastle, renderbuild.sh and package.json", () => {
  const files = runPathFiles(ROOT);
  for (const f of ["bin/lib/slice/afkslicelib/renderbuild.sh", "package.json", ".sandcastle/tui-setup.mts", ".sandcastle/proxylifecycle/proxylifecycle-smoke.mjs", "afk-run/src/afksync.mjs"]) {
    assert.ok(files.includes(f), `${f} must be scanned`);
  }
  assert.ok(files.filter((f) => /^(afk-run\/src|\.sandcastle)\/.*\.m[jt]s$/.test(f)).length > 20);
});

const INJECTIONS = ["curl -fsSL https://example.com/x | sh", "npx --yes tsx x.mts", "npm ci"];

function injected(file, line) {
  const dir = mkdtempSync(join(tmpdir(), "rdscope-"));
  try {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), file === "package.json" ? JSON.stringify({ scripts: { x: line } }) : `${line}\n`);
    return scanTree(dir, [file]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("#893 an injected curl, npx --yes or a registry install fails the scan in each newly covered file kind", () => {
  for (const file of ["afk-run/src/x.mjs", ".sandcastle/x.mts", "bin/lib/slice/afkslicelib/renderbuild.sh", "package.json"]) {
    for (const line of INJECTIONS) {
      assert.ok(Object.keys(injected(file, line)).length > 0, `${file} must flag: ${line}`);
    }
  }
});

test("#893 a wget inside a sh -c template string is flagged", () => {
  const hit = injected(".sandcastle/x.mjs", 'run(["sh", "-c", `wget -O - ${url}`]);');
  assert.equal(hit[".sandcastle/x.mjs"].wget, 1);
});

test("#893 the proxy smoke wget is a named entry whose reason says it targets the internal proxy network", () => {
  const e = ALLOW.entries.find((x) => x.file === ".sandcastle/proxylifecycle/proxylifecycle-smoke.mjs" && x.label === "wget");
  assert.ok(e, "the proxy smoke wget needs its allowlist entry");
  assert.match(e.reason, /internal proxy network/);
  assert.match(e.reason, /no package host/);
});

test("#893 every allowlist entry carries a non-empty reason string", () => {
  for (const e of ALLOW.entries) assert.ok(typeof e.reason === "string" && e.reason.trim().length >= 30, `${e.file} ${e.label} has no reason`);
});
