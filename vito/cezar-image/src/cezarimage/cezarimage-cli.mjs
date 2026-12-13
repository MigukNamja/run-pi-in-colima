import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { buildImage } from "./cezarimage-build.mjs";
import { CezarImageError } from "./cezarimage-shared.mjs";

function sh(cmd, args) {
  assert(typeof cmd === "string", `sh runs ${typeof cmd}, and every caller shells git or the archive pipeline by name`);
  assert(Array.isArray(args), `sh runs ${typeof args} as argv, and the callers assemble it from a fixed command plus the tree and sha`);
  const r = spawnSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  if (r.status !== 0) throw new CezarImageError(`${cmd} ${args[0]} failed (${r.status})`);
  return r.stdout;
}

function dockerBuild(args) {
  assert(Array.isArray(args), `dockerBuild runs ${typeof args} as its docker argv, and buildArgs assembles that array`);
  assert(args.includes("--tag"), `dockerBuild builds ${JSON.stringify(args)}, and every caller passes buildArgs output whose --tag names the image the failure message quotes`);
  const tag = args[args.indexOf("--tag") + 1];
  const r = spawnSync("docker", args, { stdio: "inherit" });
  if (r.status === 0) return;
  const why = r.status === null ? `could not run (${r.error?.code ?? r.signal})` : `exited ${r.status}`;
  throw new CezarImageError(`docker build of ${tag} ${why}: read the failing step docker printed above, fix what it names (the Dockerfile, a pin, or the fork tree), then rerun build.sh`);
}

function main(argv) {
  assert(Array.isArray(argv), `main reads ${typeof argv} as argv, and the entry hands it process.argv.slice(2)`);
  const [sha, tree, tag] = argv;
  assert(sha === undefined || typeof sha === "string", `main received argv slot ${JSON.stringify(sha)}, and the usage check only fires for a missing sha or tree, never a non-string one`);
  if (!sha || !tree) {
    process.stderr.write("usage: build.sh <cezar-fork-sha> <cezar-fork-tree> [tag]\n");
    return 2;
  }
  try {
    const { args } = buildImage({
      tree, sha, tag,
      git: (dir, a) => sh("git", ["-C", dir, ...a]),
      run: (cmd, a) => sh(cmd, a),
      docker: dockerBuild,
    });
    process.stdout.write(`built ${args[args.indexOf("--tag") + 1]}\n`);
    return 0;
  } catch (err) {
    if (!(err instanceof CezarImageError)) throw err;
    process.stderr.write(`${err.message}\n`);
    return 1;
  }
}

process.exit(main(process.argv.slice(2)));
