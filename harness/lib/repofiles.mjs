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

export function trackedUnder(pathspecs, root) {
  assert(Array.isArray(pathspecs) && pathspecs.length > 0, `trackedUnder was asked what the index holds under ${JSON.stringify(pathspecs)} in ${JSON.stringify(root)}, and git ls-files with no pathspec lists the whole tree — a caller counting files would read the repo's answer about paths it never asked about`);
  assert(pathspecs.every((p) => typeof p === "string" && p.length > 0), `trackedUnder was asked what the index holds under ${JSON.stringify(pathspecs)}, and the pathspecs are spread into git's argv after the -- separator — a blank or non-text entry is spread as its characters and git answers for a path nobody named`);
  assert(typeof root === "string" && root.length > 0, `trackedUnder ran git in ${JSON.stringify(root)}, and an empty cwd runs git in the process's own directory — the inventory would come from whichever tree the shell happened to be standing in`);
  const listed = execFileSync("git", ["ls-files", "--", ...pathspecs], { cwd: root, encoding: "utf8" });
  const paths = listed.split("\n").filter(Boolean);
  assert(paths.every((p) => !p.startsWith("/")), `trackedUnder listed ${JSON.stringify(paths.find((p) => p.startsWith("/")))} as an absolute path, and callers match each entry against the pathspecs and its own root — an absolute entry matches no pathspec and the caller reads the path as untracked`);
  return paths;
}

export function trackedCountsUnder(pathspecs, root) {
  assert(Array.isArray(pathspecs) && pathspecs.length > 0, `trackedCountsUnder was asked how many tracked files sit at or under ${JSON.stringify(pathspecs)} of ${JSON.stringify(root)}, and git ls-files with no pathspec answers for the whole tree — a caller reading the count of a path would read the repo's answer about a path nobody named`);
  assert(typeof root === "string" && root.length > 0, `trackedCountsUnder ran git in ${JSON.stringify(root)}, and an empty cwd runs git in the process's own directory — the counts would describe whichever tree the shell happened to be standing in`);
  const asked = [...new Set(pathspecs)];
  const counts = new Map(asked.map((p) => [p, 0]));
  for (const line of trackedUnder(asked, root)) {
    const owned = asked.filter((p) => line === p || line.startsWith(`${p}/`));
    for (const p of owned) counts.set(p, counts.get(p) + 1);
  }
  assert(counts.size === asked.length, `trackedCountsUnder returned ${counts.size} counts for the ${asked.length} pathspecs asked of it, so a caller's counts.get() reads undefined where a path holding nothing must read 0`);
  return counts;
}

export function unaccounted(paths) {
  assert(Array.isArray(paths), `unaccounted was handed ${JSON.stringify(paths)} as the paths on disk that the commit does not hold, and the list is spread into a Set — a value that is not a list would be spread as its characters, or throw, instead of naming the leftovers`);
  assert(paths.every((p) => typeof p === "string" && p.length > 0), `unaccounted prints ${JSON.stringify(paths)} as a git add line for a human to run verbatim, and an empty entry leaves a gap in that line — the human runs what is printed, so a blank path is a path git refuses`);
  const list = [...new Set(paths)].sort();
  if (list.length === 0) return "";
  return `\n  on disk, not yet in the commit: git add ${list.join(" ")}`;
}
