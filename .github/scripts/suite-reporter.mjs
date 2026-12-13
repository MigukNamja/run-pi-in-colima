import assert from "node:assert/strict";
import { loadavg, platform } from "node:os";
import { relative } from "node:path";

const base = (type, data) => {
  assert(type === "pass" || type === "fail", `base stamps every telemetry line with its ev from ${JSON.stringify(type)}; the reporter hands it only "pass" and "fail", and the reader filters the ndjson on those two values — a third would write lines no filter matches`);
  assert(data !== null && typeof data === "object", `base reads file, name and nesting off the runner's event data; suiteReporter hands it the data of a test:pass or test:fail event, and a non-object would throw before a single line is written`);
  return {
    t: new Date().toISOString(),
    platform: platform(),
    load1: Number(loadavg()[0].toFixed(2)),
    ev: type,
    file: data.file ? relative(process.cwd(), data.file) : null,
    name: data.name,
    nesting: data.nesting,
  };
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
      const rec = base(type === "test:pass" ? "pass" : "fail", data);
      const timing = { durationMs: Number((data.details?.duration_ms ?? 0).toFixed(1)) };
      yield `${JSON.stringify({ ...rec, ...timing, ...(type === "test:fail" ? failure(data.details) : {}) })}\n`;
    }
  }
}