import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ROOT, launchScript, makeLauncherSandbox, npxLog, refusalLine, rmFixtureSync } from "./launcherfixture.mjs";

const AFK_SH = resolve(ROOT, "bin", "afk.sh");
const sandbox = () => makeLauncherSandbox({ prefix: "launcherexit", dockerRunFails: true });

test("#167 tui passthrough: the runner's status IS the launcher's (exec is load-bearing)", () => {
  const dir = sandbox();
  try {
    const r = launchScript(dir, "tui.sh", { NPX_EXIT: "7" });
    assert.equal(r.status, 7, `expected the runner's status through exec, got rc=${r.status}; stderr: ${r.stderr}`);
    assert.deepEqual(npxLog(dir), ["--yes tsx .sandcastle/tui.mts"], "build skipped (seeded hash + pi-state); the runner was exec'd");
    assert.ok(!refusalLine(r), "no refusal on the happy path");
  } finally {
    rmFixtureSync(dir);
  }
});


test("#167 afk launcher-owned refusal exits 1 (main.mts missing — bin/afk.sh's die)", () => {
  const dir = sandbox();
  try {
    rmSync(join(dir, ".sandcastle", "main.mts"));
    const r = launchScript(dir, "afk.sh");
    assert.equal(r.status, 1, `expected refusal rc=1, got rc=${r.status}; stderr: ${r.stderr}`);
    const line = refusalLine(r);
    assert.ok(line, "refusal must go to stderr as an ERROR line");
    assert.ok(line.includes(".sandcastle/main.mts"), `refusal must name the missing file: ${line}`);
    assert.ok(line.includes("run bin/init-repo.sh"), `refusal must state the fix: ${line}`);
    assert.deepEqual(npxLog(dir), [], "no build, no run — the refusal is pre-flight");
  } finally {
    rmFixtureSync(dir);
  }
});

test("#167 tui launcher-owned refusal exits 1 (tui.mts missing — bin/tui.sh's ERROR+exit)", () => {
  const dir = sandbox();
  try {
    rmSync(join(dir, ".sandcastle", "tui.mts"));
    const r = launchScript(dir, "tui.sh");
    assert.equal(r.status, 1, `expected refusal rc=1, got rc=${r.status}; stderr: ${r.stderr}`);
    const line = refusalLine(r);
    assert.ok(line, "refusal must go to stderr as an ERROR line");
    assert.ok(line.includes(".sandcastle/tui.mts"), `refusal must name the missing file: ${line}`);
    assert.ok(line.includes("run bin/init-repo.sh"), `refusal must state the fix: ${line}`);
    assert.deepEqual(npxLog(dir), [], "no build, no run — the refusal is pre-flight");
  } finally {
    rmFixtureSync(dir);
  }
});


test("#167 afk smoke failure exits 1 and the die legend names the whole matrix (gh=2 perms=3 entrypoint=4 git credential=5 gitleaks=6)", () => {
  const dir = sandbox();
  try {
    writeFileSync(join(dir, ".sandcastle", ".image-build-hash-afk"), "stale\n");
    const r = launchScript(dir, "afk.sh", {}, ["--rebuild"]);
    assert.equal(r.status, 1, `expected smoke-failure rc=1, got rc=${r.status}; stderr: ${r.stderr}`);
    const line = refusalLine(r);
    assert.ok(line, "the smoke die must go to stderr as an ERROR line");
    assert.ok(line.includes("smoke test failed"), `the refusal must be the smoke die: ${line}`);
    const legend = readFileSync(resolve(ROOT, "bin", "lib", "image", "imagebuild.sh"), "utf8")
      .match(/\((?:[a-z ]+=\d+)(?:,\s*[a-z ]+=\d+)+\)/)?.[0];
    assert.ok(legend, "the product source must carry the die legend");
    for (const code of legend.slice(1, -1).split(",").map((s) => s.trim())) {
      assert.ok(line.includes(code), `the legend must name ${code}: ${line}`);
    }
    assert.deepEqual(
      npxLog(dir).filter((l) => l.includes("tsx")),
      [],
      "the runner never execs — the smoke gate stops the launch after the build",
    );
  } finally {
    rmFixtureSync(dir);
  }
});


