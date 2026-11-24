import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { SHIPPED_LOCK_FILES } from "../../../harness/lib/cleankit.mjs";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INSTALLER, MANIFEST, README, makeLockFixture } from "../../../harness/lib/cleankit.mjs";

test("characterization lock: non-TTY --clean aborts with the pinned refusal and removes nothing", () => {
  const dir = makeLockFixture();
  try {
    const r = spawnSync("bash", [INSTALLER, "--clean", dir], { encoding: "utf8", cwd: dir });
    assert.notEqual(r.status, 0, "non-TTY --clean without --yes must abort");
    assert.equal(
      r.stderr,
      "\x1b[31mERROR:\x1b[0m --clean without a TTY: re-run with --yes to confirm (deletes .sandcastle/ incl. pi-sessions/).\n",
      "the refusal wording is pinned byte-exact",
    );
    assert.ok(existsSync(join(dir, ".sandcastle")), "abort must remove nothing: .sandcastle/ survives");
    assert.ok(existsSync(join(dir, "bin", "lib", "envcheck.sh")), "abort must remove nothing: shipped files survive");
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    assert.equal(pkg.scripts.afk, "bin/afk.sh", "abort must remove nothing: package.json untouched");
    assert.equal(pkg.devDependencies["@ai-hero/sandcastle"], "0.12.0", "abort must remove nothing: devDependencies untouched");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("characterization lock: --yes removal order — .sandcastle → shipped files → devDeps → npm scripts → dockerignore → image hints → done", () => {
  const dir = makeLockFixture();
  const stubDir = mkdtempSync(join(tmpdir(), "clean-docker-stub-"));
  writeFileSync(join(stubDir, "docker"), "#!/usr/bin/env bash\nexit 0\n");
  chmodSync(join(stubDir, "docker"), 0o755);
  try {
    const r = spawnSync(
      "bash",
      ["-c", '"$1" --clean --yes "$2" 2>&1', "bash", INSTALLER, dir],
      { encoding: "utf8", cwd: dir, env: { ...process.env, PATH: `${stubDir}:${process.env.PATH}` } },
    );
    assert.equal(r.status, 0, `--clean --yes failed: ${r.stdout}${r.stderr}`);
    const out = r.stdout;
    const markers = [
      ".sandcastle/pi-sessions/ is being deleted",
      "removed .sandcastle/",
      "removed bin/afk.sh (launcher",
      "removed bin/lib/envcheck.sh (launcher helper",
      "removing devDependencies:",
      "removed npm scripts:afk sandcastle",
      "removed .dockerignore (it only held installer-added entries)",
      "docker rmi sandcastle:",
      "docker rmi sandcastle:",
      "host-side files",
      "uninstall complete",
    ];
    let pos = -1;
    for (const m of markers) {
      const at = out.indexOf(m, pos + 1);
      assert.ok(at > pos, `step out of order or missing: "${m}"`);
      pos = at;
    }
    assert.equal(
      (out.match(/docker rmi sandcastle:/g) || []).length,
      2,
      "both image tags must get exactly one rmi hint",
    );
    assert.ok(!existsSync(join(dir, ".sandcastle")), "step 3 must have removed .sandcastle/");
    for (const f of SHIPPED_LOCK_FILES) {
      assert.ok(!existsSync(join(dir, f)), `shipped-files step must have removed ${f}`);
    }
    assert.ok(!existsSync(join(dir, "bin", "lib")), "emptied bin/lib must not linger");
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    assert.equal(pkg.scripts.afk, undefined, "npm-scripts step must have removed scripts.afk");
    assert.ok(
      !pkg.devDependencies || pkg.devDependencies["@ai-hero/sandcastle"] === undefined,
      "devDeps step must have removed @ai-hero/sandcastle",
    );
    assert.ok(!existsSync(join(dir, ".dockerignore")), "dockerignore step must have removed the pure-installer file");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(stubDir, { recursive: true, force: true });
  }
});

test("README uninstall section states the full removal list", () => {
  const readme = readFileSync(README, "utf8");
  assert.ok(readme.includes("npm scripts"), "README uninstall must mention the installer-added npm scripts");
  assert.ok(readme.includes(".dockerignore"), "README uninstall must mention the root .dockerignore");
  assert.ok(readme.includes("bin/lib/"), "README uninstall must mention the shipped launcher helpers");
  assert.ok(
    readme.includes("shipmanifest.sh"),
    "README uninstall must point at bin/lib/slice/shipmanifest.sh as the authoritative shipped set (#152 C1) — a README-side enumeration of the set is the subset-drift class itself",
  );
});
