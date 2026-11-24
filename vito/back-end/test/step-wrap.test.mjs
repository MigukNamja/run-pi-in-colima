import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { initTempRepo } from "../../orchestrator/test/spawn-one-fixture.mjs";

const SCRIPT = readFileSync(fileURLToPath(new URL("../src/step-wrap.sh", import.meta.url)), "utf8");

function setup(piBody) {
  const root = mkdtempSync(join(tmpdir(), "vito-wrap-"));
  const repo = initTempRepo();
  const sess = join(root, "sess");
  const bin = join(root, "bin");
  execFileSync("mkdir", ["-p", sess, bin]);
  writeFileSync(join(bin, "pi"), `#!/bin/sh\n${piBody}\n`);
  chmodSync(join(bin, "pi"), 0o755);
  const script = join(root, "wrap.sh");
  writeFileSync(script, SCRIPT.replaceAll("/sess", sess).replaceAll("/work", repo));
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  return { root, repo, sess, script, env, clean: () => { rmSync(root, { recursive: true, force: true }); rmSync(repo, { recursive: true, force: true }); } };
}

test("a SIGTERM stops pi and the wrapper writes a bundle holding the agent's commits", async () => {
  const t = setup('git -C "$WORK" commit -q --allow-empty -m agent-work\ntouch "$READY"\nsleep 30');
  try {
    const ready = join(t.root, "ready");
    const child = spawn("sh", [t.script], { env: { ...t.env, WORK: t.repo, READY: ready }, stdio: ["pipe", "ignore", "ignore"] });
    const exited = new Promise((r) => child.on("exit", (code, sig) => r({ code, sig })));
    for (let i = 0; i < 100 && !existsSync(ready); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(existsSync(ready), "fake pi never started");
    child.kill("SIGTERM");
    await exited;
    const bundle = join(t.sess, "handback.bundle");
    assert.ok(existsSync(bundle), "no bundle after SIGTERM");
    execFileSync("git", ["bundle", "verify", bundle], { cwd: t.repo, stdio: "ignore" });
    assert.match(execFileSync("git", ["bundle", "list-heads", bundle], { cwd: t.repo, encoding: "utf8" }), /refs\/heads\/main/);
    assert.equal(existsSync(`${bundle}.tmp`), false);
  } finally {
    t.clean();
  }
});

test("stdin reaches pi and pi's exit status is the wrapper's", async () => {
  const t = setup("cat > \"$OUTF\"\nexit 7");
  try {
    const outf = join(t.root, "stdin.txt");
    const child = spawn("sh", [t.script], { env: { ...t.env, OUTF: outf }, stdio: ["pipe", "ignore", "ignore"] });
    const exited = new Promise((r) => child.on("exit", (code) => r(code)));
    child.stdin.end('{"type":"get_state"}\n');
    assert.equal(await exited, 7);
    assert.equal(readFileSync(outf, "utf8"), '{"type":"get_state"}\n');
  } finally {
    t.clean();
  }
});
