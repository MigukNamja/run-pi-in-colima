import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => { stdout += d; }); child.stderr.on("data", (d) => { stderr += d; });
    child.on("error", fail);
    child.on("close", (code) => done({ stdout, stderr, code }));
  }),
};
const hang = { name: "hang", run: () => new Promise(() => {}) };
const counted = { name: "counted", run: async () => { counted.calls++; return ""; } };
counted.calls = 0;
const options = scenario === "hang" ? { checks: [hang], boundMs: 300 } : scenario === "idle" || scenario === "provision" ? { checks: [counted] } : {};
m.createOnedit(pi, options);
const ctx = { cwd, signal: undefined };
await handlers.session_start({}, ctx);
const { writeFileSync, mkdirSync } = await import("node:fs");
const { join } = await import("node:path");
if (scenario === "comment") writeFileSync(join(cwd, "a.mjs"), "// why\\nexport const a = 1;\\n");
if (scenario === "zanity") writeFileSync(join(cwd, "e.mjs"), "export const e = 1;\\n");
if (scenario === "clean") writeFileSync(join(cwd, "b.mjs"), "export const b = 1;\\n");
if (scenario === "scratch") { mkdirSync(join(cwd, ".scratch"), { recursive: true }); writeFileSync(join(cwd, ".scratch", "c.mjs"), "// why\\nexport const c = 1;\\n"); }
if (scenario === "provision") { mkdirSync(join(cwd, ".node_modules.provision.xqbEB5", "nm"), { recursive: true }); writeFileSync(join(cwd, ".node_modules.provision.xqbEB5", "nm", "a.mjs"), "// why\\nexport const a = 1;\\n"); }
if (scenario === "hang") writeFileSync(join(cwd, "d.mjs"), "export const d = 1;\\n");
if (scenario === "staged") {
  const pkg = join(cwd, "tmp", ".node_modules.provision.abc123", "nm", "left-pad");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "index.js"), "// why\\n");
}
const before = spawned.length;
const event = { toolName: scenario === "comment" || scenario === "scratch" ? "bash" : "edit", content: [{ type: "text", text: "ok" }] };
const started = Date.now();
const result = await handlers.tool_result(event, ctx);
console.log(JSON.stringify({ result, ms: Date.now() - started, extra: spawned.length - before, calls: counted.calls}));
process.exit(0);
`;

function drive(scenario, env = {}) {
  const r = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", DRIVER, "--", repo, scenario], { encoding: "utf8", cwd: ROOT, env: { ...process.env, ...env } });
  assert.equal(r.status, 0, `driver failed: ${r.stderr}`);
  return JSON.parse(r.stdout.trim().split("\n").pop());
}

const ERROR_FINDING = '[{"path":"e.mjs","line":2,"severity":"error","rule":"assertion-density","message":"it needs two assertions","fix":"assert the contract"}]';
const WARNING_FINDING = '[{"path":"e.mjs","line":2,"severity":"warning","rule":"recursion","message":"it recurses","fix":"unroll it"}]';

function zanityStub(findings) {
  const dir = mkdtempSync(join(tmpdir(), "onedit-zanity-"));
  writeFileSync(
    join(dir, "zanity"),
    `#!/usr/bin/env bash
case "$*" in *--json*) echo '${findings}' ;; esac
exit 1
`,
  );
  chmodSync(join(dir, "zanity"), 0o755);
  return { path: dir, env: { PATH: `${dir}:${process.env.PATH}` } };
}

function git(words) {
  const r = spawnSync("git", words, { cwd: repo, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
}

function freshRepo() {
  if (repo) rmSync(repo, { recursive: true, force: true });
  repo = mkdtempSync(join(tmpdir(), "onedit-"));
  git(["init", "-q"]);
  writeFileSync(join(repo, "seed.mjs"), "export const seed = 1;\n");
  mkdirSync(join(repo, "tmp"));
  git(["add", "."]);
  git(["-c", "user.email=a@b", "-c", "user.name=n", "commit", "-qm", "seed"]);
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
  const lead = "\n\non-edit checks found problems in what you just changed; fix them now, the gate refuses them later:\n";
  assert.ok(text.startsWith(lead), "#2035 the under-cap note keeps its exact lead; reformatting it would change every note");
});

test("a clean edit leaves its result unchanged", tsxSkip, () => {
  freshRepo();
  assert.equal(drive("clean").result, undefined);
});

test("a --production error is reported with no baseline to compare against", tsxSkip, () => {
  freshRepo();
  const stub = zanityStub(ERROR_FINDING);
  try {
    const { result } = drive("zanity", stub.env);
    const text = result.content.at(-1).text;
    assert.match(text, /\[zanity\]/);
    assert.match(text, /e\.mjs:2 assertion-density/);
  } finally {
    rmSync(stub.path, { recursive: true, force: true });
  }
});

test("a warning the baseline does not hold is not the on-edit layer's to report", tsxSkip, () => {
  freshRepo();
  const stub = zanityStub(WARNING_FINDING);
  try {
    assert.equal(drive("zanity", stub.env).result, undefined, "with no baseline the inherited backlog is not this commit's to carry");
  } finally {
    rmSync(stub.path, { recursive: true, force: true });
  }
});

test("a file under .scratch/ is not checked", tsxSkip, () => {
  freshRepo();
  const out = drive("scratch");
  assert.equal(out.result, undefined);
  assert.equal(out.extra, 1);
});

test("a staged dependency tree under tmp/ is not checked", tsxSkip, () => {
  freshRepo();
  const out = drive("staged");
  assert.equal(out.result, undefined);
  assert.equal(out.extra, 1);
});

test("#2035: a node_modules provision staging tree is not the agent's work, whatever the ignore file says", tsxSkip, () => {
  freshRepo();
  const out = drive("provision");
  assert.equal(out.result, undefined, "the staging copy of every dependency must not produce a note");
  assert.equal(out.calls, 0, "no checker may run over a staging tree");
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

const SETTLE_DRIVER = `
import { spawn } from "node:child_process";
import { writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
const m = await import(${JSON.stringify(EXTENSION)});
const [cwd, scenario, script] = process.argv.slice(1);
const handlers = {};
let steps = 0;
const pi = {
  on: (name, fn) => { handlers[name] = fn; },
  exec: (command, args, o = {}) => new Promise((done, fail) => {
    if (args.includes("--only")) steps++;
    const child = spawn(command, args, { cwd: o.cwd, signal: o.signal });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => { stdout += d; }); child.stderr.on("data", (d) => { stderr += d; });
    child.on("error", fail);
    child.on("close", (code) => done({ stdout, stderr, code }));
  }),
};
m.createOnedit(pi, { settle: { script, steps: ["depgraph", "health"], enabled: scenario !== "off" } });
const ctx = { cwd, signal: undefined };
const settle = () => handlers.agent_before_settle({ entries: [] }, ctx);
const results = [];
if (scenario !== "clean") {
  writeFileSync(join(cwd, "a.mjs"), "import './b.mjs';\\n");
  writeFileSync(join(cwd, "b.mjs"), "import './a.mjs';\\n");
}
results.push(await settle());
if (scenario === "three") {
  for (const n of [1, 2]) { appendFileSync(join(cwd, "a.mjs"), "export const n" + n + " = 1;\\n"); results.push(await settle()); }
}
console.log(JSON.stringify({ results, steps }));
process.exit(0);
`;

function driveSettle(scenario) {
  freshRepo();
  const script = join(mkdtempSync(join(tmpdir(), "onedit-stub-")), "stub.sh");
  writeFileSync(script, `#!/usr/bin/env bash
