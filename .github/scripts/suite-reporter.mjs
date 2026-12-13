import assert from "node:assert/strict";
import { loadavg, platform } from "node:os";
import { relative } from "node:path";

const base = (type, data) => ({
  t: new Date().toISOString(),
  platform: platform(),
  load1: Number(loadavg()[0].toFixed(2)),
  ev: type,
  file: data.file ? relative(process.cwd(), data.file) : null,
  name: data.name,
  nesting: data.nesting,
});

const failure = (details) => {
  assert(details === undefined || typeof details === "object", `failure types the crash from details.error; suiteReporter hands it the details of a test:fail event, and a value that is neither absent nor an object would throw before the fail line is written`);
  const err = details?.error;
  const cause = err?.cause;
  const rec = {
    failureType: err?.failureType ?? cause?.failureType ?? null,
    code: cause?.code ?? err?.code ?? null,
    signal: details?.signal ?? null,
    exitCode: details?.exitCode ?? null,
  };
  assert(rec.failureType === null || typeof rec.failureType === "string", `failure labels the crash for the reader; the runner answers a string failureType such as testCodeFailure, or an error carrying none, and a value of another type would land in the ndjson as something the reader cannot match`);
  return rec;
};

export default async function* suiteReporter(source) {
  for await (const { type, data } of source) {
    if (type === "test:pass" || type === "test:fail") {
      assert(type === "test:pass" || type === "test:fail", `the telemetry line is asked for ev ${JSON.stringify(type)}, and the ndjson reader filters on "pass" and "fail" only — a third writes lines no filter matches`);
      assert(data !== null && typeof data === "object", `the telemetry line reads file, name and nesting off ${JSON.stringify(data)}; a non-object throws before the line is written`);
      const rec = base(type === "test:pass" ? "pass" : "fail", data);
      const timing = { durationMs: Number((data.details?.duration_ms ?? 0).toFixed(1)) };
      yield `${JSON.stringify({ ...rec, ...timing, ...(type === "test:fail" ? failure(data.details) : {}) })}\n`;
    }
  }
}