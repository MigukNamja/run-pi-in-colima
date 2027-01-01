import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

export const fakeSignalTarget = (pid) => {
  assert(Number.isInteger(pid), `fakeSignalTarget fakes the process the signal arm re-raises into: pid=${JSON.stringify(pid)}. The arm re-raises the captured signal to the target's pid, and a non-integer pid records a kill against a process number that is not one, so the suite's "the signal reached the process" assertion would pass for a pid no engine could signal`);
  assert(pid > 0, `fakeSignalTarget was handed pid=${JSON.stringify(pid)}, and a process id of zero or less names no process the arm could re-raise into — the suites assert the re-raise landed on the pid they passed, and a non-positive pid would make that assertion name a process that does not exist`);
  const t = new EventEmitter();
  t.pid = pid;
  t.killed = [];
  t.kill = (sentPid, sig) => t.killed.push([sentPid, sig]);
  return t;
};
