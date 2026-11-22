import test from "node:test";
import assert from "node:assert/strict";
import { nightStartBase, parseSoftCount, readSoftCount, softLimitLine, softLimitReportLines } from "../../src/afkq/afkq-softlimit.mjs";
import { nightReport } from "../../src/afkq/afkq-nightreport.mjs";

const fakeRun = (stdout, status = 0) => () => ({ stdout, status });

test("#837 parses both final count forms and ignores skip notes", () => {
  assert.deepEqual(parseSoftCount("x\nsoft-limit: 3 warnings\n"), { unacknowledged: 3, acknowledged: 0 });
  assert.deepEqual(parseSoftCount("soft-limit: 2 unacknowledged, 1 acknowledged\n"), { unacknowledged: 2, acknowledged: 1 });
  assert.equal(parseSoftCount("soft limit: skipped (no base ref)\n"), null);
  assert.equal(parseSoftCount(""), null);
});

test("#837 the line is absent for zero or unreadable results", () => {
  assert.equal(softLimitLine(null), null);
  assert.equal(softLimitLine({ unacknowledged: 0, acknowledged: 0 }), null);
  assert.match(softLimitLine({ unacknowledged: 1, acknowledged: 1 }), /^soft-limit: 2 warnings .*1 unacknowledged, 1 acknowledged/);
});

test("#837 the base is the parent of the first landed commit; no base reads nothing", () => {
  assert.equal(nightStartBase({ landings: [{ commits: [] }, { commits: [{ sha: "abc" }, { sha: "def" }] }] }), "abc^");
  assert.equal(readSoftCount({ root: ".", base: null, run: () => assert.fail("must not run") }), null);
  assert.equal(readSoftCount({ root: ".", base: "abc", run: fakeRun("soft-limit: 1 warnings\n", 1) }), null);
});

test("#837 the night report carries the line only when warnings exist", () => {
  const night = { landings: [{ commits: [{ sha: "abc" }] }] };
  assert.deepEqual(softLimitReportLines({ root: ".", night, run: fakeRun("soft-limit: 1 unacknowledged, 0 acknowledged\n") }).length, 2);
  assert.deepEqual(softLimitReportLines({ root: ".", night, run: fakeRun("") }), []);
  assert.deepEqual(softLimitReportLines({ root: ".", night: { landings: [] } }), []);
  assert.equal(typeof nightReport, "function");
});
