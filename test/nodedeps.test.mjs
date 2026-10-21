// Seam: the shared-node_modules platform guard (issue #138) — bin/lib/nodedeps.sh.
// The repo's node_modules/ is bind-mounted into the sandbox, so it holds ONE
// platform's native binaries; an npm install inside the sandbox leaves the
// host unable to start (esbuild's message blames Windows/WSL and arrives after
// the image check, which is why it reads as a sandcastle problem).
//
// Spec, independent of the implementation:
//   - "esbuild installed, this host's @esbuild/<platform> missing" is the ONLY
//     mismatch state — an absent tree or an absent esbuild must never block a
//     first run;
//   - the refusal names what IS installed and the exact repair;
//   - the installer's repair proves it took (a half-fixed tree dies loudly
//     instead of failing at the next launch).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const ND = resolve(ROOT, "bin", "lib", "nodedeps.sh");
const HOST = "darwin-arm64"; // the platform this repo is used from

function tree(platforms, withEsbuild = true) {
  const dir = mkdtempSync(join(tmpdir(), "nodedeps-"));
  const nm = join(dir, "node_modules");
  mkdirSync(nm, { recursive: true });
  if (withEsbuild) mkdirSync(join(nm, "esbuild"));
  for (const p of platforms) mkdirSync(join(nm, "@esbuild", p), { recursive: true });
  return { dir, nm, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function mismatch(nm, platform = HOST) {
  const r = spawnSync("bash", ["-c", 'source "$ND" && nd_esbuild_mismatch "$1" "$2"', "x", nm, platform], {
    encoding: "utf8",
    env: { ...process.env, ND },
  });
  return { found: r.stdout.trim(), mismatch: r.status === 0 };
}

function requireHost(nm, platform = HOST) {
  return spawnSync("bash", ["-c", 'source "$ND" && nd_require_host_platform "$1" "$2" bin/tui.sh', "x", nm, platform], {
    encoding: "utf8",
    env: { ...process.env, ND },
  });
}

test("only a wrong-platform esbuild is a mismatch", () => {
  const good = tree([HOST]);
  try { assert.equal(mismatch(good.nm).mismatch, false, "host platform present"); }
  finally { good.cleanup(); }

  const bad = tree(["linux-arm64"]);
  try {
    const m = mismatch(bad.nm);
    assert.equal(m.mismatch, true, "the live failure: linux binary, darwin host");
    assert.equal(m.found, "linux-arm64");
  } finally { bad.cleanup(); }

  const empty = tree([]);
  try {
    assert.equal(mismatch(empty.nm).mismatch, false, "no @esbuild dirs at all = not installed yet");
  } finally { empty.cleanup(); }

  const noEsbuild = tree(["linux-arm64"], false);
  try {
    assert.equal(mismatch(noEsbuild.nm).mismatch, false, "esbuild absent is the installer's job, not a launch blocker");
  } finally { noEsbuild.cleanup(); }
});

test("the launcher refusal names what is installed and the repair", () => {
  const bad = tree(["linux-arm64"]);
  try {
    const r = requireHost(bad.nm);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /found: linux-arm64/, "names the platform actually present");
    assert.match(r.stderr, new RegExp(`needs @esbuild/${HOST}`));
    assert.match(r.stderr, /rm -rf node_modules && npm ci/, "gives the exact host-side repair");
    assert.match(r.stderr, /Never run npm install inside the sandbox/, "names the cause, not just the symptom");
    assert.match(r.stderr, /bin\/tui\.sh/, "the context names the launcher");
  } finally { bad.cleanup(); }

  const good = tree([HOST]);
  try { assert.equal(requireHost(good.nm).status, 0, "a correct tree launches"); }
  finally { good.cleanup(); }
});

test("both launchers run the guard before they exec a runner", () => {
  for (const tpl of ["tui.sh.tpl", "afk.sh.tpl"]) {
    const src = readFileSync(resolve(ROOT, "bin", "lib", "tpl", tpl), "utf8");
    const guard = src.indexOf("nd_require_host_platform node_modules");
    assert.ok(guard > 0, `${tpl} must call the guard`);
    // Before any npx/sandcastle invocation — otherwise the user pays a build.
    const exec = src.indexOf("npx @ai-hero/sandcastle");
    if (exec > 0) assert.ok(guard < exec, `${tpl}: guard must precede the runner exec`);
  }
  // The installer repairs rather than refuses (it owns the dependency tree).
  const installer = readFileSync(resolve(ROOT, "bin", "init-repo.sh"), "utf8");
  assert.match(installer, /nd_repair node_modules/);
  // Shipped next to the launchers — the set's single owner is
  // bin/lib/shipmanifest.sh (#152 C1).
  assert.match(
    readFileSync(resolve(ROOT, "bin", "lib", "shipmanifest.sh"), "utf8"),
    /"bin\/lib\/nodedeps\.sh"/,
    "shipped next to the launchers",
  );
});
