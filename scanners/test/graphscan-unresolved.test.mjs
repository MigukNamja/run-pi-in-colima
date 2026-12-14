import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..", "..");
const CENSUS = resolve(import.meta.dirname, "graphscan-unresolved-census.py");

const RESOLVED_LINES = 150;
const RESOLVED_DIGEST = "ba3c005c5f1e3837d1117fc13d078756970cd67ed33815fbe2f35f207fb76dfe";

const PINS = [
  {
    line: "bin/lib/nodedeps.sh:2",
    token: '"$(dirname',
    module: "nodedeps",
    reaches: "platform",
    supplied_by: "call:si_binary_ok",
    reason: 'the token stops at the space inside $(dirname "${BASH_SOURCE[0]}"), so SOURCE_RE captures the fragment "$(dirname and no variable is provable',
  },
  {
    line: "bin/lib/afkdoctorlib/probe.sh:1",
    token: '"${BASH_SOURCE[0]%/*}/../boundedrun.sh"',
    module: "probe",
    reaches: "boundedrun",
    supplied_by: "call:bounded_watchdog",
    reason: '${BASH_SOURCE[0]%/*} sits inside the braces, so it is not a $VAR the assignment map proves; the edge rides on the bounded_watchdog call',
  },
  {
    line: "bin/report.sh:13",
    token: '"$REPORTLIB_DIR/../repowisepin.sh";',
    module: "report",
    reaches: "repowisepin",
    supplied_by: "call:repowise_install_hint",
    reason: 'the captured token carries the "; RW_HINT=…" tail of the line, so it is not a quoted path; the edge rides on the repowise_install_hint call on the same line',
  },
  {
    line: "bin/lib/safeinstall.sh:2",
    token: '"$(dirname',
    module: "safeinstall",
    reaches: "platform",
    supplied_by: "call:si_platform",
    reason: 'the $(dirname …) fragment again; the edge rides on the si_platform call',
  },
  {
    line: "bin/lib/safeinstall.sh:3",
    token: '"$(dirname',
    module: "safeinstall",
    reaches: "nodedeps",
    supplied_by: "call:nd_ensure",
    reason: 'the $(dirname …) fragment again; the edge rides on the nd_ensure call',
  },
  {
    line: "bin/side-worktree.sh:8",
    token: '"$(cd',
    module: "side-worktree",
    reaches: "hookwire",
    supplied_by: "call:hookwire_ensure",
    reason: 'the $(cd …) fragment of "$(cd "$(dirname …)" && pwd)/lib/hookwire.sh" stops at the first space; the edge rides on the hookwire_ensure call',
  },
  {
    line: "bin/lib/image/pimirrorlib/stamp.sh:42",
    token: '"$values"',
    module: "stamp",
    reaches: null,
    supplied_by: "none",
    reason: 'source "$values" names a runtime variable, so no module is reachable by design — the one line that stays unresolved for good',
  },
  {
    line: "bin/lib/afkreportlib/tracker.sh:1",
    token: '"${BASH_SOURCE[0]%/*}/../boundedrun.sh"',
    module: "tracker",
    reaches: "boundedrun",
    supplied_by: "call:bounded_run",
    reason: "${BASH_SOURCE[0]%/*} inside the braces is not a provable $VAR; the edge rides on the bounded_run call",
  },
];

const ADDED = [
  { line: "bin/lib/slice/afkslice.sh:5", module: "afkslice", target: "pimirror" },
  { line: "bin/lib/slice/afkslice.sh:6", module: "afkslice", target: "imagebuild" },
  { line: "bin/lib/slice/afkslice.sh:7", module: "afkslice", target: "secretgate" },
  { line: "bin/lib/slice/afkslice.sh:8", module: "afkslice", target: "seamcontract" },
  { line: "bin/lib/slice/interactiveslice.sh:7", module: "interactiveslice", target: "pimirror" },
  { line: "bin/lib/slice/interactiveslice.sh:8", module: "interactiveslice", target: "secretgate" },
  { line: "bin/lib/slice/interactiveslice.sh:9", module: "interactiveslice", target: "seamcontract" },
  { line: "bin/report.sh:16", module: "report", target: "stamp" },
  { line: "bin/lib/test/shipmanifest_test.sh:6", module: "shipmanifest_test", target: "shipmanifest" },
];

