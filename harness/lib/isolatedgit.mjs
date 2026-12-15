import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

export function isolatedGit(args, cwd) {
  assert(
    Array.isArray(args) && args.every((a) => typeof a === "string"),
    `isolatedGit ran git with ${JSON.stringify(args)}, and the list is the argv after the subcommand — a value that is not a list of text is spread as its characters, and git reads the first one as a subcommand`,
  );
  assert(
    typeof cwd === "string" && cwd.length > 0,
    `isolatedGit ran git in ${JSON.stringify(cwd)}, and an empty cwd runs it in the process's own directory — the init and the commit would land in whichever tree the runner happened to be standing in`,
  );
  return spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  });
}