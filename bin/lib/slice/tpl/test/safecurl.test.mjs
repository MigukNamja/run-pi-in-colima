import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..", "..", "..", "..");
const PLATFORM = join(ROOT, "bin", "lib", "platform.sh");
const HOST_OS = process.platform === "darwin" ? "darwin" : "linux";
const OTHER_OS = HOST_OS === "darwin" ? "linux" : "darwin";

function sh(script, opts = {}) {
  return spawnSync("bash", ["-c", script], { encoding: "utf8", ...opts });
}

function scratch(fn) {
  const dir = mkdtempSync(join(tmpdir(), "safecurl-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function curlShim(dir, body) {
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "bin", "curl"), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, "bin", "curl"), 0o755);
  return { PATH: `${join(dir, "bin")}:${process.env.PATH}`, HOME: dir };
}

test("si_curl refuses a wrong-OS step before curl runs", () => {
  scratch((dir) => {
    const env = curlShim(dir, `echo ran > ${join(dir, "curl-ran")}`);
    const r = spawnSync("bash", ["-c", `source ${PLATFORM}; si_curl ${OTHER_OS} 'fetch x' -fsSL http://x`], { env, encoding: "utf8" });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, new RegExp(`must run on ${OTHER_OS} but uname reports ${HOST_OS}`));
    assert.equal(spawnSync("test", ["-e", join(dir, "curl-ran")]).status, 1, "curl must never be reached");
  });
});

test("si_curl passes arguments through intact and propagates curl's exit status", () => {
  scratch((dir) => {
    const env = curlShim(dir, `for a in "$@"; do printf '[%s]' "$a"; done > ${join(dir, "args")}; exit 22`);
    const r = spawnSync("bash", ["-c", `source ${PLATFORM}; si_curl ${HOST_OS} t -H 'A: b c' -o "it's here" http://x; echo rc=$?`], { env, encoding: "utf8" });
    assert.match(r.stdout, /rc=22/);
    assert.equal(readFileSync(join(dir, "args"), "utf8"), "[-H][A: b c][-o][it's here][http://x]");
  });
});

test("si_curl refuses when curl is not on PATH", () => {
  scratch((dir) => {
    const bin = join(dir, "nocurl");
    mkdirSync(bin);
    symlinkSync(sh("command -v uname").stdout.trim(), join(bin, "uname"));
    const r = spawnSync("bash", ["-c", `source ${PLATFORM}; PATH=${bin}; si_curl host t http://x`], { encoding: "utf8" });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /curl is not on PATH/);
  });
});

const CURL_ALLOWED = {
  "bin/lib/gitleakspin.sh": "best-effort silent release probe, never a refusal",
  "bin/lib/zanitynotice.sh": "best-effort silent release probe, never a refusal",
  "bin/lib/slice/tpl/Dockerfile.tpl": "runs inside the Linux image build",
  "bin/lib/slice/tpl/Dockerfile.afk.tpl": "runs inside the Linux image build",
  "bin/lib/slice/tpl/Dockerfile.manager.tpl": "runs inside the Linux image build",
  "bin/lib/slice/tpl/ghfetch.sh.tpl": "runs inside the Linux image build",
  "vito/cezar/lib/tools.sh": "runs inside the Linux image build",
  "vito/cezar/lib/release.sh": "runs inside the Linux image build",
};

test("no tracked script outside the wrapper runs a bare curl, and the exemptions stay live", () => {
  const r = spawnSync("git", ["grep", "-nE", "(^|[;|&(`]|\\$\\(|then |do |! |if )[[:space:]]*(nd_bounded [^ ]+ )?curl ", "--", "bin", "afk-run/src", "vito/*.sh", "vito/**/*.sh", ":(exclude,glob)bin/**/test/**"], { cwd: ROOT, encoding: "utf8" });
  const hits = r.stdout.split("\n").filter((l) => l && !/^[^:]+:\d+:\s*#/.test(l));
  const files = new Set(hits.map((l) => l.split(":")[0]));
  const bare = [...files].filter((f) => !(f in CURL_ALLOWED));
  assert.deepEqual(bare, [], "route the download through si_curl in bin/lib/platform.sh so the OS is checked, or exempt it with a reason");
  const stale = Object.keys(CURL_ALLOWED).filter((f) => !files.has(f));
  assert.deepEqual(stale, [], "an exemption whose file no longer runs curl must be removed");
});
