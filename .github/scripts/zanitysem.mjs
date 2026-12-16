#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { configuredUrl } from "./zanitymodel.mjs";

const FLAG = "zanity-sem";
const LAYER = "semantic";
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const UNAVAILABLE = 74;
const TIMEOUT_SECS = 120;

const say = (text) => {
  assert(typeof text === "string" && text !== "", `say was handed ${JSON.stringify(text)}, and a line that says nothing reads as a pass`);
  const line = `${FLAG}: ${text}\n`;
  assert(line.startsWith(`${FLAG}: `) && line.endsWith("\n"), `say built ${JSON.stringify(line)}, which is not one ${FLAG} line ending in a newline`);
  process.stdout.write(line);
};

const message = (e) => {
  assert(typeof e?.message === "string" && e.message !== "", `message caught ${JSON.stringify(e)}, and a skip that names nothing reads as a pass`);
  const first = String(e.message).split("\n")[0];
  assert(first !== "", `message took the first line of ${JSON.stringify(e.message)} and got nothing, so the skip would name no reason`);
  return first;
};

function option(name) {
  assert(typeof name === "string" && name.startsWith("--"), `option was asked for ${JSON.stringify(name)}, which is no flag this script reads`);
  const at = process.argv.indexOf(name);
  const value = at < 0 ? "" : process.argv[at + 1] ?? "";
  assert(value !== "" && !value.startsWith("--"), `${FLAG} was asked for ${name}, and the command line ${JSON.stringify(process.argv.slice(2))} carries no value for it`);
  return value;
}

export function stagedPaths(root) {
  assert(typeof root === "string" && root !== "", `stagedPaths asked git for the staged paths of ${JSON.stringify(root)}, and an empty root asks it of whichever directory this process happens to be in`);
  const head = spawnSync("git", ["rev-parse", "--verify", "-q", "HEAD"], { cwd: root, encoding: "utf8" }).stdout?.trim() ?? "";
  const out = execFileSync("git", ["diff", "--cached", "--name-only", "--diff-filter=ACMR", head || EMPTY_TREE], { cwd: root, encoding: "utf8" });
  const paths = out.split("\n").map((p) => p.trim()).filter((p) => p !== "");
  assert(paths.every((p) => !p.startsWith("/")), `stagedPaths read ${JSON.stringify(paths)} out of ${root}, and an absolute path is not one git stages relative to its root`);
  assert.equal(new Set(paths).size, paths.length, `stagedPaths read ${paths.length} staged paths under ${JSON.stringify(root)} but only ${new Set(paths).size} differ, so one file would be embedded twice`);
  return paths;
}

export function excluded(root) {
  assert(typeof root === "string" && root !== "", `excluded read the exclude list of ${JSON.stringify(root)}, and an empty root reads the zanity.toml of whichever directory this process is in`);
  const patterns = [...readToml(root).matchAll(/^exclude\s*=\s*\[([\s\S]*?)\]/gm)].flatMap((m) =>
    [...m[1].matchAll(/"([^"]*)"/g)].map((q) => q[1]).filter((p) => p !== ""),
  );
  assert(patterns.every((p) => !/\s/.test(p)), `excluded read ${JSON.stringify(patterns)} out of ${join(root, "zanity.toml")}, and a pattern holding a space is a misreading of the file, not a path`);
  return patterns;
}

const readToml = (root) => {
  assert(typeof root === "string" && root !== "", `readToml read ${JSON.stringify(root)}, and an empty root reads whichever directory this process is in`);
  const text = existsSync(join(root, "zanity.toml")) ? readFileSync(join(root, "zanity.toml"), "utf8") : "";
  assert(typeof text === "string", `readToml read ${JSON.stringify(root)} into ${JSON.stringify(text)}, which is not text`);
  return text;
};

const translate = (pattern) => {
  assert(typeof pattern === "string" && pattern !== "", `translate was asked to turn ${JSON.stringify(pattern)} into a pattern, and an empty one matches no path`);
  const body = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replaceAll("**", "@@GLOBSTAR@@")
    .replaceAll("*", "[^/]*")
    .replaceAll("@@GLOBSTAR@@", ".*");
  assert(typeof body === "string" && body !== "", `translate turned ${JSON.stringify(pattern)} into ${JSON.stringify(body)}, which is no pattern at all`);
  return body;
};

const matches = (pattern, path) => {
  assert(typeof pattern === "string" && pattern !== "", `matches asked whether ${JSON.stringify(path)} is excluded by ${JSON.stringify(pattern)}, which is no pattern at all`);
  assert(typeof path === "string" && path !== "", `matches asked whether ${JSON.stringify(path)} is excluded, and an empty path is not a file`);
  const bare = pattern.endsWith("/") ? pattern.slice(0, -1) : pattern;
  return path === pattern || path === bare || path.startsWith(`${bare}/`) || (pattern.includes("*") && new RegExp(`^${translate(pattern)}$`).test(path));
};

