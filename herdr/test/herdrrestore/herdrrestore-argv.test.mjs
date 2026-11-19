import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CONTAINER } from "./herdrrestore-fixture.mjs";
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");

test("§4.2 argv: sh -c wrapper, docker start → exec -it with baked TERM/COLORTERM → pi --session, echo fallback, admissible", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
  try {
    const mod = await import(BROKER_SRC);
    const r = mod.buildResumeArgv({
      containerId: CONTAINER,
      containerPath: "/home/agent/workspace/.sandcastle/pi-sessions/abc123.jsonl",
      term: "xterm-256color",
      colorterm: "truecolor",
    });
    assert.ok(r.ok, `builder must accept the canonical shape: ${r.reason}`);
    assert.equal(r.argv[0], "sh");
    assert.equal(r.argv[1], "-c");
    assert.equal(r.argv.length, 3, "the script rides as ONE argv element (typed per-element into the pane shell)");
    const script = r.argv[2];
    assert.match(script, new RegExp(`^docker start ${CONTAINER} >/dev/null 2>&1; `), "docker start first, idempotent, silently");
    assert.match(
      script,
      new RegExp(`docker exec -it -e TERM=xterm-256color -e COLORTERM=truecolor ${CONTAINER} pi --session /home/agent/workspace/.sandcastle/pi-sessions/abc123\\.jsonl `),
      "exec -it with baked env, pi on the IN-CONTAINER path",
    );
    assert.match(script, / \|\| echo "re-run bin\/tui\.sh to restore the interactive session"$/, "the echo fallback ends the script");
    assert.ok(!script.includes("'"), "the script must stay apostrophe-free (herdr's per-element quoting is rejected on apostrophes)");
    assert.ok(!/[\u0000-\u001f\u007f]/.test(script), "no control characters");
    assert.equal(mod.resumeArgvRejection(r.argv), null, "the builder's own output must pass the herdr mirror of validate_resume_argv");
    assert.ok(r.argv.reduce((n, a) => n + a.length, 0) <= 8192, "under the 8 KiB budget");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("§4.2 unsafe TERM/COLORTERM values are dropped (container defaults apply), never widened into the script", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
  try {
    const mod = await import(BROKER_SRC);
    const base = { containerId: CONTAINER, containerPath: "/home/agent/workspace/.sandcastle/pi-sessions/a.jsonl" };
    const dropped = mod.buildResumeArgv({ ...base, term: "x'; rm -rf /#", colorterm: undefined });
    assert.ok(dropped.ok, "dropping an unsafe value must not fail the build");
    assert.ok(!dropped.argv[2].includes("-e "), "unsafe TERM + absent COLORTERM → no -e flags at all");
    const partial = mod.buildResumeArgv({ ...base, term: "xterm-256color", colorterm: "bad value" });
    assert.ok(partial.ok);
    assert.match(partial.argv[2], /-e TERM=xterm-256color /);
    assert.ok(!partial.argv[2].includes("COLORTERM"), "a value with a space cannot ride a -e flag");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("§4.2 loud failures: bad container id, relative path, apostrophed path", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
  try {
    const mod = await import(BROKER_SRC);
    const base = { containerPath: "/home/agent/workspace/.sandcastle/pi-sessions/a.jsonl", term: "xterm", colorterm: "truecolor" };
    for (const id of ["", "12345678901", "XYZ456789012", "0123456789ab; rm -rf /", undefined, `${CONTAINER}-extra`]) {
      const r = mod.buildResumeArgv({ ...base, containerId: id });
      assert.equal(r.ok, false, `container id ${JSON.stringify(id)} must fail loudly`);
      assert.match(r.reason, /docker id/, `reason names the container id: ${r.reason}`);
    }
    const rel = mod.buildResumeArgv({ ...base, containerId: CONTAINER, containerPath: "relative/a.jsonl" });
    assert.equal(rel.ok, false);
    assert.match(rel.reason, /absolute/);
    const apos = mod.buildResumeArgv({ ...base, containerId: CONTAINER, containerPath: "/x/ybob.jsonl'" });
    assert.equal(apos.ok, false);
    assert.match(apos.reason, /apostrophe/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("§4.2 admissibility mirror: herdr's validate_resume_argv rules, each with its own reason", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
  try {
    const mod = await import(BROKER_SRC);
    const reject = (argv, pattern) => {
      const why = mod.resumeArgvRejection(argv);
      assert.match(String(why), pattern, `expected rejection for ${JSON.stringify(argv)?.slice(0, 80)}`);
    };
    reject([], /not be empty/);
    reject(["/bin/sh", "-c", "x"], /plain command name, not a path/, "first element must be a PATH command");
    reject(["-sh", "-c", "x"], /plain command name/);
    reject(["sh", "-c", "it's broken"], /apostrophes/);
    reject(["sh", "-c", "bad\nline"], /control characters/);
    reject(["sh", "-c", "x", ...Array.from({ length: 62 }, (_, i) => `a${i}`)], /at most 64 arguments/);
    reject(["sh", "-c", "x".repeat(8193)], /at most 8192 bytes/);
    assert.equal(mod.resumeArgvRejection(["sh", "-c", "docker start abc"]), null, "admissible argv → null");
    assert.equal(mod.resumeArgvRejection(["pi"]), null, "single plain command is admissible");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
