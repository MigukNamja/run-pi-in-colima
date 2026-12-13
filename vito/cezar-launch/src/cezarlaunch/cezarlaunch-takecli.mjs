import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { CezarLaunchError } from "./cezarlaunch-shared.mjs";
import { requireImage } from "./cezarlaunch-image.mjs";
import { takeCommits, TAKE_NAMESPACE } from "./cezarlaunch-take.mjs";

const USAGE = "usage: launch.sh take <repo> --sha <40-hex image sha>";

export function parseTake(argv) {
  assert(Array.isArray(argv), `parseTake reads the take's arguments out of ${JSON.stringify(argv)}, and the CLI hands it the words after "take"`);
  const flag = argv.indexOf("--sha");
  const sha = flag === -1 ? undefined : argv[flag + 1];
  const repo = argv.filter((a, i) => a !== "--sha" && i !== flag + 1)[0];
  if (!repo || !sha) throw new CezarLaunchError(USAGE);
  const out = { repo, sha };
  assert(typeof out.repo === "string" && typeof out.sha === "string", `parseTake answered ${JSON.stringify(out)}, and runTake reads the host repository and the pinned image sha out of that one object`);
  return out;
}

export function renderTake({ repo, refs }) {
  assert(typeof repo === "string", `renderTake explains what landed in ${JSON.stringify(repo)}, and runTake hands it the host repository it resolved`);
  assert(Array.isArray(refs), `renderTake lists the refs ${JSON.stringify(refs)} under ${TAKE_NAMESPACE}, and runTake hands it the refs the fetch wrote`);
  const dir = resolve(repo);
  const lines = refs.length
    ? [`fetched ${refs.length} ref(s) under ${TAKE_NAMESPACE}/ in ${dir}:`, ...refs.map((r) => `  ${r}`)]
    : [`the agent clone holds no branches or tags; nothing fetched into ${dir}`];
  const text = [
    ...lines,
    `inspect: git -C ${dir} log --oneline <current-branch>..${TAKE_NAMESPACE}/heads/<branch>`,
    `merge:   git -C ${dir} merge ${TAKE_NAMESPACE}/heads/<branch>`,
    "",
  ].join("\n");
  assert(text.includes(dir), `renderTake wrote ${JSON.stringify(text)}, and every command it prints has to name the repository the reader is meant to run it in`);
  return text;
}

function hostRepo({ repo, cwd }) {
  assert(typeof repo === "string", `hostRepo looks for ${JSON.stringify(repo)} beside the take, and parseTake handed runTake the name or path the user typed`);
  assert(typeof cwd === "string", `hostRepo walks up from ${JSON.stringify(cwd)}, and the CLI hands it the directory the user ran the take from`);
  for (let dir = resolve(cwd); dirname(dir) !== dir; dir = dirname(dir)) {
    if (basename(dir) === repo && fs.existsSync(resolve(dir, ".git"))) return dir;
  }
  const direct = resolve(cwd, repo);
  if (fs.existsSync(direct)) return direct;
  throw new CezarLaunchError(`no host repo ${JSON.stringify(repo)} here or above ${resolve(cwd)}`);
}

export function runTake({ argv, home = homedir(), docker, git, out = (s) => process.stdout.write(s), tmp, cwd = process.cwd() }) {
  assert(typeof docker === "function", `runTake bundles the take through ${typeof docker}, and the CLI hands it the runner it built`);
  assert(typeof out === "function", `runTake reports ${typeof out}, and the CLI hands it the writer that puts the fetched refs on stdout`);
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
  assert(Array.isArray(args), `realDocker runs docker with ${JSON.stringify(args)}, and every caller hands it the argument list the launcher built`);
  const r = spawnSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  assert(typeof r.stdout === "string", `realDocker got ${typeof r.stdout} back from docker, and its callers read the container id and the image labels out of that text`);
  if (r.status !== 0) throw new CezarLaunchError(`docker ${args[0]} failed (${r.status})`);
  return r.stdout;
}

export function realGit(args, { cwd }) {
  assert(Array.isArray(args), `realGit runs git with ${JSON.stringify(args)}, and every caller hands it the argument list the launcher built`);
  const r = spawnSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  assert(typeof r.stdout === "string", `realGit got ${typeof r.stdout} back from git, and runTake reads the fetched refs out of that text`);
  if (r.status !== 0) throw new CezarLaunchError(`git ${args.find((a) => !a.startsWith("-") && a !== "fetch.fsckObjects=true") ?? ""} failed (${r.status})`);
  return r.stdout;
}