export const checked = (path, patterns) => {
  assert(typeof path === "string" && path !== "", `checked judged ${JSON.stringify(path)}, and an empty path is no file this commit stages`);
  assert(Array.isArray(patterns), `checked judged ${JSON.stringify(path)} against ${JSON.stringify(patterns)}, which is not the exclude list`);
  return !patterns.some((p) => matches(p, path));
};

const print = (text) => {
  assert(text === undefined || text === null || typeof text === "string", `print was handed ${JSON.stringify(text)}, which is neither text nor nothing`);
  const body = String(text ?? "").trimEnd();
  assert(typeof body === "string", `print trimmed ${JSON.stringify(text)} into ${JSON.stringify(body)}, which is not text a committer can read`);
  if (body === "") return true;
  for (const row of body.split("\n")) process.stdout.write(`   ${row}\n`);
  return true;
};

const verdictLine = (rc, named) => {
  assert(Number.isInteger(rc), `verdictLine ranked exit ${JSON.stringify(rc)}, and a code that is not a number has no meaning to a committer`);
  assert(typeof named === "string" && named !== "", `verdictLine described a run over ${JSON.stringify(named)}, which names no files`);
  if (rc === 0) return `ran --production --semantic over the ${named}; nothing at error severity`;
  if (rc === 1) return `reported over the ${named}; the ${LAYER} layer reports and never refuses, and the pass above already refuses an error`;
  if (rc === UNAVAILABLE) return `SKIP — the ${LAYER} server did not answer over the ${named}, so no judgement was made`;
  return `SKIP — zanity exited ${rc} over the ${named}, so no judgement was made`;
};

function killBoundedGroup(pid, signal) {
  assert(Number.isInteger(pid) && pid > 0, `killBoundedGroup signals the group -${pid} the bounded run made its own through detached, and a pid that is not a positive whole number negates onto an arbitrary group, so the run's descendants outlive the bound and keep running against the tree`);
  assert(signal === "SIGKILL", `killBoundedGroup signals ${JSON.stringify(pid)}'s group with ${JSON.stringify(signal)}, and only SIGKILL ends a hung run: a signal its child may ignore leaves the descendants alive after the bound and after the SKIP`);
  try {
    process.kill(-pid, signal);
  } catch (e) {
    if (e.code !== "ESRCH") process.stderr.write(`zanity-sem: could not signal the group -${pid} with ${signal}: ${e.message}; a run that hit its bound refuses nothing, so this names the leak instead of throwing past the SKIP`);
  }
}

export function semanticRun({ zanity, snapshot, store, files, secs }) {
  assert(typeof zanity === "string" && zanity !== "", `semanticRun ran ${JSON.stringify(zanity)} as the zanity binary, and an empty one runs nothing`);
  assert(Array.isArray(files) && files.length > 0, `semanticRun was handed ${JSON.stringify(files)} to embed, and an empty list would send zanity over the whole tree`);
  assert(Number.isInteger(secs) && secs > 0, `semanticRun bounded the run with ${JSON.stringify(secs)} seconds, which is not a bound`);
  assert(store.startsWith("/"), `semanticRun pointed the store at ${JSON.stringify(store)}, and a store inside the snapshot is thrown away with it, so every commit would pay the cold cost`);
  const r = spawnSync(zanity, ["check", ...files, "--production", "--semantic", "--fail-on", "error"], {
    cwd: snapshot,
    encoding: "utf8",
    timeout: secs * 1000,
    detached: true,
    env: { ...process.env, ZANITY_STORE: store },
  });
  if (r.pid && (r.signal || r.error?.code === "ETIMEDOUT")) killBoundedGroup(r.pid, "SIGKILL");
  const named = `${files.length} staged file(s)`;
  print(r.stdout);
  print(r.stderr);
  if (r.error || r.signal) say(`SKIP — zanity did not answer within ${secs}s over the ${named}, so no ${LAYER} judgement was made`);
  else say(verdictLine(r.status ?? -1, named));
  return 0;
}

try {
  const root = process.cwd();
  const snapshot = option("--snapshot");
  const zanity = option("--zanity");
  assert(existsSync(snapshot), `${FLAG} was handed the snapshot ${JSON.stringify(snapshot)}, which is not a directory, so the staged content cannot be judged`);
  assert(existsSync(zanity), `${FLAG} was handed ${JSON.stringify(zanity)} as the zanity binary, and it is not there`);
  const patterns = excluded(snapshot);
  const files = stagedPaths(root).filter((f) => existsSync(join(snapshot, f)) && checked(f, patterns));
  if (files.length === 0) say(`SKIP — this commit stages no file the ${LAYER} layer checks, so nothing was embedded`);
  else if (configuredUrl(readToml(snapshot), LAYER) === "") say(`SKIP — no [${LAYER}] url in zanity.toml, so this layer never probes a server`);
  else {
    const store = join(root, "tmp", "zanity", "store.db");
    mkdirSync(dirname(store), { recursive: true });
    semanticRun({ zanity, snapshot, store, files, secs: TIMEOUT_SECS });
  }
} catch (e) {
  say(`SKIP — ${message(e)}; the ${LAYER} layer decided nothing, and a model layer never refuses a commit`);
}