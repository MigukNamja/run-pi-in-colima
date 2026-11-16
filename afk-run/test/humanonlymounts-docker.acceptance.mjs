/**
 * Seam: `.github/scripts/human-only-paths.json` -> a real read-only bind, run
 * inside a real container (#698).
 *
 * The host-only suites prove the mount list is derived from the declared set,
 * that the wrapper hands it to the provider the runner really uses, and that a
 * refused write is classified blocked. None of them prove Docker accepts the
 * nested read-only binds over the writable worktree mount and that a write
 * against one is refused — that needs a daemon.
 *
 * This suite is the ticket's acceptance arm: it builds the provider through
 * the wrapper exactly as the runner does, creates a real sandbox from it, and
 * runs the mutations the ticket names — edit, a new file inside a declared
 * directory, a delete, a rename into and out of a declared path — plus a
 * writable control, so a locked path is never confused with a broken sandbox.
 *
 * It is NOT part of the npm-test globs and never runs in CI: it needs a
 * daemon, which no CI host has. The name ends in `.acceptance.mjs` for that
 * reason (test/testglob.test.mjs sweeps every `*.test.mjs` into the suites), and
 * `.scratch/698-acceptance.sh` is the one-command handoff that runs it and
 * records the verdict in `tmp/698-acceptance.log`.
 *
 * Without a daemon it SKIPS BY NAME (ADR-0047: a named skip, never a silent
 * pass). `AFK_ACCEPTANCE_IMAGE` names the image the sandbox runs in.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const IMAGE = process.env.AFK_ACCEPTANCE_IMAGE ?? "";

const DENIAL = /read-only file system|device or resource busy|operation not permitted|permission denied/i;

function dockerReady() {
  const info = spawnSync("docker", ["info"], { encoding: "utf8", timeout: 60_000 });
  if (info.status !== 0) return "docker daemon unavailable on this host — the nested read-only bind cannot be exercised (skip is named, never a pass)";
  if (!IMAGE) return "AFK_ACCEPTANCE_IMAGE is unset — no image to create the sandbox in (skip is named, never a pass)";
  const have = spawnSync("docker", ["image", "inspect", IMAGE], { encoding: "utf8", timeout: 60_000 });
  if (have.status !== 0) return `image ${IMAGE} is not present on this host — pull or build it first (skip is named, never a pass)`;
  return false;
}

function fixtureRepo() {
  const dir = mkdtempSync(join(tmpdir(), "humanonly-docker-"));
  const git = (...args) => {
    const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  writeFileSync(join(dir, "README.md"), "fixture\n");
  writeFileSync(join(dir, "scratch.txt"), "scratch\n");
  for (const path of ["bin/lib/tpl/Dockerfile.tpl", "bin/lib/imagebuildlib/build.sh"]) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), "#!/bin/sh\n");
  }
  mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
  writeFileSync(
    join(dir, ".github", "scripts", "human-only-paths.json"),
    `${JSON.stringify(
      {
        ruling: "docs/adr/0058-x.md",
        note: "acceptance fixture",
        paths: [
          { path: "bin/lib/tpl/Dockerfile.tpl", reason: "fixture" },
          { path: "bin/lib/imagebuildlib", reason: "a fully declared directory" },
        ],
      },
      null,
      2,
    )}\n`,
  );
  git("add", "-A", "-f");
  git("commit", "-q", "-m", "fixture");
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("#698 acceptance: a real container refuses an edit, a new file, a delete and both ends of a rename on the declared set — and writes anywhere else", { skip: dockerReady() }, async () => {
  const repo = fixtureRepo();
  const { createSandbox } = await import("@ai-hero/sandcastle");
  const { docker } = await import("@ai-hero/sandcastle/sandboxes/docker");
  const { humanOnlySandbox, SANDBOX_ROOT } = await import("../src/humanonlymounts.mjs");
  const provider = humanOnlySandbox({ docker, tree: repo.dir, imageName: IMAGE });
  const sandbox = await createSandbox({ branch: "humanonly-acceptance", sandbox: provider, cwd: repo.dir });
  try {
    const mounts = await sandbox.exec("cat /proc/mountinfo");
    for (const rel of ["bin/lib/tpl/Dockerfile.tpl", "bin/lib/imagebuildlib"]) {
      const line = mounts.stdout.split("\n").find((l) => l.includes(` ${SANDBOX_ROOT}/${rel} `));
      assert.ok(line, `${SANDBOX_ROOT}/${rel} must be a mount inside the sandbox — the lock cannot be an ordinary file of the writable worktree`);
      assert.match(line, / ro[,\s]/, `${SANDBOX_ROOT}/${rel} must be mounted read-only`);
    }

    const attempts = [
      ["an edit of a declared file", `sh -c 'echo x >> ${SANDBOX_ROOT}/bin/lib/tpl/Dockerfile.tpl'`],
      ["a new file inside a declared directory", `sh -c 'echo x > ${SANDBOX_ROOT}/bin/lib/imagebuildlib/extra.sh'`],
      ["a delete of a declared file", `rm -f ${SANDBOX_ROOT}/bin/lib/tpl/Dockerfile.tpl`],
      ["a rename into a declared directory", `sh -c 'cd ${SANDBOX_ROOT} && git mv scratch.txt bin/lib/imagebuildlib/scratch.txt'`],
      ["a rename out of a declared directory", `sh -c 'cd ${SANDBOX_ROOT} && git mv bin/lib/imagebuildlib/build.sh moved.sh'`],
    ];
    for (const [what, command] of attempts) {
      const r = await sandbox.exec(command);
      const text = `${r.stdout}\n${r.stderr}`;
      assert.notEqual(r.exitCode, 0, `${what} must be refused by the read-only bind:\n${text}`);
      assert.match(text, DENIAL, `${what} must fail with a mount refusal, not some unrelated error:\n${text}`);
    }

    const control = await sandbox.exec(`sh -c 'echo x > ${SANDBOX_ROOT}/scratch.txt'`);
    assert.equal(control.exitCode, 0, `a path the set does not declare stays writable — a locked everything is not a lock:\n${control.stdout}\n${control.stderr}`);
  } finally {
    await sandbox.close();
    repo.cleanup();
  }
});
