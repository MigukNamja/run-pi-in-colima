import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { dispatch } from "../../src/cezarlaunch/cezarlaunch-cli.mjs";
import { parseTake } from "../../src/cezarlaunch/cezarlaunch-takecli.mjs";
import { CezarLaunchError } from "../../src/cezarlaunch/cezarlaunch-shared.mjs";
import { sourcesDigest } from "../../../cezar-image/src/cezarimage/cezarimage-sources.mjs";

const SHA = "a".repeat(40);
const run = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });

function rig({ withClone }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "takecli-"));
  const repo = path.join(root, "app");
  fs.mkdirSync(repo);
  run(["init", "-q", "-b", "main"], repo);
  fs.writeFileSync(path.join(repo, "a"), "1");
  run(["add", "."], repo);
  run(["commit", "-qm", "one"], repo);
  const home = path.join(root, "home");
  const clone = path.join(home, "cezar-work", "app", "clone");
  fs.mkdirSync(path.dirname(clone), { recursive: true });
  if (withClone) {
    run(["clone", "-q", repo, clone], root);
    fs.writeFileSync(path.join(clone, "b"), "2");
    run(["add", "."], clone);
    run(["commit", "-qm", "agent"], clone);
  }
  const calls = [];
  const docker = (args) => {
    calls.push(args[0]);
    if (args[0] === "image") return String(args[3] ?? "").includes("sources") ? sourcesDigest() : SHA;
    const out = args.find((a) => a.endsWith(":/out:rw")).split(":")[0];
    run(["bundle", "create", path.join(out, "take.bundle"), "--branches", "--tags"], clone);
    return "";
  };
  const git = (args, o) => run(args, o.cwd);
  return { repo, home, docker, git, calls };
}

test("vito take dispatches to the take and prints the fetched refs with the merge hint", () => {
  const r = rig({ withClone: true });
  let text = "";
  const refs = dispatch({ argv: ["take", r.repo, "--sha", SHA], home: r.home, docker: r.docker, git: r.git, out: (s) => { text += s; } });
  assert.ok(refs.some((l) => l.startsWith("refs/vito/agent/heads/main ")));
  assert.match(text, /refs\/vito\/agent\/heads\/main/);
  assert.match(text, /git -C .* merge refs\/vito\/agent\/heads\/<branch>/);
});

test("vito take refuses when no agent clone exists and runs no container", () => {
  const r = rig({ withClone: false });
  assert.throws(
    () => dispatch({ argv: ["take", r.repo, "--sha", SHA], home: r.home, docker: r.docker, git: r.git, out: () => {} }),
    (e) => e instanceof CezarLaunchError && /no agent clone/.test(e.message),
  );
  assert.ok(r.calls.length > 0 && r.calls.every((c) => c === "image"), r.calls.join(","));
});

test("vito take refuses a missing repo or sha", () => {
  assert.throws(() => parseTake(["--sha", SHA]), CezarLaunchError);
  assert.throws(() => parseTake(["app"]), CezarLaunchError);
});

test("vito take by bare name works from inside the repo and from a subdirectory", () => {
  const r = rig({ withClone: true });
  fs.mkdirSync(path.join(r.repo, "sub", "app"), { recursive: true });
  for (const cwd of [r.repo, path.join(r.repo, "sub")]) {
    const refs = dispatch({ argv: ["take", "app", "--sha", SHA], home: r.home, docker: r.docker, git: r.git, out: () => {}, cwd });
    assert.ok(refs.some((l) => l.startsWith("refs/vito/agent/heads/main ")));
  }
});

test("vito take by bare name outside the repo names the missing host repo", () => {
  const r = rig({ withClone: true });
  assert.throws(
    () => dispatch({ argv: ["take", "app", "--sha", SHA], home: r.home, docker: r.docker, git: r.git, out: () => {}, cwd: r.home }),
    (e) => e instanceof CezarLaunchError && /no host repo/.test(e.message),
  );
});
