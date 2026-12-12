import { spawnSync } from "node:child_process";
import { buildImage } from "./cezarimage-build.mjs";
import { CezarImageError } from "./cezarimage-shared.mjs";

function sh(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  if (r.status !== 0) throw new CezarImageError(`${cmd} ${args[0]} failed (${r.status})`);
  return r.stdout;
}

function dockerBuild(args) {
  const tag = args[args.indexOf("--tag") + 1];
  const r = spawnSync("docker", args, { stdio: "inherit" });
  if (r.status === 0) return;
  const why = r.status === null ? `could not run (${r.error?.code ?? r.signal})` : `exited ${r.status}`;
  throw new CezarImageError(`docker build of ${tag} ${why}: read the failing step docker printed above, fix what it names (the Dockerfile, a pin, or the fork tree), then rerun build.sh`);
}

function main(argv) {
  const [sha, tree, tag] = argv;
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
