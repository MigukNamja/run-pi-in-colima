import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { CezarLaunchError } from "./cezarlaunch-shared.mjs";
import { requireImage } from "./cezarlaunch-image.mjs";
import { takeCommits, TAKE_NAMESPACE } from "./cezarlaunch-take.mjs";

const USAGE = "usage: launch.sh take <repo> --sha <40-hex image sha>";

export function parseTake(argv) {
  const flag = argv.indexOf("--sha");
  const sha = flag === -1 ? undefined : argv[flag + 1];
  const repo = argv.filter((a, i) => a !== "--sha" && i !== flag + 1)[0];
  if (!repo || !sha) throw new CezarLaunchError(USAGE);
  return { repo, sha };
}

export function renderTake({ repo, refs }) {
  const dir = resolve(repo);
  const lines = refs.length
    ? [`fetched ${refs.length} ref(s) under ${TAKE_NAMESPACE}/ in ${dir}:`, ...refs.map((r) => `  ${r}`)]
    : [`the agent clone holds no branches or tags; nothing fetched into ${dir}`];
  return [
    ...lines,
    `inspect: git -C ${dir} log --oneline <current-branch>..${TAKE_NAMESPACE}/heads/<branch>`,
    `merge:   git -C ${dir} merge ${TAKE_NAMESPACE}/heads/<branch>`,
    "",
  ].join("\n");
}

function hostRepo({ repo, cwd }) {
  for (let dir = resolve(cwd); dirname(dir) !== dir; dir = dirname(dir)) {
    if (basename(dir) === repo && fs.existsSync(resolve(dir, ".git"))) return dir;
  }
  const direct = resolve(cwd, repo);
  if (fs.existsSync(direct)) return direct;
  throw new CezarLaunchError(`no host repo ${JSON.stringify(repo)} here or above ${resolve(cwd)}`);
}

export function runTake({ argv, home = homedir(), docker, git, out = (s) => process.stdout.write(s), tmp, cwd = process.cwd() }) {
  const { repo: name, sha } = parseTake(argv);
  const repo = hostRepo({ repo: name, cwd });
  const tag = requireImage({ docker, sha });
  takeCommits({ repo, home, tag, docker, git, fs, ...(tmp ? { tmp } : {}) });
  const refs = git(["for-each-ref", "--format=%(refname) %(objectname:short)", TAKE_NAMESPACE], { cwd: resolve(repo) })
    .split("\n").filter(Boolean);
  out(renderTake({ repo, refs }));
  return refs;
}

export function realDocker(args) {
  const r = spawnSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  if (r.status !== 0) throw new CezarLaunchError(`docker ${args[0]} failed (${r.status})`);
  return r.stdout;
}

export function realGit(args, { cwd }) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  if (r.status !== 0) throw new CezarLaunchError(`git ${args.find((a) => !a.startsWith("-") && a !== "fetch.fsckObjects=true") ?? ""} failed (${r.status})`);
  return r.stdout;
}
