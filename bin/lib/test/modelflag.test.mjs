import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const DEFAULT = "anthropic/claude-sonnet-5-5:medium";

const probe = (args, { env = "", spec = "help probe model", tail = "" } = {}) =>
  spawnSync("bash", ["-c", `${env}source bin/lib/launcherlib.sh; launcher_parse_args "${spec}" ${args}; printf '%s|' "$AFK_MODEL" "\${ARGS[@]}"; ${tail}`], { cwd: ROOT, encoding: "utf8" });

test("launcher_parse_args model spec: default, flag forms and env override", () => {
  assert.equal(probe("--rebuild").stdout, `${DEFAULT}|`);
  assert.equal(probe("--model greenpt/glm-5.3-flash:high --rebuild").stdout, "greenpt/glm-5.3-flash:high|");
  assert.equal(probe("--model=greenpt/glm-5.3-flash:low foo").stdout, "greenpt/glm-5.3-flash:low|foo|");
  assert.equal(probe("--rebuild", { env: "export AFK_MODEL=a/b:max; " }).stdout, "a/b:max|");
  assert.equal(probe("--model x/y:low", { env: "export AFK_MODEL=a/b:max; " }).stdout, "x/y:low|");
});

test("the model is exported to children, and rides as a positional without the model token", () => {
  assert.equal(probe("--model a/b:low", { tail: "bash -c 'printf %s \"$AFK_MODEL\"'" }).stdout, "a/b:low|a/b:low");
  assert.equal(probe("--model a/b:low", { spec: "attach" }).stdout.endsWith("|--model|a/b:low|"), true);
  assert.equal(probe("-- --model x", { spec: "help probe model sep" }).stdout, `${DEFAULT}|--model|x|`);
});

test("a malformed model refuses with the format and an example, from flag or env", () => {
  for (const args of ["--model", "--model bad", "--model a/b", "--model a/b:c:d", "--model --rebuild", "--model=", "--model a/b:bogus"]) {
    const r = probe(args);
    assert.equal(r.status, 1, args);
    assert.match(r.stderr, /^ERROR: the AFK model must be <provider>\/<model-id>:<thinking> — pass --model or set AFK_MODEL, then re-run \(e\.g\. anthropic\/claude-sonnet-5-5:medium/, args);
  }
  const r = probe("--rebuild", { env: "export AFK_MODEL=bad; " });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /the AFK model must be/);
});
