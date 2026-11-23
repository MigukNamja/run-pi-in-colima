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
  const err = details?.error;
  const cause = err?.cause;
  return {
    failureType: err?.failureType ?? cause?.failureType ?? null,
    code: cause?.code ?? err?.code ?? null,
    signal: details?.signal ?? null,
    exitCode: details?.exitCode ?? null,
  };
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
