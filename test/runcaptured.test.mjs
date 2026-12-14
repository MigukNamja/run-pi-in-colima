import { test } from "node:test";
import assert from "node:assert/strict";
import { runCaptured } from "../harness/lib/runcaptured.mjs";

const NODE = process.execPath;

test("a child that exits reports its own code and carries no signal", async () => {
  const ok = await runCaptured(NODE, ["-e", "process.exit(0)"]);
  assert.equal(ok.status, 0, `a child that exits 0 reports status 0; it reported ${String(ok.status)}`);
  assert.equal(ok.signal, null, `a child that exits 0 was not killed by a signal; it reported signal ${JSON.stringify(ok.signal)}`);

  const one = await runCaptured(NODE, ["-e", "process.exit(1)"]);
  assert.equal(one.status, 1, `a child that exits 1 reports status 1; it reported ${String(one.status)}`);
  assert.equal(one.signal, null, `a child that exits 1 was not killed by a signal; it reported signal ${JSON.stringify(one.signal)}`);
});

test("a child killed by a signal names the signal instead of reading as a refusal", async () => {
  const dead = await runCaptured(NODE, ["-e", "process.kill(process.pid, 'SIGABRT')"]);
  assert.equal(dead.status, null, `a child killed by SIGABRT never reached an exit, so status must be null rather than a refusal's 1; it reported ${String(dead.status)}`);
  assert.equal(dead.signal, "SIGABRT", `the signal that killed the child must be named; it reported ${JSON.stringify(dead.signal)}`);
});

test("a program that is not there reports no exit code and no signal", async () => {
  const gone = await runCaptured("definitely-not-a-real-program-xyz", []);
  assert.equal(gone.status, null, `a program that never started never exited, so status must be null rather than a refusal's 1; it reported ${String(gone.status)}`);
  assert.equal(gone.signal, null, `a program that never started was not killed by a signal; it reported signal ${JSON.stringify(gone.signal)}`);
});

test("both streams and the exit code come back together, and the guards refuse a malformed call", async () => {
  const both = await runCaptured(NODE, ["-e", "process.stdout.write('out'); process.stderr.write('err'); process.exit(3)"]);
  assert.equal(both.stdout, "out", `stdout must come back whole beside the streams; it came back ${JSON.stringify(both.stdout)}`);
  assert.equal(both.stderr, "err", `stderr must come back whole beside the streams; it came back ${JSON.stringify(both.stderr)}`);
  assert.equal(both.status, 3, `the exit code must survive alongside the streams; it reported ${String(both.status)}`);
  assert.equal(both.signal, null, `a child that exits on its own was not killed by a signal; it reported signal ${JSON.stringify(both.signal)}`);

  assert.throws(() => runCaptured("", ["-e", ""]), /non-empty string/, `an empty program name must be refused before anything runs`);
  assert.throws(() => runCaptured(NODE, "-e"), /one array/, `arguments given as one string must be refused rather than split`);
});
