import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { closeSync, openSync, writeSync } from "node:fs";

export function openSuiteLog(logPath, header) {
  assert(
    typeof logPath === "string" && logPath !== "",
    `openSuiteLog opens ${JSON.stringify(logPath)} before the child runs, so a missing path would fail the run before a single line of the suite's output exists to judge it`,
  );
  assert(
    typeof header === "string",
    `openSuiteLog writes the header first and timeoutDiagnosis reads the host and deadline lines back out of it, so a ${typeof header} header would leave the log with nothing to parse`,
  );
  const body = [];
  const fd = openSync(logPath, "w");
  let warned = false;
  const toLog = (block) => {
    assert(typeof block === "string", `toLog hands ${typeof block} to writeSync, which writes bytes — the chunk would reach the suite log as its own string form instead of the TAP line it carries`);
    try {
      const written = writeSync(fd, block);
      assert(written === Buffer.byteLength(block), `writeSync put ${written} of the ${Buffer.byteLength(block)} bytes of the suite log on disk; a short write truncates the TAP the verdict is read from`);
    } catch (err) {
      if (warned) return;
      warned = true;
      process.stderr.write(`suite log write failed (${logPath}): ${err.message}\n`);
    }
  };
  toLog(header);
  return {
    logPath,
    body,
    append: (block) => {
      body.push(block);
      toLog(block);
    },
    close: () => closeSync(fd),
  };
}

export function streamSink(cap, heartbeat, isSettled) {
  assert(
    typeof cap?.append === "function",
    `streamSink appends every complete line to the suite log and cap.append is ${typeof cap?.append} — the child's output would be counted and then dropped, leaving a log the verdict cannot be read from`,
  );
  assert(
    typeof isSettled === "function",
    `push and flush both ask isSettled() before writing, and it is ${typeof isSettled} here — calling it would throw inside the child's stdout handler, where nothing reports the failure`,
  );
  let tail = "";
  const emit = cap.append;
  return {
    push: (chunk) => {
      if (isSettled()) return;
      heartbeat.observe(chunk.length);
      const lines = (tail + chunk).split("\n");
      tail = lines.pop();
      if (lines.length > 0) emit(lines.map((l) => `${l}\n`).join(""));
    },
    flush: () => {
      if (isSettled() || !tail) return;
      emit(`${tail}\n`);
      tail = "";
    },
  };
}
