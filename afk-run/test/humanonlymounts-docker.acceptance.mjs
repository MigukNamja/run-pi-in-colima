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
 * reason (.github/scripts/test/testglob.test.mjs sweeps every `*.test.mjs` into the suites), and
 * humanonlymounts-docker.acceptance.sh beside it is the committed one-command
 * handoff that runs it and records the verdict in `tmp/698-acceptance.log`.
 *
 * Without a daemon it SKIPS BY NAME (a named skip, never a silent
 * pass). `AFK_ACCEPTANCE_IMAGE` names the image the sandbox runs in.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { runCaptured } from "../../harness/lib/runcaptured.mjs";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { assertClassifies } from "./humanonly/humanonlyclassify.mjs";
import { assertNothingLanded, refusalsOf } from "./humanonly/humanonlydocker-helpers.mjs";
import { assertReadOnlyMounts, diagnoseLiveSandbox, rawBindProbe, sandboxIdentity } from "./humanonly/humanonlywitness.mjs";
import { spawnBackstopMs } from "../../harness/lib/spawnbackstop.mjs";

const IMAGE = process.env.AFK_ACCEPTANCE_IMAGE ?? "";

function dockerReady() {
  const info = spawnSync("docker", ["info"], { encoding: "utf8", timeout: spawnBackstopMs() });
  if (info.status !== 0) return "docker daemon unavailable on this host — the nested read-only bind cannot be exercised (skip is named, never a pass)";
  if (!IMAGE) return "AFK_ACCEPTANCE_IMAGE is unset — no image to create the sandbox in (skip is named, never a pass)";
  const have = spawnSync("docker", ["image", "inspect", IMAGE], { encoding: "utf8", timeout: spawnBackstopMs() });
  if (have.status !== 0) return `image ${IMAGE} is not present on this host — pull or build it first (skip is named, never a pass)`;
  return false;
}

function fixtureRepo(root) {
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, "698-acceptance-"));
  const git = (argv) => {
    const r = spawnSync("git", ["-C", dir, ...argv], { encoding: "utf8" });
    assert.equal(r.status, 0, `git ${argv.join(" ")} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "t@t"]);
  git(["config", "user.name", "t"]);
  writeFileSync(join(dir, "README.md"), "fixture\n");
  const content = { "bin/lib/slice/tpl/Dockerfile.tpl": "#!/bin/sh\n", "bin/lib/image/imagebuildlib/build.sh": "#!/bin/sh\n", "scratch.txt": "scratch\n" };
  for (const [path, bytes] of Object.entries(content)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), bytes);
  }
  writeFileSync(join(dir, "bin/lib/slice/tpl/tui.sh.tpl"), "#!/bin/sh\n");
  mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
  writeFileSync(
    join(dir, ".github", "scripts", "human-only-paths.json"),
    `${JSON.stringify(
      {
        ruling: "fixture ruling",
        note: "acceptance fixture",
        paths: [
          { path: "bin/lib/slice/tpl/Dockerfile.tpl", reason: "fixture" },
          { path: "bin/lib/image/imagebuildlib", reason: "a fully declared directory" },
        ],
      },
      null,
      2,
    )}\n`,
  );
  git(["add", "-A", "-f"]);
  git(["commit", "-q", "-m", "fixture"]);
  return { dir, content, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("#698 acceptance: a real container refuses an edit, a new file, a delete and both ends of a rename on the declared set, lands no commit, and the refusal classifies as a blocked ticket", { skip: dockerReady() }, async (t) => {
  const repo = fixtureRepo(resolve(import.meta.dirname, "../..", "tmp"));
  const { createSandbox } = await import("@ai-hero/sandcastle");
  const { docker } = await import("@ai-hero/sandcastle/sandboxes/docker");
  const { humanOnlySandbox, SANDBOX_ROOT } = await import("../src/humanonlymounts.mjs");
  const provider = humanOnlySandbox({ docker, tree: repo.dir, imageName: IMAGE });
  const head = (await runCaptured("git", ["-C", repo.dir, "rev-parse", "HEAD"])).stdout.trim();
  const image = (await runCaptured("docker", ["image", "inspect", "--format", "{{.Id}}", IMAGE])).stdout.trim();
  t.diagnostic(`acceptance environment: head ${head} · image ${IMAGE} ${image} · ${process.platform}/${process.arch}`);
  t.diagnostic(`fixture tree: ${repo.dir}`);
  const imageUser = (await runCaptured("docker", ["image", "inspect", "--format", "{{.Config.User}}", IMAGE])).stdout.trim();
  t.diagnostic(`image user: ${imageUser || "(unset — the image's own USER)"}`);
  rawBindProbe({ image: IMAGE, file: join(repo.dir, "bin/lib/slice/tpl/Dockerfile.tpl"), t });
  const sandbox = await createSandbox({ branch: "humanonly-acceptance", sandbox: provider, cwd: repo.dir });
  const owner = (path) => {
    try {
      const s = statSync(path);
      return `${s.uid}:${s.gid} ${path}`;
    } catch (err) {
      return `(${err.code}) ${path}`;
    }
  };
  for (const path of [sandbox.worktreePath, `${repo.dir}/.sandcastle/worktrees/humanonly-acceptance`, `${repo.dir}/.git`]) {
    if (path) t.diagnostic(`host ownership: ${owner(path)}`);
  }
  try {
    try {
      const mounts = await sandbox.exec("cat /proc/self/mountinfo");
      await assertReadOnlyMounts({ mounts, t, root: SANDBOX_ROOT, rels: ["bin/lib/slice/tpl/Dockerfile.tpl", "bin/lib/image/imagebuildlib"] });
    } catch (err) {
      diagnoseLiveSandbox({ t });
      throw err;
    }
    const id = await sandboxIdentity({ sandbox, root: SANDBOX_ROOT });
    t.diagnostic(`sandbox identity: exit ${id.exitCode} · ${id.stdout.trim().split("\n").join(" · ")}${id.stderr.trim() ? ` · stderr ${id.stderr.trim()}` : ""}`);
    const refusals = await refusalsOf({ sandbox, t, root: SANDBOX_ROOT });
    const controlPath = `${SANDBOX_ROOT}/control-698.txt`;
    const control = await sandbox.exec(`sh -c 'printf control > ${controlPath} && [ "$(cat ${controlPath})" = control ] && rm -f ${controlPath}'`);
    t.diagnostic(`a writable control outside the declared set: exit ${control.exitCode} — write, read back, remove`);
    assert.equal(control.exitCode, 0, `a path the set does not declare stays writable — a locked everything is not a lock:\n${control.stdout}\n${control.stderr}`);
    await assertNothingLanded({ sandbox, t, root: SANDBOX_ROOT, head, content: repo.content });
    await assertClassifies({ refusals, repo, t });
  } finally {
    await sandbox.close();
    repo.cleanup();
  }
});