step="$2"
if [ "$step" = depgraph ] && git show "$VERIFY_HEAD:b.mjs" 2>/dev/null | grep -q a.mjs; then echo "   FAIL depgraph: cycle a.mjs -> b.mjs -> a.mjs"; exit 1; fi
if [ "$step" = health ]; then exit 3; fi
exit 0
`);
  const r = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", SETTLE_DRIVER, "--", repo, scenario, script], { encoding: "utf8", cwd: ROOT });
  assert.equal(r.status, 0, `driver failed: ${r.stderr}`);
  return JSON.parse(r.stdout.trim().split("\n").pop());
}

test("an uncommitted import cycle continues the agent with the depgraph finding", tsxSkip, () => {
  const { results } = driveSettle("cycle");
  assert.equal(results[0].continue, true);
  assert.match(results[0].entries[0].content, /\[depgraph\][\s\S]*cycle a\.mjs/);
  assert.doesNotMatch(results[0].entries[0].content, /\[health\]/);
});

test("a clean tree yields nothing and runs no step", tsxSkip, () => {
  const { results, steps } = driveSettle("clean");
  assert.equal(results[0], null);
  assert.equal(steps, 0);
});

test("the third settle with findings appends them without continuing", tsxSkip, () => {
  const { results } = driveSettle("three");
  assert.equal(results[0].continue, true);
  assert.equal(results[1].continue, true);
  assert.equal(results[2].continue, undefined);
  assert.match(results[2].entries[0].content, /\[depgraph\]/);
});

test("with the flag off the turn-end check does nothing", tsxSkip, () => {
  const { results, steps } = driveSettle("off");
  assert.equal(results[0], null);
  assert.equal(steps, 0);
});

const SETTLE_ENV_DRIVER = `
const m = await import(${JSON.stringify(pathToFileURL(resolve(ROOT, ".pi", "extensions", "onedit", "settle.ts")).href)});
const [cwd] = process.argv.slice(1);
console.log(JSON.stringify(m.settleEnabled(cwd)));
`;

function driveSettleEnv() {
  freshRepo();
  writeFileSync(join(repo, "tmp", "ticket.md"), "#1 ticket\n");
  const base = { ...process.env };
  delete base.ONEDIT_SETTLE;
  delete base.CEZ_TASK_ID;
  const verdict = {};
  for (const [key, mark] of [["ticket", {}], ["cezar", { CEZ_TASK_ID: "run-1" }], ["forced", { CEZ_TASK_ID: "run-1", ONEDIT_SETTLE: "1" }], ["killed", { CEZ_TASK_ID: "run-1", ONEDIT_SETTLE: "0" }]]) {
    const r = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", SETTLE_ENV_DRIVER, "--", repo], { encoding: "utf8", cwd: ROOT, env: { ...base, ...mark } });
    assert.equal(r.status, 0, `driver failed: ${r.stderr}`);
    verdict[key] = JSON.parse(r.stdout.trim().split("\n").pop());
  }
  return verdict;
}

test("the settle judge stays off in a Cezar task run that carries a ticket", tsxSkip, () => {
  const verdict = driveSettleEnv();
  assert.equal(verdict.ticket, true);
  assert.equal(verdict.cezar, false);
  assert.equal(verdict.forced, true);
  assert.equal(verdict.killed, false);
});
