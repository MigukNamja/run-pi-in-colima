/**
 * Seam: .github/scripts/human-only-paths.json + .github/scripts/humanonlygate.mjs —
 * the human-only image path set (#651) pinned to the live tree in both
 * directions. The set declares the paths a session may not author (the image
 * definitions and their templates, the build machinery and smoke batteries, the
 * two image pins) with the reason per path; the pin fails when a declared path
 * stops existing, and when the image renderer consumes a bin/lib/slice/tpl template the
 * set stops naming — the same one-registry discipline guards/gatesmap.test.mjs
 * applies to the enforcement inventory. The checker behind the gate's two layers
 * (.githooks/pre-commit for agent commits by the PI_CODING_AGENT marker, the
 * boundary's image-ownership gate in afk-run/src/afksync.mjs's LANDING_GATES) is
 * exercised against fixture repos: a touched path refuses naming the path, the
 * ruling and the escapes; a clean diff passes; a missing input or an unparseable
 * diff is a refusal, never a skip; a plain terminal commit is exempt,
 * and --no-verify stays git's own escape, named, never reimplemented.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { GOLDEN_PIN, REPOWISE_PIN, pinRegex } from "../harness/lib/humanonlypins.mjs";
import { carryCommitZanityGate } from "../.github/scripts/test/gatefixturecarry.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const SET = join(ROOT, ".github", "scripts", "human-only-paths.json");
const GATE = join(ROOT, ".github", "scripts", "humanonlygate.mjs");
const HOOK = join(ROOT, ".githooks", "pre-commit");
const SELF_PROTECTED = new Set([".github/scripts/depgraph/depcruise.config.cjs", ".github/scripts/human-only-paths.json", ".github/scripts/humanonlygate.mjs", "afk-run/src/afkq/afkq-waivers.mjs", ".sandcastle/afkq/afkq-waivers.mjs"]);
const RULING = "bin/lib/slice/tpl/Dockerfile*.tpl and bin/lib/image/imagebuild.sh — the image is human-authored";

function tracked(paths) {
  const r = spawnSync("git", ["ls-files", "--", ...paths], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `git ls-files failed: ${r.stderr}`);
  return new Set(r.stdout.split("\n").filter(Boolean));
}

function sh(cwd, args) {
  return spawnSync(args[0], args.slice(1), { cwd, encoding: "utf8", env: { ...process.env, AFK_HUMAN_ONLY: "1" } });
}

function gateFixture() {
  const dir = mkdtempSync(join(tmpdir(), "humanonlygate-"));
  const git = (args) => sh(dir, ["git", ...args]);
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "t@t"]);
  git(["config", "user.name", "t"]);
  mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
  mkdirSync(join(dir, dirname(GOLDEN_PIN)), { recursive: true });
  copyFileSync(GATE, join(dir, ".github", "scripts", "humanonlygate.mjs"));
  copyFileSync(SET, join(dir, ".github", "scripts", "human-only-paths.json"));
  copyFileSync(join(ROOT, ".github", "scripts", "dependency-surface.json"), join(dir, ".github", "scripts", "dependency-surface.json"));
  writeFileSync(join(dir, "base.txt"), "base\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  return { dir, git };
}

test("the declared set parses, carries a reason per path, and cites the ruling it enforces", () => {
  const set = JSON.parse(readFileSync(SET, "utf8"));
  assert.equal(set.ruling, RULING, "the set names its ruling by path");
  assert.ok(set.paths.length >= 7, `expected the image paths the ticket names at minimum, found ${set.paths.length}`);
  const seen = new Set();
  for (const entry of set.paths) {
    assert.match(entry.path, /^[\w./-]+$/, `${entry.path}: a declared path is repo-relative, never absolute or shell-metacharactered`);
    assert.ok(entry.path.startsWith("bin/lib/") || entry.path.startsWith("test/") || entry.path.startsWith("guards/") || entry.path.startsWith("harness/fixtures/templates/") || entry.path === "probe-waivers.json" || SELF_PROTECTED.has(entry.path), `${entry.path}: the set declares image sources, their pins and its own enforcement only`);
    assert.ok(typeof entry.reason === "string" && entry.reason.length >= 20, `${entry.path}: the set declares the why per path`);
    assert.ok(!seen.has(entry.path), `${entry.path} is declared twice`);
    seen.add(entry.path);
  }
});

test("every declared path exists in the tree — a path that stops existing fails the pin", () => {
  const set = JSON.parse(readFileSync(SET, "utf8"));
  const paths = set.paths.map((e) => e.path);
  const have = tracked(paths);
  for (const p of paths) {
    assert.ok(have.has(p), `${p} is declared human-only but is not tracked — the set must name the tree, not history`);
  }
});

test("the set names every bin/lib/slice/tpl template the image renderer consumes — an image template outside the set is an unenforced rewrite", () => {
  const set = JSON.parse(readFileSync(SET, "utf8"));
  const declared = new Set(set.paths.map((e) => e.path));
  const consumers = ["bin/lib/slice/afkslice.sh", "bin/lib/slice/afkslicelib/renderbuild.sh", "bin/lib/slice/interactiveslice.sh", "bin/lib/slice/render.sh", "bin/lib/slice/interactiveslicelib/renderdocker.sh"];
  const have = tracked(consumers);
  for (const c of consumers) {
    assert.ok(have.has(c), `${c} is not tracked — the renderer derivation reads the live files`);
  }
  const referenced = new Set();
  for (const c of consumers) {
    const text = readFileSync(join(ROOT, c), "utf8");
    for (const m of text.matchAll(/tpl\/([A-Za-z0-9._-]+\.tpl)/g)) {
      const candidate = `bin/lib/slice/tpl/${m[1]}`;
      if (existsSync(join(ROOT, candidate))) referenced.add(candidate);
    }
  }
  assert.ok(referenced.size >= 4, `expected the image templates the renderers consume, found: ${[...referenced].join(", ")}`);
  for (const tpl of referenced) {
    assert.ok(declared.has(tpl), `${tpl} is consumed by the image renderer but is not in the human-only set — add it to .github/scripts/human-only-paths.json with its reason`);
  }
  for (const tpl of ["bin/lib/slice/tpl/Dockerfile.afk.tpl", "bin/lib/slice/tpl/Dockerfile.tpl", "bin/lib/slice/tpl/entrypoint.sh.tpl", "bin/lib/slice/tpl/ghfetch.sh.tpl"]) {
    assert.ok(declared.has(tpl), `${tpl} — the ticket's minimum image template set — must be declared`);
  }
});

test("the set names the build machinery, the launcher's image-ensure path, and the two image pins — and they still hold", () => {
  const set = JSON.parse(readFileSync(SET, "utf8"));
  const declared = new Set(set.paths.map((e) => e.path));
  for (const p of ["bin/lib/image/imagebuild.sh", "bin/lib/image/imagebuildlib/build.sh", "bin/lib/image/imagebuildlib/smoke.sh", "bin/lib/image/imagebuildlib/pistate.sh", "bin/lib/image/interactivebuild.sh", "bin/lib/launcherlib.sh"]) {
    assert.ok(declared.has(p), `${p} must be declared human-only (the definition, the verdict that authorizes it, and the anchors outside the edit surface move together)`);
  }
  const imagebuild = readFileSync(join(ROOT, "bin", "lib", "image", "imagebuild.sh"), "utf8");
  assert.match(imagebuild, /image_ensure\(\)/, "imagebuild.sh still defines the build entry the launcher calls");
  assert.match(imagebuild, /image_smoke_afk\(\)/, "imagebuild.sh still defines the AFK image's smoke battery");
  const launcherlib = readFileSync(join(ROOT, "bin", "lib", "launcherlib.sh"), "utf8");
  assert.match(launcherlib, /IMAGE_SMOKE=image_smoke_afk image_ensure/, "launcherlib.sh still carries the image-ensure call site");
  const golden = readFileSync(join(ROOT, GOLDEN_PIN), "utf8");
  assert.match(golden, /Dockerfile\.afk\.tpl/, "the render golden still freezes the AFK image template");
  const repowise = readFileSync(join(ROOT, REPOWISE_PIN), "utf8");
  assert.match(repowise, /Dockerfile\.afk\.tpl/, "the repowise pin still freezes the AFK image template");
});

test("the checker refuses a staged human-only path, naming the path, the ruling and both escapes; a clean staged diff passes", () => {
  const f = gateFixture();
  try {
    writeFileSync(join(f.dir, GOLDEN_PIN), "// rewritten\n");
    f.git(["add", "-A"]);
    const touched = sh(f.dir, ["node", join(f.dir, ".github", "scripts", "humanonlygate.mjs"), "check", "--staged"]);
    assert.equal(touched.status, 1, `stderr: ${touched.stderr}`);
    assert.match(touched.stderr, pinRegex(GOLDEN_PIN));
    assert.match(touched.stderr, /human-authored/);
    assert.match(touched.stderr, /--no-verify/);
    assert.match(touched.stderr, /never reimplemented/);
    f.git(["reset", "-q", "--hard", "HEAD"]);
    writeFileSync(join(f.dir, "note.txt"), "clean\n");
    f.git(["add", "-A"]);
    const clean = sh(f.dir, ["node", join(f.dir, ".github", "scripts", "humanonlygate.mjs"), "check", "--staged"]);
    assert.equal(clean.status, 0, `stderr: ${clean.stderr}`);
    assert.match(clean.stdout, /humanonly-gate: checked/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("the checker judges a base..head range for the boundary, and catches a rename of a declared path", () => {
  const f = gateFixture();
  try {
    const touched = sh(f.dir, ["node", join(f.dir, ".github", "scripts", "humanonlygate.mjs"), "check", "--base", "main", "--head", "main"]);
    assert.equal(touched.status, 0, `stderr: ${touched.stderr}`);
    f.git(["checkout", "-q", "-b", "side"]);
    writeFileSync(join(f.dir, GOLDEN_PIN), "// rewritten\n");
    f.git(["add", "-A"]);
    f.git(["commit", "-q", "-m", "rewrite"]);
    const range = sh(f.dir, ["node", join(f.dir, ".github", "scripts", "humanonlygate.mjs"), "check", "--base", "main", "--head", "side"]);
    assert.equal(range.status, 1, `stderr: ${range.stderr}`);
    assert.match(range.stderr, /ready-for-human/, "the landing refusal states the routing: the repair is the human's, never a session's");
    assert.match(range.stderr, /authoritative floor/);
    f.git(["mv", GOLDEN_PIN, join(dirname(GOLDEN_PIN), "moved.test.mjs")]);
    const renamed = sh(f.dir, ["node", join(f.dir, ".github", "scripts", "humanonlygate.mjs"), "check", "--staged"]);
    assert.equal(renamed.status, 1, `a rename must refuse via the deleted path: ${renamed.stderr}`);
    assert.match(renamed.stderr, pinRegex(GOLDEN_PIN));
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("the checker fails closed: a missing or unparseable data file, a missing base revision and a usage error are refusals, never skips", () => {
  const f = gateFixture();
  try {
    rmSync(join(f.dir, ".github", "scripts", "human-only-paths.json"));
    writeFileSync(join(f.dir, "x.txt"), "x\n");
    f.git(["add", "-A"]);
    const missing = sh(f.dir, ["node", join(f.dir, ".github", "scripts", "humanonlygate.mjs"), "check", "--staged"]);
    assert.equal(missing.status, 1, `stderr: ${missing.stderr}`);
    assert.match(missing.stderr, /undecided/);
    assert.match(missing.stderr, /never a skip/);
    writeFileSync(join(f.dir, ".github", "scripts", "human-only-paths.json"), "{ not json");
    const unparseable = sh(f.dir, ["node", join(f.dir, ".github", "scripts", "humanonlygate.mjs"), "check", "--staged"]);
    assert.equal(unparseable.status, 1, `stderr: ${unparseable.stderr}`);
    const brokenRange = sh(f.dir, ["node", join(f.dir, ".github", "scripts", "humanonlygate.mjs"), "check", "--base", "no-such-ref", "--head", "main"]);
    assert.equal(brokenRange.status, 1, `stderr: ${brokenRange.stderr}`);
    assert.match(brokenRange.stderr, /undecided/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
  const usage = spawnSync("node", [GATE, "nonsense"], { encoding: "utf8" });
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /usage/);
});

test("the commit-time layer is wired: the pre-commit hook invokes the checker marker-gated and fails closed without it", () => {
  const hook = readFileSync(HOOK, "utf8");
  assert.match(hook, /humanonlygate\.mjs/, "the hook must invoke the checker");
  assert.match(hook, /check --staged/);
  assert.match(hook, /PI_CODING_AGENT\+x/, "the marker decides whether the hook judges (manual terminal commits exempt)");
  assert.match(hook, /do not bypass this gate/, "a missing checker fail-closes the commit, never passes it");
});

test("the hook refuses an agent commit touching a human-only path, passes a clean one, and exempts a manual commit", () => {
  const dir = mkdtempSync(join(tmpdir(), "humanonlyhook-"));
  try {
    const git = (args) => sh(dir, ["git", ...args]);
    git(["init", "-q", "-b", "main"]);
    git(["config", "user.email", "t@t"]);
    git(["config", "user.name", "t"]);
    mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
    mkdirSync(join(dir, "comment-gate", "src"), { recursive: true });
    mkdirSync(join(dir, "fakebin"), { recursive: true });
    copyFileSync(join(ROOT, ".githooks", "pre-commit"), join(dir, "pre-commit"));
    copyFileSync(GATE, join(dir, ".github", "scripts", "humanonlygate.mjs"));
    copyFileSync(SET, join(dir, ".github", "scripts", "human-only-paths.json"));
    copyFileSync(join(ROOT, ".github", "scripts", "dependency-surface.json"), join(dir, ".github", "scripts", "dependency-surface.json"));
    writeFileSync(join(dir, "comment-gate", "src", "nocomments.mjs"), "#!/usr/bin/env node\nprocess.exit(0);\n");
    writeFileSync(join(dir, "fakebin", "gitleaks"), "#!/usr/bin/env sh\nexit 0;\n");
    carryCommitZanityGate(dir, join(dir, "fakebin"));
    for (const f of ["comment-gate/src/nocomments.mjs", "fakebin/gitleaks", "pre-commit"]) {
      sh(dir, ["chmod", "+x", f]);
    }
    writeFileSync(join(dir, "base.txt"), "base\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "base"]);
    const env = (agent) => {
      const e = { ...process.env, AFK_HUMAN_ONLY: "1", PATH: `${join(dir, "fakebin")}:${process.env.PATH}` };
      if (agent) e.PI_CODING_AGENT = "true";
      else delete e.PI_CODING_AGENT;
      return e;
    };
    const runHook = (agent) => spawnSync("bash", [join(dir, "pre-commit")], { cwd: dir, encoding: "utf8", env: env(agent) });
    mkdirSync(join(dir, "bin", "lib", "slice", "tpl"), { recursive: true });
    writeFileSync(join(dir, "bin", "lib", "slice", "tpl", "Dockerfile.afk.tpl"), "FROM scratch\n");
    git(["add", "-A"]);
    const touched = runHook(true);
    assert.equal(touched.status, 1, `stderr: ${touched.stderr}`);
    assert.match(touched.stderr, /bin\/lib\/slice\/tpl\/Dockerfile\.afk\.tpl/);
    assert.match(touched.stderr, /human-authored/);
    const manual = runHook(false);
    assert.equal(manual.status, 0, `a plain terminal commit is exempt by design: ${manual.stderr}`);
    git(["reset", "-q", "--hard", "HEAD"]);
    writeFileSync(join(dir, "note.txt"), "clean\n");
    git(["add", "-A"]);
    const clean = runHook(true);
    assert.equal(clean.status, 0, `stderr: ${clean.stderr}`);
    rmSync(join(dir, ".github"), { recursive: true, force: true });
    mkdirSync(join(dir, "bin", "lib", "slice", "tpl"), { recursive: true });
    writeFileSync(join(dir, "bin", "lib", "slice", "tpl", "Dockerfile.afk.tpl"), "FROM scratch:2\n");
    git(["add", "-A"]);
    const missing = runHook(true);
    assert.equal(missing.status, 1, `a missing checker fail-closes: ${missing.stderr}`);
    assert.match(missing.stderr, /do not bypass this gate/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the landing layer is wired: the boundary's registry carries the image-ownership gate and its default config reaches the checker", async () => {
  const { LANDING_GATES, defaultImageOwnershipGate } = await import(join(ROOT, "afk-run", "src", "afksync.mjs"));
  const gate = LANDING_GATES.find((g) => g.id === "imageownership");
  assert.ok(gate, "LANDING_GATES must carry the imageownership gate — the boundary is the authoritative floor");
  assert.equal(gate.phase, "pre-ff", "the gate runs before the fast-forward attempt, on every landing path");
  assert.equal(gate.refusalKind, "capability", "a touched set refuses as capability → ready-for-human (#570)");
  assert.equal(gate.option, "imageOwnershipGate", "the registry declares the option that overrides the default config");
  const defaults = defaultImageOwnershipGate();
  assert.equal(defaults.argv[0], "node");
  assert.equal(defaults.argv[1], GATE, "the default config resolves the checker beside the runner's module tree");
  assert.equal(defaults.argv[2], "check");
});
