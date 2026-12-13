import assert from "node:assert/strict";
import { requireImage } from "./cezarlaunch-image.mjs";
import { ensureClone } from "./cezarlaunch-clone.mjs";
import { gitConfigParameters, githubUrlOf } from "./cezarlaunch-gitenv.mjs";
import { workPath } from "./cezarlaunch-setup.mjs";
import { launchContainer } from "./cezarlaunch-launch.mjs";

export async function startCockpit({ repo, sha, tag, home, vitoRoot, docker, git, fs, tmp, log = () => {}, ...launchDeps }) {
  assert(typeof docker === "function", `startCockpit starts the cockpit through ${typeof docker}, and the CLI hands it the runner it built`);
  assert(typeof log === "function", `startCockpit reports ${typeof log} when the repo has no GitHub origin, and the CLI hands it the writer that puts the note on stderr`);
  const cloneTarget = workPath(repo);
  const image = tag ?? requireImage({ docker, sha });
  const clone = ensureClone({ repo, home, tag: image, docker, git, fs, tmp });
  let remote = "";
  let why = "";
  try { remote = git(["remote", "get-url", "origin"], { cwd: repo }); } catch (err) { why = `cannot read origin of ${repo}: ${String(err.message ?? err).trim().split("\n")[0]}`; }
  if (!why && !githubUrlOf(remote)) why = `origin of ${repo} is not a GitHub URL: ${String(remote).trim()}`;
  if (why) log(`no GitHub origin for the cockpit: ${why}`);
  const gitConfig = gitConfigParameters({ cloneTarget, remote });
  const out = await launchContainer({ sha, docker, home, vitoRoot, cloneDir: clone.dir, cloneTarget, gitConfig, fs, ...launchDeps });
  return { clone, out };
}
