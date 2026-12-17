import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..", "..", "..");
const LIB = resolve(REPO, "scripts", "suitesupervisorlib.py");
const SUPERVISOR = resolve(REPO, "scripts", "suite-supervisor.py");
const STUB = resolve(REPO, "harness", "fixtures", "suitesupervisorlib", "killpath.py");

const EXPECTED = [
  "a PermissionError marks the pid unkillable instead of crashing the sweep",
  "an unkillable pid is not signalled again on a later sweep",
  "a pid that vanished before the kill is suppressed, not marked",
  "a killable orphan is signalled once and not marked",
  "report_crash exits with the supervisor's own code, not the suite's",
  "report_crash prints the crash note and the escaped exception",
  "note_unkillable names the pids the sweep could not signal",
  "note_unkillable is silent when the sweep killed everything it could",
  "an exception that escapes to the interpreter exits 2 through the hook",
];

function stub(modulePath) {
  return spawnSync("python3", [STUB, modulePath], { cwd: REPO, encoding: "utf8" });
}

test("the supervisor kill path marks an unkillable orphan and the crash guard exits 2", () => {
  const r = stub(LIB);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const label of EXPECTED) {
    assert.ok(r.stdout.includes(`[ok] ${label}`), `check did not pass: ${label}\n${r.stdout}`);
  }
  const passed = r.stdout.split("\n").filter((line) => line.includes("[ok]")).length;
  assert.equal(passed, EXPECTED.length, "the stub grew or shrank; update the pin\n" + r.stdout);
});

function stage(mutate) {
  const source = readFileSync(LIB, "utf8");
  const broken = mutate(source);
  assert.notEqual(broken, source, "suitesupervisorlib.py no longer reads this way; retarget this pin");
  const dir = mkdtempSync(join(tmpdir(), "suitesupervisorlib-"));
  const target = join(dir, "suitesupervisorlib.py");
  writeFileSync(target, broken);
  return target;
}

test("the stub rejects a kill path that lets a PermissionError escape", () => {
  const r = stub(stage((s) => s.replace(
    "    try:\n        with contextlib.suppress(ProcessLookupError):\n            os.kill(pid, signal.SIGKILL)\n    except PermissionError:\n        unkillable.add(pid)",
    "    with contextlib.suppress(ProcessLookupError):\n        os.kill(pid, signal.SIGKILL)",
  )));
  assert.notEqual(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.ok(!/ModuleNotFoundError|ImportError|SyntaxError/.test(r.stderr),
    `the run died before reaching the check, so this pin proves nothing\n${r.stderr}`);
});

test("an exception that escapes the supervisor exits with its own code, not the suite's", () => {
  const r = spawnSync("python3", [SUPERVISOR], { cwd: REPO, encoding: "utf8" });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.ok(r.stderr.includes("supervisor itself raised"), r.stderr);
});