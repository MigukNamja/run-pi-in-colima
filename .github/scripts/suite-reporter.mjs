import assert from "node:assert/strict";
import { loadavg, platform } from "node:os";
import { relative } from "node:path";

const base = (type, data) => {
  const rec = {
    t: new Date().toISOString(),
    platform: platform(),
    load1: Number(loadavg()[0].toFixed(2)),
    ev: type,
    file: data.file ? relative(process.cwd(), data.file) : null,
    name: data.name,
    nesting: data.nesting,
  };
  assert(typeof rec.name === "string" && rec.name !== "", `base stamps the record for ${JSON.stringify(rec.ev)} with the test name ${JSON.stringify(rec.name)}, and the ndjson reader attributes each verdict by that name — a record without one names a pass or fail nothing`);
  assert(rec.nesting === undefined || Number.isInteger(rec.nesting), `base passes nesting ${JSON.stringify(rec.nesting)} through to the record, and the reader groups a shard's lines by that level — a value that is not a whole level sorts the lines under a key no reader matches`);
  return rec;
};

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