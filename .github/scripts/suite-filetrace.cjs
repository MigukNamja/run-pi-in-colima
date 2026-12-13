"use strict";
const assert = require("node:assert/strict");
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
    const base = { t: new Date().toISOString(), platform: process.platform, load1: Number(loadavg()[0].toFixed(2)), pid: process.pid, file };
    assert(base.pid > 0 && Number.isFinite(base.load1), `suite-filetrace stamps every files.ndjson line with pid ${base.pid} and a 1-minute load of ${base.load1}; the reader pairs one file's start with its end and reports the concurrency the shard ran at, and a line carrying a non-positive pid or a load that is not a number cannot be told from a file the watchdog killed`);
    assert(typeof rec.ev === "string" && rec.ev !== "", `suite-filetrace writes ${JSON.stringify(rec)} as a files.ndjson line the reader groups by ev; a record with no event name is neither the start nor the end of a file, so a wedged file is counted twice and the shard's concurrency is wrong`);
    try {
      appendFileSync(out, `${JSON.stringify({ ...base, ...rec })}\n`);
    } catch {
      return;
    }
  };
  write({ ev: "file-start" });
  process.on("exit", (code) => {
    write({ ev: "file-end", code, durationMs: Number((Number(process.hrtime.bigint() - startedAt) / 1e6).toFixed(1)) });
  });
}
