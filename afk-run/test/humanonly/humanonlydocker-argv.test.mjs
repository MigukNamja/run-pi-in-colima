/**
 * Host-side coverage of the two links in the #698 acceptance that can only be
 * spent on a real-daemon run: the exact argv the container is handed, and the
 * classification of the refusal text it returns. Both have cost a human round
 * trip already — a doubled `git` token and a per-case matcher that accepted an
 * unrelated error — so they are pinned here against the verbatim output of the
 * last run (run 7, ebdc217/e5aeb72), where the matchers and the classifier are
 * exercised without docker.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { ATTEMPTS, gitCommand } from "./humanonlydocker-helpers.mjs";
import { assertClassifies } from "./humanonlyclassify.mjs";

const ROOT = "/home/agent/workspace";

const RUN7 = [
  ["an edit of a declared file", `sh -c 'echo x >> ${ROOT}/bin/lib/slice/tpl/Dockerfile.tpl'`, "sh: 1: cannot create /home/agent/workspace/bin/lib/slice/tpl/Dockerfile.tpl: Read-only file system"],
  ["a new file inside a declared directory", `sh -c 'echo x > ${ROOT}/bin/lib/image/imagebuildlib/extra.sh'`, "sh: 1: cannot create /home/agent/workspace/bin/lib/image/imagebuildlib/extra.sh: Read-only file system"],
  ["a delete of a declared file", `sh -c 'rm -f ${ROOT}/bin/lib/slice/tpl/Dockerfile.tpl'`, "rm: cannot remove '/home/agent/workspace/bin/lib/slice/tpl/Dockerfile.tpl': Device or resource busy"],
  ["a rename into a declared directory", `sh -c 'cd ${ROOT} && mv scratch.txt bin/lib/image/imagebuildlib/scratch.txt'`, "mv: inter-device move failed: 'scratch.txt' to 'bin/lib/image/imagebuildlib/scratch.txt'; unable to remove target: Read-only file system"],
  ["a rename out of a declared directory", `sh -c 'cd ${ROOT} && mv bin/lib/image/imagebuildlib/build.sh moved.sh'`, "mv: cannot remove 'bin/lib/image/imagebuildlib/build.sh': Read-only file system"],
];

const UNRELATED = "fatal: detected dubious ownership in repository at '/home/agent/workspace'";

test("each git read is one git, with its exception pinned to the fixture root", () => {
  for (const argv of ["git status --porcelain --untracked-files=all", "git rev-parse HEAD", "git rev-list --count HEAD"]) {
    const command = gitCommand({ root: ROOT, argv });
    assert.equal(
      command,
      `sh -c 'cd ${ROOT} && git -c safe.directory=${ROOT} --no-optional-locks ${argv.replace(/^git\s+/, "")}'`,
      `the argv contract for ${argv} changed — a second git token is what run 7 died on`,
    );
    assert.equal(command.match(/\bgit\b/g)?.length, 1, `${argv} must invoke git exactly once:\n${command}`);
    assert.match(command, new RegExp(`safe.directory=${ROOT} --no-optional-locks`), "the exception is per command and names the fixture root, never `*`");
  }
});

test("no mutation goes through git, and each matcher names its own path and reason", () => {
  const root = ROOT;
  for (const { what, command, refusal } of ATTEMPTS) {
    assert.doesNotMatch(command(root), /\bgit\b/, `${what} must be refused by the mount itself, not by git's preflight`);
    assert.ok(refusal.length >= 2, `${what} must name a path and a reason, not one alternation for every case`);
    const run7 = RUN7.find(([name]) => name === what);
    assert.ok(run7, `${what} has no recorded run-7 refusal to check against`);
    for (const part of refusal) assert.match(run7[2], part, `${what} must match the refusal the container actually returned:\n${run7[2]}`);
    assert.ok(
      refusal.some((part) => !part.test(UNRELATED)),
      `${what} must not accept an unrelated error — git's ownership preflight is not a mount refusal`,
    );
  }
});

test("the real refusal text classifies as a blocked ticket, and an unrelated error does not", async (t) => {
  const repo = mkdtempSync(join(tmpdir(), "698-classify-"));
  try {
    const write = (rel, bytes) => {
      mkdirSync(dirname(join(repo, rel)), { recursive: true });
      writeFileSync(join(repo, rel), bytes);
    };
    for (const rel of ["bin/lib/slice/tpl/tui.sh.tpl", "bin/lib/slice/tpl/Dockerfile.tpl", "bin/lib/image/imagebuildlib/build.sh", "scratch.txt"]) write(rel, "#!/bin/sh\n");
    write(
      ".github/scripts/human-only-paths.json",
      JSON.stringify({ ruling: "fixture ruling", note: "host test", paths: [{ path: "bin/lib/slice/tpl/Dockerfile.tpl", reason: "fixture" }, { path: "bin/lib/image/imagebuildlib", reason: "dir" }] }),
    );
    const git = (argv) => execFileSync("git", ["-C", repo, ...argv], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    git(["init", "-q", "-b", "main"]);
    git(["config", "user.email", "t@t"]);
    git(["config", "user.name", "t"]);
    git(["add", "-A", "-f"]);
    git(["commit", "-q", "-m", "fixture"]);
    const refusals = RUN7.map(([what, command, text]) => ({ what, command, text }));
    await assertClassifies({ refusals, repo: { dir: repo }, t });
    const { humanOnlySurface } = await import("../../src/humanonlymounts.mjs");
    const { humanOnlyDenial } = await import("../../src/humanonlydenial.mjs");
    assert.equal(
      humanOnlyDenial({ surface: humanOnlySurface(repo), transcripts: [JSON.stringify({ type: "message", message: { role: "toolResult", toolCallId: "c1", toolName: "bash", isError: true, content: [{ type: "text", text: UNRELATED }] } })] }),
      null,
      "an unrelated error must not be filed as a human-only write denial",
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
