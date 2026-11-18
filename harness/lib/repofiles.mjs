import { execFileSync } from "node:child_process";

export function repoFiles(pathspecs = [], root = process.cwd()) {
  const args = ["ls-files", "-z", "--cached", "--others", "--exclude-standard"];
  if (pathspecs.length > 0) args.push("--", ...pathspecs);
  const out = execFileSync("git", args, { cwd: root, encoding: "utf8" });
  return [...new Set(out.split("\0").filter(Boolean))].sort();
}

export function unaccounted(paths) {
  const list = [...new Set(paths)].sort();
  if (list.length === 0) return "";
  return `\n  on disk, not yet in the commit: git add ${list.join(" ")}`;
}
