import assert from "node:assert/strict";
import { manifestFail, manifestGit } from "./manifest.mjs";

function requireRead(label, result) {
  assert(typeof label === "string" && label.length > 0, `the refusal names the read that failed, and one without a label tells the operator it cannot read the  changes`);
  assert(typeof result?.stderr === "string", `git's own words follow the refusal for the ${label ?? "read"} read, and a result with no stderr leaves the operator nothing to fetch a ref with`);
  const { status, stderr } = result;
  if (status !== 0) manifestFail(`cannot read the ${label} changes (${stderr.trim() || `git exited ${status}`})`);
}

function statusRows(out, label) {
  assert(typeof out === "string", `the ${label} read answers in lines of status and path, and ${typeof out} carries neither, so no path of the change can be told from one the tree still holds`);
  const rows = out.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => {
    const tab = line.indexOf("\t");
    assert(tab > 0, `git's ${label} line ${JSON.stringify(line)} separates the status from the path with a tab, and a line without one names a change whose status and path cannot be told apart`);
    return { status: line.slice(0, tab), path: line.slice(tab + 1).trim() };
  });
  assert(rows.every(({ status, path }) => status.length > 0 && path.length > 0), `every ${label} row carries a status and a path, and a row with a blank half is a change the planner would classify as nothing`);
  return rows;
}

function untrackedRows(out, label) {
  assert(typeof out === "string", `the ${label} read answers in file names, and ${typeof out} answers in nothing the planner can classify`);
  const rows = out.split("\n").map((line) => line.trim()).filter(Boolean);
  assert(rows.every((path) => !path.includes("\t")), `the ${label} read lists plain file names, and a tab inside ${JSON.stringify(rows.find((path) => path.includes("\t")))} is a status line the untracked read does not carry`);
  return rows.map((path) => ({ status: "?", path }));
}

export function touchedPaths(root, base) {
  assert(root?.length > 0, `git is run in ${JSON.stringify(root)}, the tree the operator asked to scope, and an empty root diffs the directory the runner stands in`);
  assert(typeof base === "string" && base.length > 0, `the diff is taken against ${JSON.stringify(base)}...HEAD, and a base that is not a ref makes git fail or answer for an empty range, which scopes the run to nothing`);
  const range = manifestGit(root, ["diff", "--name-status", "--no-renames", `${base}...HEAD`]);
  if (range.status !== 0) {
    manifestFail(`cannot read the diff against ${base} (${range.stderr.trim() || `git diff exited ${range.status}`}) — fetch the base ref, or run with --all`);
  }
  const worktree = manifestGit(root, ["diff", "--name-status", "--no-renames", "HEAD"]);
  const untracked = manifestGit(root, ["ls-files", "--others", "--exclude-standard"]);
  requireRead("worktree", worktree);
  requireRead("untracked", untracked);
  const changed = [...statusRows(range.stdout, "range"), ...statusRows(worktree.stdout, "worktree")];
  const rows = [...changed, ...untrackedRows(untracked.stdout, "untracked")];
  const deleted = new Set(changed.filter(({ status }) => status.startsWith("D")).map(({ path }) => path));
  const listed = new Set(rows.map(({ path }) => path));
  assert([...deleted].every((path) => listed.has(path)), `every path git reports deleted is in the touched list too, and one left out is planned as a file the tree still holds`);
  return { range: `${base}...HEAD`, paths: [...new Set(rows.map(({ path }) => path))].sort(), deleted };
}
