"use strict";
const { appendFileSync } = require("node:fs");
const { loadavg } = require("node:os");
const { join, relative } = require("node:path");

const dir = process.env.SUITE_TELEMETRY_DIR;
const entry = process.argv[1] || "";

if (dir && process.env.NODE_TEST_CONTEXT && entry.endsWith(".test.mjs")) {
  const out = join(dir, "files.ndjson");
  const startedAt = process.hrtime.bigint();
  const file = relative(process.cwd(), entry);
  const write = (rec) => {
    try {
      appendFileSync(out, `${JSON.stringify({ t: new Date().toISOString(), platform: process.platform, load1: Number(loadavg()[0].toFixed(2)), pid: process.pid, file, ...rec })}\n`);
    } catch {
      return;
    }
  };
  write({ ev: "file-start" });
  process.on("exit", (code) => {
    write({ ev: "file-end", code, durationMs: Number((Number(process.hrtime.bigint() - startedAt) / 1e6).toFixed(1)) });
  });
}
