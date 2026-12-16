#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { configuredUrl } from "./zanitymodel.mjs";

const FLAG = "zanity-sem";
const LAYER = "semantic";
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const UNAVAILABLE = 74;
const TIMEOUT_SECS = 120;
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];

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

export const reapGroup = (child) => {
  const pid = child?.pid;
  assert(pid === undefined || pid === null || (Number.isInteger(pid) && pid > 0), `reapGroup signals the process group -${JSON.stringify(pid)} of the pass's child, and a pid that is neither a positive whole number nor the absence of one negates onto a process this commit does not own`);
  if (!Number.isInteger(pid) || pid <= 0) return "no-child";
  try {
    process.kill(-pid, "SIGKILL");
    return "signalled";
  } catch (e) {
    assert(e?.code === "ESRCH", `the group kill of ${pid} came back ${JSON.stringify(e?.code ?? String(e))}, and a group that is neither gone nor signalled is a pass still running past the commit — the bound signals one process, and that one's group is the whole of what it started`);
    return "already-gone";
  }
};

const guardPass = (child, done) => {
  assert(child !== undefined && child !== null, `guardPass was handed ${JSON.stringify(child)} as the pass it stands in for the terminal, and nothing there can be reaped when the committer interrupts`);
  assert(typeof done === "function", `guardPass was handed ${JSON.stringify(done)} as the question of whether the pass already ended, and anything else answers a signal by reaping a group that is gone`);
  assert(SIGNALS.length > 0 && SIGNALS.every((x) => typeof x === "string"), `guardPass stands in for the terminal in front of ${JSON.stringify(SIGNALS)}, and a list that is empty or holds something other than text installs no handler at all`);
  let onExit = null;
  let onSignal = null;
  onExit = () => {
    if (!done()) reapGroup(child);
  };
  onSignal = (sig) => {
    if (!done()) reapGroup(child);
    process.removeAllListeners(sig);
    process.kill(process.pid, sig);
  };
  process.once("exit", onExit);
  for (const x of SIGNALS) process.on(x, onSignal);
  return () => {
    process.off("exit", onExit);
    for (const x of SIGNALS) process.off(x, onSignal);
  };
};

function boundedPass({ zanity, args, snapshot, store, secs }) {
  assert(typeof zanity === "string" && zanity !== "", `boundedPass execs ${JSON.stringify(zanity)} as the zanity binary, and an empty one runs nothing`);
  assert(typeof snapshot === "string" && snapshot !== "", `boundedPass ran ${JSON.stringify(zanity)} in ${JSON.stringify(snapshot)}, and an empty directory runs it in whichever one the commit happens to be in`);
  assert(Array.isArray(args) && args.length > 0, `boundedPass handed ${JSON.stringify(args)} to zanity as argv, and an empty argv would ask it to judge nothing`);
  assert(Number.isInteger(secs) && secs > 0, `boundedPass bounded the run with ${JSON.stringify(secs)} seconds, which is not a bound`);
  assert(store.startsWith("/"), `boundedPass pointed the store at ${JSON.stringify(store)}, and a store inside the snapshot is thrown away with it, so every commit would pay the cold cost`);
  return new Promise((resolve) => {
    const child = spawn(zanity, args, { cwd: snapshot, detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ZANITY_STORE: store } });
    const out = [];
    const err = [];
    const [so, se] = [child.stdio[1], child.stdio[2]];
    let timedOut = false;
    let settled = false;
    let timer = null;
    const release = guardPass(child, () => settled);
    const finish = (status, signal, error) => {
      assert(status === null || Number.isInteger(status), `the pass ${child.pid} settled on status ${JSON.stringify(status)}, which is neither an exit code nor the absence of one, so a run that produced no number would read as a verdict`);
      assert(signal === null || typeof signal === "string", `the pass ${child.pid} settled on signal ${JSON.stringify(signal)}, and a signal that is neither null nor text names no way the run ended`);
      assert(error === null || error instanceof Error, `the pass ${child.pid} settled on error ${JSON.stringify(error)}, and an error that is not one hides why the binary never ran`);
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      release();
      resolve({ status, signal, error, timedOut, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() });
    };
    so.on("data", (d) => out.push(d));
    se.on("data", (d) => err.push(d));
    timer = setTimeout(() => {
      timedOut = true;
      reapGroup(child);
      so.destroy();
      se.destroy();
      child.once("exit", () => finish(null, null, null));
    }, secs * 1000);
    child.on("error", (e) => finish(null, null, e));
    child.on("close", (code, sig) => finish(code, sig, null));
  });
}

export async function semanticRun({ zanity, snapshot, store, files, secs }) {
  assert(typeof zanity === "string" && zanity !== "", `semanticRun ran ${JSON.stringify(zanity)} as the zanity binary, and an empty one runs nothing`);
  assert(Array.isArray(files) && files.length > 0, `semanticRun was handed ${JSON.stringify(files)} to embed, and an empty list would send zanity over the whole tree`);
  assert(Number.isInteger(secs) && secs > 0, `semanticRun bounded the run with ${JSON.stringify(secs)} seconds, which is not a bound`);
  assert(store.startsWith("/"), `semanticRun pointed the store at ${JSON.stringify(store)}, and a store inside the snapshot is thrown away with it, so every commit would pay the cold cost`);
  const r = await boundedPass({ zanity, args: ["check", ...files, "--production", "--semantic", "--fail-on", "error"], snapshot, store, secs });
  const named = `${files.length} staged file(s)`;
  print(r.stdout);
  print(r.stderr);
  if (r.error || r.signal || r.timedOut) say(`SKIP — zanity did not answer within ${secs}s over the ${named}, so no ${LAYER} judgement was made`);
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
    await semanticRun({ zanity, snapshot, store, files, secs: TIMEOUT_SECS });
  }
} catch (e) {
  say(`SKIP — ${message(e)}; the ${LAYER} layer decided nothing, and a model layer never refuses a commit`);
}