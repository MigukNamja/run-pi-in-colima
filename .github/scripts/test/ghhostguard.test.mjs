import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tsxSkipOption } from "../../../harness/lib/tsx-runtime.mjs";

const tsxSkip = tsxSkipOption();
const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const EXTENSION = resolve(ROOT, ".pi", "extensions", "ghhost-guard.ts");

const BLOCKED = [
  "unset GH_HOST; gh repo view",
  "cd x && unset GH_HOST && gh issue view 1",
  "unset -v GH_HOST",
  "unset FOO GH_HOST",
  "export GH_HOST=github.com",
  "GH_HOST=github.com gh issue list",
  "env -u GH_HOST gh issue list",
  "env GH_HOST=github.com gh issue list",
];

const ALLOWED = [
  "gh issue view 1 -R MigukNamja/run-pi-in-colima",
  "echo $GH_HOST",
  "printenv GH_HOST",
  "unset FOO",
  "export GH_TOKEN=x",
  "git log | grep GH_HOST",
];

function classify(commands) {
  const script = `
    const m = await import(${JSON.stringify(pathToFileURL(EXTENSION).href)});
    console.log(JSON.stringify(process.argv.slice(1).map((c) => m.touchesGhHost(c))));
  `;
  const r = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script, "--", ...commands], { encoding: "utf8", cwd: ROOT });
  assert.equal(r.status, 0, `harness failed: ${r.stderr}`);
  return JSON.parse(r.stdout.trim().split("\n").pop());
}

function reasons(commands) {
  const script = `
    const m = await import(${JSON.stringify(pathToFileURL(EXTENSION).href)});
    const guard = typeof m.default === "function" ? m.default : m.default.default;
    const handlers = {};
    guard({ on: (name, fn) => { handlers[name] = fn; } });
    const out = [];
    for (const command of process.argv.slice(1)) {
      const verdict = await handlers.tool_call({ toolName: "bash", input: { command } });
      out.push(verdict ? verdict.reason : null);
    }
    console.log(JSON.stringify(out));
  `;
  const r = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script, "--", ...commands], { encoding: "utf8", cwd: ROOT });
  assert.equal(r.status, 0, `harness failed: ${r.stderr}`);
  return JSON.parse(r.stdout.trim().split("\n").pop());
}

test("the guard blocks every way to unset or set GH_HOST and spares reads", tsxSkip, () => {
  const out = classify([...BLOCKED, ...ALLOWED]);
  BLOCKED.forEach((cmd, i) => assert.equal(out[i], true, cmd));
  ALLOWED.forEach((cmd, i) => assert.equal(out[BLOCKED.length + i], false, cmd));
});

test("the refusal names the remedy that works for the command it blocked", tsxSkip, () => {
  const [repoView, api, issue] = reasons([
    BLOCKED[0],
    "unset GH_HOST; gh api repos/MigukNamja/run-pi-in-colima",
    "unset GH_HOST; gh issue view 1",
  ]);
  assert.match(repoView, /positional <owner\/repo>/, "gh repo view takes the repository as an argument, not -R");
  assert.match(repoView, /gh repo view/, "the refusal names the subcommand whose form it is correcting");
  assert.match(api, /repos\/<owner>\/<repo>\//, "gh api takes the repository in the path, not -R");
  assert.match(issue, /-R <owner\/repo>/, "the flag stays the remedy where the subcommand takes it");
});
