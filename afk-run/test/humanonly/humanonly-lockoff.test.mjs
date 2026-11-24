import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { humanOnlySandbox, imagePathsTouched } from "../../src/humanonlymounts.mjs";
import { buildTicketPrompt } from "../../src/afkq/afkq-prompt.mjs";
import { ghCloseOnMerge } from "../../src/afkq/afkq-close.mjs";
import { imagePathLines } from "../../src/afkq/afkq-nightreport.mjs";

const GATE_SRC = join(import.meta.dirname, "..", "..", "..", ".github", "scripts");
const PATH_ONE = "lib/one.sh";

function gateRepo() {
  const dir = mkdtempSync(join(tmpdir(), "humanonlyoff-"));
  mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
  cpSync(join(GATE_SRC, "humanonlygate.mjs"), join(dir, ".github", "scripts", "humanonlygate.mjs"));
  writeFileSync(join(dir, ".github", "scripts", "dependency-surface.json"), JSON.stringify({ ruling: "r", remedy: "m", paths: [{ path: "package-lock.json", reason: "lockfile" }], manifests: [{ path: "package.json", keys: ["dependencies"], reason: "manifest" }] }));
  writeFileSync(join(dir, ".github", "scripts", "human-only-paths.json"), JSON.stringify({ paths: [{ path: PATH_ONE, reason: "image" }] }));
  const git = (...a) => spawnSync("git", a, { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  mkdirSync(join(dir, "lib"));
  writeFileSync(join(dir, PATH_ONE), "echo\n");
  git("add", "-A");
  return { dir, git };
}

function runGate(dir, lock) {
  const env = { ...process.env };
  delete env.AFK_HUMAN_ONLY;
  if (lock !== undefined) env.AFK_HUMAN_ONLY = lock;
  return spawnSync("node", [join(dir, ".github", "scripts", "humanonlygate.mjs"), "check", "--staged"], { cwd: dir, encoding: "utf8", env });
}

test("#868 the gate lists a touched image path and never refuses with the lock off; with the lock on it refuses", () => {
  const f = gateRepo();
  try {
    for (const lock of [undefined, "0", "junk"]) {
      const r = runGate(f.dir, lock);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /humanonly-gate: checked .* lock off/);
      assert.match(r.stdout, new RegExp(`path: ${PATH_ONE}`));
    }
    const on = runGate(f.dir, "1");
    assert.equal(on.status, 1);
    assert.match(on.stderr, /agentic commit blocked/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#868 the sandbox adds the image mounts only with the lock on", () => {
  const f = gateRepo();
  try {
    f.git("commit", "-q", "-m", "base");
  mkdirSync(join(f.dir, "vito", "front-end"), { recursive: true });
  writeFileSync(join(f.dir, "package-lock.json"), "{}\n");
  writeFileSync(join(f.dir, "vito", "front-end", "package-lock.json"), "{}\n");
    const ext = join(f.dir, ".sandcastle", ".pi", "extensions");
    mkdirSync(join(ext, "subagent"), { recursive: true });
    writeFileSync(join(ext, "skill-tool.ts"), "");
    const home = join(f.dir, "home");
    mkdirSync(join(home, ".agents", "skills", "code-review"), { recursive: true });
    mkdirSync(join(home, ".pi", "agent", "agents"), { recursive: true });
    writeFileSync(join(home, ".pi", "agent", "agents", "reviewer.md"), "");
    const mountsFor = (humanOnly) => {
      let seen = null;
      humanOnlySandbox({ docker: (o) => ((seen = o), {}), tree: f.dir, home, humanOnly, mounts: [] });
      return seen.mounts.map((m) => m.sandboxPath);
    };
    assert.ok(mountsFor(true).some((p) => p.endsWith(`/${PATH_ONE}`) || p.endsWith("/lib")));
    assert.ok(!mountsFor(false).some((p) => p.endsWith(`/${PATH_ONE}`) || p.endsWith("/lib")));
    assert.ok(mountsFor(false).some((p) => p.endsWith("reviewer.md")), "the review chain stays mounted");
    for (const lock of [true, false]) {
      const paths = mountsFor(lock);
      assert.ok(paths.some((p) => p.endsWith("/package-lock.json") && !p.includes("front-end")), "the root lockfile is always mounted");
      assert.ok(paths.some((p) => p.endsWith("/vito/front-end/package-lock.json")), "the front-end lockfile is always mounted");
    }
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#868 imagePathsTouched names the declared paths a diff changed", () => {
  const f = gateRepo();
  try {
    assert.deepEqual(imagePathsTouched({ tree: f.dir, changed: ["README.md", PATH_ONE, `${PATH_ONE}/x`] }), [PATH_ONE, `${PATH_ONE}/x`]);
    assert.deepEqual(imagePathsTouched({ tree: f.dir, changed: ["README.md"] }), []);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#868 the session prompt claims read-only mounts only with the lock on", () => {
  const issue = { number: 5, title: "t", body: "b" };
  assert.match(buildTicketPrompt({ issue, humanOnly: true }), /mounted read-only here/);
  const off = buildTicketPrompt({ issue, humanOnly: false });
  assert.doesNotMatch(off, /mounted read-only here/);
  assert.match(off, /writable here/);
});

test("#868 the night report and the close comment record the changed image paths", async () => {
  const landings = [{ imagePaths: ["bin/lib/slice/tpl/Dockerfile.tpl"] }, { imagePaths: [] }];
  assert.match(imagePathLines({ humanOnly: false, landings }).join("\n"), /`bin\/lib\/slice\/tpl\/Dockerfile.tpl`/);
  assert.deepEqual(imagePathLines({ humanOnly: true, landings }), []);
  assert.deepEqual(imagePathLines({ humanOnly: false, landings: [{ imagePaths: [] }] }), []);
  const bodies = [];
  const gh = async (args) => bodies.push(args[args.indexOf("--comment") + 1]);
  await ghCloseOnMerge(gh, 5, { head: "abc1234", commits: [], hostBranch: "main", imagePaths: ["bin/lib/image/imagebuild.sh"] });
  await ghCloseOnMerge(gh, 6, { head: "abc1234", commits: [], hostBranch: "main" });
  assert.match(bodies[0], /Image paths this landing changed.*`bin\/lib\/image\/imagebuild.sh`/);
  assert.doesNotMatch(bodies[1], /Image paths/);
});