const stripComments = (src) => src.replace(/^[ \t]*#.*$/gm, "");

test("#167 structural probe→code pin: gh→2, perms→3, entrypoint→4, git credential→5 (mapping only, order-free)", () => {
  const lib = stripComments(readFileSync(resolve(ROOT, "bin", "lib", "image", "imagebuild.sh"), "utf8"));
  const matrix = lib.slice(lib.indexOf("image_smoke_afk() {"), lib.indexOf("image_ensure() {"));
  assert.ok(matrix.length > 0, "the shared credential-matrix battery must live in imagebuild.sh (#283)");
  assert.match(matrix, /gh --version[^\n]*\|\| exit 2\b/, "the gh probe must refuse with 2");
  assert.match(matrix, /test -x \/usr\/local\/bin\/sandcastle-entrypoint\.sh[^\n]*\|\| exit 4\b/, "the entrypoint probe must refuse with 4");
  assert.match(matrix, /test -w \/home\/agent\/\.pi\/agent[^\n]*\|\| exit 3\b/, "the perms probe must refuse with 3");
  const credProbes = matrix.split("\n").filter((l) => /git-credential-sandcastle|credential\.helper|insteadof/.test(l));
  assert.ok(credProbes.length >= 4, `the git-credential probe matrix must be present (${credProbes.length} lines)`);
  for (const l of credProbes) {
    assert.match(l, /exit 5\b/, `every git-credential probe must refuse with 5: ${l.trim()}`);
  }
  const launcher = stripComments(readFileSync(AFK_SH, "utf8"));
  assert.match(launcher, /launcher_ensure_image/, "the AFK launcher must delegate to the shared ensure");
  const ll = stripComments(readFileSync(resolve(ROOT, "bin", "lib", "launcherlib.sh"), "utf8"));
  assert.match(ll, /IMAGE_SMOKE=image_smoke_afk image_ensure/, "the shared preflight must wire the shared matrix battery");
});

test("#236 tui: --attach exports TUI_ATTACH=1 to the runner; a plain run never does (even with a stale ambient export)", () => {
  const dir = sandbox();
  const dump = join(dir, "env-dump.txt");
  const plain = launchScript(dir, "tui.sh", { NPX_ENV_DUMP: dump, TUI_ATTACH: "1" });
  assert.equal(plain.status, 0, plain.stderr);
  assert.doesNotMatch(readFileSync(dump, "utf8"), /^TUI_ATTACH=1$/m, "a plain run must not opt into the attach — not even via a stale ambient export");
  const attach = launchScript(dir, "tui.sh", { NPX_ENV_DUMP: dump }, ["--attach"]);
  assert.equal(attach.status, 0, attach.stderr);
  assert.match(readFileSync(dump, "utf8"), /^TUI_ATTACH=1$/m);
});

test("#236 tui: --attach composes with resume flags — both ride along (flags apply on fallthrough)", () => {
  const dir = sandbox();
  const dump = join(dir, "env-dump.txt");
  const r = launchScript(dir, "tui.sh", { NPX_ENV_DUMP: dump }, ["--attach", "-c"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(dump, "utf8"), /^TUI_ATTACH=1$/m, "--attach must still opt in");
  assert.match(npxLog(dir).at(-1), /-c$/, "-c must be forwarded so it applies if the fallthrough boot happens");
});

test("#236 tui: -- is verbatim — `-- --attach -c` reaches tui.mts as prompt text, not flags", () => {
  const dir = sandbox();
  const dump = join(dir, "env-dump.txt");
  const r = launchScript(dir, "tui.sh", { NPX_ENV_DUMP: dump }, ["--", "--attach", "-c"]);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(readFileSync(dump, "utf8"), /^TUI_ATTACH=1$/m, "nothing before -- may be intercepted");
  const last = npxLog(dir).at(-1);
  assert.match(last, /--attach -c$/, "everything after -- must be forwarded verbatim (prompt text, not flags)");
});
