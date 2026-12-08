import { closeSync, openSync, writeSync } from "node:fs";

export function openSuiteLog(logPath, header) {
  const body = [];
  const fd = openSync(logPath, "w");
  let warned = false;
  const toLog = (block) => {
    try {
      writeSync(fd, block);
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