function runCensus() {
  assert.ok(existsSync(CENSUS), `the census ${CENSUS} is gone — the pinned unresolved list has no measurement to be judged against`);
  const r = spawnSync("python3", [CENSUS, REPO], { cwd: REPO, encoding: "utf8" });
  assert.equal(r.status, 0, `the unresolved census failed: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

test("#2068 the unresolved list is pinned line for line — an unlisted line, a resolved line or a lost line fails here", () => {
  const census = runCensus();
  const seen = census.unresolved.map((u) => u.line).sort();
  const pinned = PINS.map((p) => p.line).sort();
  assert.deepEqual(
    seen,
    pinned,
    `the census and the pinned list disagree: unlisted ${seen.filter((l) => !pinned.includes(l))}, listed but changed verdict ${pinned.filter((l) => !seen.includes(l))} — re-measure with the census command and update the reason beside the line that moved`,
  );
  for (const u of census.unresolved) {
    const pin = PINS.find((p) => p.line === u.line);
    assert.ok(pin, `${u.line} is unresolved and unlisted — ${u.token} is a gap the pin exists to catch`);
    assert.equal(u.token, pin.token, `${u.line} no longer reads ${pin.token} — the line changed, so its verdict and its reason must be re-measured`);
    assert.equal(u.module, pin.module, `${u.line} belongs to ${u.module}, not to the ${pin.module} the pin records`);
  }
});

test("#2068 every pinned line names what carries its edge today, and the census proves it", () => {
  const census = runCensus();
  const edges = new Set(census.edges.map(([a, b]) => `${a}\u0000${b}`));
  for (const pin of PINS) {
    assert.ok(pin.reason.length > 20, `${pin.line} carries no reason — a pin without one is a silent gap`);
    if (pin.reaches === null) {
      assert.equal(pin.supplied_by, "none", `${pin.line} names nothing, so it can carry no supplier`);
      assert.ok(!census.edges.some(([a]) => a === pin.module), `${pin.line} resolves to nothing, yet ${pin.module} carries an edge`);
      continue;
    }
    assert.ok(edges.has(`${pin.module}\u0000${pin.reaches}`), `${pin.line} does not reach ${pin.reaches} in today's graph — the supplier the pin names is gone`);
    assert.match(pin.supplied_by, /^(call:[a-z][a-z0-9_]*|source \S+:\d+)$/, `${pin.line} must name its supplier as a call or a source line`);
    if (pin.supplied_by.startsWith("call:")) {
      const fn = pin.supplied_by.slice(5);
      assert.ok(
        (census.function_names[pin.reaches] || []).includes(fn),
        `${pin.line}: ${pin.reaches} defines no ${fn}, so the call edge the pin blames cannot exist`,
      );
    } else {
      const supplier = pin.supplied_by.split(" ")[1];
      const owner = Object.keys(census.source_targets).find((m) => Object.keys(census.source_targets[m]).includes(supplier));
      assert.ok(owner, `${pin.line}: ${supplier} resolves to nothing, so it supplies no edge`);
      assert.equal(census.source_targets[owner][supplier], pin.reaches, `${pin.line}: ${supplier} does not reach ${pin.reaches}`);
    }
  }
});

test("#2068 a line that resolved before still resolves to the same target", () => {
  const census = runCensus();
  const flat = [];
  for (const module of Object.keys(census.source_targets).sort()) {
    const rows = census.source_targets[module];
    for (const line of Object.keys(rows).sort()) flat.push(`${module}\t${line}\t${rows[line]}`);
  }
  const digest = createHash("sha256").update(flat.join("\n")).digest("hex");
  assert.equal(
    flat.length,
    RESOLVED_LINES,
    `${flat.length} source lines resolve, not the ${RESOLVED_LINES} pinned — the census keys every row by (module, line), so the count moves when a source line is gained, lost or re-numbered, not only when an edge changes; re-measure and confirm each moved line is intended`,
  );
  assert.equal(
    digest,
    RESOLVED_DIGEST,
    "the target a resolving source line lands on moved — run `python3 scanners/test/graphscan-unresolved-census.py` and diff `source_targets`; a resolver edit that reattributes an edge without touching the unresolved list is otherwise silent",
  );
});

test("#2068 the nine edges the resolver now sees are there, at the lines that wrote them", () => {
  const census = runCensus();
  for (const added of ADDED) {
    assert.equal(
      census.source_targets[added.module][added.line],
      added.target,
      `${added.line} must resolve to ${added.target} — the assignment-proven expansion of the leading $VAR is what makes it visible`,
    );
    assert.ok(census.edges.some(([a, b]) => a === added.module && b === added.target), `${added.module} → ${added.target} is missing from the graph`);
  }
  assert.equal(
    census.unresolved.map((u) => u.line).filter((l) => ADDED.some((a) => a.line === l)).length,
    0,
    "a line the resolver must now resolve is back in the unresolved list",
  );
});