import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

export function repoFiles(pathspecs = [], root = process.cwd()) {
  assert(Array.isArray(pathspecs) && pathspecs.every((p) => typeof p === "string"), `repoFiles was asked to list ${JSON.stringify(pathspecs)} out of ${JSON.stringify(root)}, and the list is spread into git's argv after the -- separator — a value that is not a list of text is spread as its characters or throws, and the caller reads that as an empty tree`);
  assert(typeof root === "string" && root.length > 0, `repoFiles ran git in ${JSON.stringify(root)}, and an empty cwd runs git in the process's own directory — the file list would come from whichever tree the shell happened to be standing in`);
  const args = ["ls-files", "-z", "--cached", "--others", "--exclude-standard"];
  if (pathspecs.length > 0) args.push("--", ...pathspecs);
  const out = execFileSync("git", args, { cwd: root, encoding: "utf8" });
  return [...new Set(out.split("\0").filter(Boolean))].sort();
}

export function unaccounted(paths) {
  assert(Array.isArray(paths), `unaccounted was handed ${JSON.stringify(paths)} as the paths on disk that the commit does not hold, and the list is spread into a Set — a value that is not a list would be spread as its characters, or throw, instead of naming the leftovers`);
  assert(paths.every((p) => typeof p === "string" && p.length > 0), `unaccounted prints ${JSON.stringify(paths)} as a git add line for a human to run verbatim, and an empty entry leaves a gap in that line — the human runs what is printed, so a blank path is a path git refuses`);
  const list = [...new Set(paths)].sort();
  if (list.length === 0) return "";
  return `\n  on disk, not yet in the commit: git add ${list.join(" ")}`;
}
