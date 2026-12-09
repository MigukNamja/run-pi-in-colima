import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tsxSkipOption } from "../../../harness/lib/tsx-runtime.mjs";

const tsxSkip = tsxSkipOption();
const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const EXTENSION = pathToFileURL(resolve(ROOT, ".pi", "extensions", "onedit.ts")).href;
let repo;

const DRIVER = `
import { spawn } from "node:child_process";
const m = await import(${JSON.stringify(EXTENSION)});
const [cwd, scenario] = process.argv.slice(1);
const handlers = {};
const spawned = [];
const pi = {
  on: (name, fn) => { handlers[name] = fn; },
  exec: (command, args, o = {}) => new Promise((done, fail) => {
    spawned.push(command);
    const child = spawn(command, args, { cwd: o.cwd, signal: o.signal });
    let stdout = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.on("error", fail);
    child.on("close", (code) => done({ stdout, code }));
  }),
};
const hang = { name: "hang", run: () => new Promise(() => {}) };
const counted = { name: "counted", run: async () => { counted.calls++; return ""; } };
counted.calls = 0;
const options = scenario === "hang" ? { checks: [hang], boundMs: 300 } : scenario === "idle" ? { checks: [counted] } : {};
m.createOnedit(pi, options);
const ctx = { cwd, signal: undefined };
await handlers.session_start({}, ctx);
const { writeFileSync, mkdirSync } = await import("node:fs");
const { join } = await import("node:path");
if (scenario === "comment") writeFileSync(join(cwd, "a.mjs"), "// why\\nexport const a = 1;\\n");
if (scenario === "clean") writeFileSync(join(cwd, "b.mjs"), "export const b = 1;\\n");
if (scenario === "scratch") { mkdirSync(join(cwd, ".scratch"), { recursive: true }); writeFileSync(join(cwd, ".scratch", "c.mjs"), "// why\\nexport const c = 1;\\n"); }
if (scenario === "hang") writeFileSync(join(cwd, "d.mjs"), "export const d = 1;\\n");
const before = spawned.length;
const event = { toolName: scenario === "comment" || scenario === "scratch" ? "bash" : "edit", content: [{ type: "text", text: "ok" }] };
const started = Date.now();
const result = await handlers.tool_result(event, ctx);
console.log(JSON.stringify({ result, ms: Date.now() - started, extra: spawned.length - before, calls: counted.calls }));
process.exit(0);
`;

function drive(scenario) {
  const r = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", DRIVER, "--", repo, scenario], { encoding: "utf8", cwd: ROOT });
  assert.equal(r.status, 0, `driver failed: ${r.stderr}`);
  return JSON.parse(r.stdout.trim().split("\n").pop());
}

function git(...args) {
  const r = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
}

function freshRepo() {
  if (repo) rmSync(repo, { recursive: true, force: true });
  repo = mkdtempSync(join(tmpdir(), "onedit-"));
  git("init", "-q");
  writeFileSync(join(repo, "seed.mjs"), "export const seed = 1;\n");
  mkdirSync(join(repo, "tmp"));
  git("add", ".");
  git("-c", "user.email=a@b", "-c", "user.name=n", "commit", "-qm", "seed");
}

before(freshRepo);
after(() => rmSync(repo, { recursive: true, force: true }));

test("a comment written through a bash result gets a note", tsxSkip, () => {
  freshRepo();
  const { result } = drive("comment");
  const text = result.content.at(-1).text;
  assert.equal(result.content.length, 2);
  assert.match(text, /\[comments\]/);
  assert.match(text, /a\.mjs/);
  assert.match(text, /gate refuses/);
});

test("a clean edit leaves its result unchanged", tsxSkip, () => {
  freshRepo();
  assert.equal(drive("clean").result, undefined);
});

test("a file under .scratch/ is not checked", tsxSkip, () => {
  freshRepo();
  const out = drive("scratch");
  assert.equal(out.result, undefined);
  assert.equal(out.extra, 1);
});

test("a tool call that changed nothing spawns no checker", tsxSkip, () => {
  freshRepo();
  const out = drive("idle");
  assert.equal(out.result, undefined);
  assert.equal(out.calls, 0);
});

test("a hung checker is cut off at the bound and the result is unchanged", tsxSkip, () => {
  freshRepo();
  const out = drive("hang");
  assert.equal(out.result, undefined);
  assert.ok(out.ms < 3000, `took ${out.ms} ms`);
});
