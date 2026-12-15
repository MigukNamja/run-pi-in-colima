import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeAfksyncrunnerFixture, runSync, greenGate } from "./afksyncrunner-kit.mjs";
import { runSyncInChildWithGitShim, commitLandedTicket, commitPendingTicket, greenDeepGate, existsDeep } from "./afksyncrunner-kit2.mjs";

test("#542 a standing deepRequired marker gates a landing with no threshold crossing — a crash mid-test or restart re-runs the deep test", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    commitLandedTicket(h, 101);
    commitPendingTicket(h, 102);
    mkdirSync(join(h.dir, ".sandcastle"), { recursive: true });
    writeFileSync(
      join(h.dir, ".sandcastle", "deepRequired"),
      `${JSON.stringify({ schema: 2, requiredAt: "2026-11-11T00:00:00.000Z", landed: 5, minTickets: 5, pending: [104], source: "a crashed predecessor" }, null, 2)}\n`,
    );
    const marksPath = join(h.dir, ".sandcastle", "deep-marks.txt");
    const { r, stderr } = await runSync(h, { suiteGate: greenGate, deepGate: greenDeepGate(marksPath) });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    const marks = readFileSync(marksPath, "utf8").trim().split("\n");
    assert.equal(marks.length, 1, "the standing marker gates the landing even though the count is 2");
    assert.match(stderr, /the deepRequired marker stands/, "the marker case announces itself, distinct from the threshold case");
    assert.match(stderr, /marker set at 5 tickets, threshold 5/);
    assert.equal(existsDeep(h, "deepRequired"), false, "the pass clears the marker a crash left behind");
  } finally {
    h.cleanup();
  }
});

test("#543 a skip outcome in the deep gate refuses: exit 0 with a named skip line is a did-not-run failure — the marker stands, nothing recorded, nothing published", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    for (const n of [101, 102, 103, 104]) commitLandedTicket(h, n);
    commitPendingTicket(h, 105);
    const mainBefore = h.rev("main");
    const gate = {
      argv: ["bash", "-c", 'printf \'%s\\n\' "skip: docker unavailable (CLI or daemon) — the E2E smoke needs a running docker (colima); see test/e2e/host-wizard.sh"; exit 0'],
      minTickets: 5,
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { suiteGate: greenGate, deepGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "deep", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "nothing published — a did-not-run gate never clears the requirement");
    assert.equal(existsDeep(h, "deepRequired"), true, "the marker stands — a skip is not a pass");
    assert.equal(existsDeep(h, "last-deep-pass.json"), false, "a skipped run records nothing");
    assert.match(stderr, /did-not-run outcome is a failure when the gate requires it, never a skip/, "the rule names itself in the guide");
    assert.match(stderr, /skip: docker unavailable \(CLI or daemon\)/, "the named reason travels with the refusal");
    assert.doesNotMatch(stderr, /cleared the deep gate/, "the old relay is gone");
  } finally {
    h.cleanup();
  }
});

test("#543 docker absence fails the deep gate: the smoke's named did-not-run error refuses the crossing, the marker stands, the repair names the host-side remedy", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    for (const n of [101, 102, 103, 104]) commitLandedTicket(h, n);
    commitPendingTicket(h, 105);
    const mainBefore = h.rev("main");
    const gate = {
      argv: ["bash", "-c", 'printf \'%s\\n\' "ERROR: docker unavailable (CLI or daemon) — the gate requires the host full system test to RUN (RPI_E2E=1): a did-not-run outcome is a failure, never a skip (#543). Bring docker up (colima) per test/e2e/host-wizard.sh, then re-run." >&2; exit 1'],
      minTickets: 5,
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { suiteGate: greenGate, deepGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "deep", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "nothing publishes — with docker absent the gate fails");
    assert.equal(existsDeep(h, "deepRequired"), true, "the marker stands");
    assert.equal(existsDeep(h, "last-deep-pass.json"), false, "a did-not-run gate records nothing");
    assert.match(stderr, /docker is unavailable \(CLI or daemon\) on this host/, "the refusal names the cause");
    assert.match(stderr, /never vacuous at a gate/, "the rule rides the guide");
    assert.match(stderr, /test\/e2e\/host-wizard\.sh walks the steps/, "the host-side remedy, not a code fix");
  } finally {
    h.cleanup();
  }
});

test("#542 a deep gate misconfigured with no command refuses fail-closed — an untestable crossing never publishes", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    for (const n of [101, 102, 103, 104]) commitLandedTicket(h, n);
    commitPendingTicket(h, 105);
    const mainBefore = h.rev("main");
    const { r, stderr } = await runSync(h, { suiteGate: greenGate, deepGate: { argv: [], minTickets: 5, timeoutSecs: 5 } });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "deep", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "nothing published");
    assert.match(stderr, /the deep gate is misconfigured \(no command\)/);
    assert.match(stderr, /fail closed/);
  } finally {
    h.cleanup();
  }
});

test("#542 a recorded deep pass is reused only while the tested tree and both tips are unchanged — a foreign merge failure never re-runs the deep test", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    const marksPath = join(h.dir, ".sandcastle", "deep-marks.txt");
    const deepGate = greenDeepGate(marksPath);
    for (const n of [101, 102, 103, 104]) commitLandedTicket(h, n);
    const tip = commitPendingTicket(h, 105);
    const failLine = `if [ "$1" = "merge" ] && [ "$2" = "--ff-only" ]; then echo "simulated foreign merge failure" >&2; exit 128; fi`;
    const first = runSyncInChildWithGitShim(h, greenGate, failLine, deepGate);
    assert.equal(first.result.outcome, "refused");
    assert.equal(first.result.kind, "unknown", `stderr: ${first.stderr}`);
    assert.match(first.stderr, /running the host full system test before landing/, "the gate ran before the failed merge");
    assert.equal(readFileSync(marksPath, "utf8").trim().split("\n").length, 1, "the crossing ran the deep gate exactly once before the refusal");
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "last-deep-pass.json"), "utf8"));
    assert.equal(rec.tip, tip, "the pass survived the refusal — the refusal was not the gate's");
    const second = await runSync(h, { suiteGate: greenGate, deepGate });
    assert.equal(second.r.outcome, "synced", `stderr: ${second.stderr}`);
    assert.match(second.stderr, /reuses the recorded deep-gate pass/, "the recorded pass covers the retry — the gate is green and nothing changed");
    assert.equal(readFileSync(marksPath, "utf8").trim().split("\n").length, 1, "the reuse did not re-run the deep gate");
    assert.equal(existsDeep(h, "deepRequired"), false, "the reuse clears a marker the crash left behind");
    assert.equal(h.rev("main"), tip, "the retried landing landed");
  } finally {
    h.cleanup();
  }
});

test("#907 a marker written before the schema stamp is stale: a run that landed nothing neither announces its count nor runs the deep gate", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    commitLandedTicket(h, 101);
    commitPendingTicket(h, 102);
    mkdirSync(join(h.dir, ".sandcastle"), { recursive: true });
    writeFileSync(join(h.dir, ".sandcastle", "deepRequired"), `${JSON.stringify({ requiredAt: "2026-11-10T00:00:00.000Z", landed: 208, minTickets: 5, pending: [] }, null, 2)}\n`);
    const marksPath = join(h.dir, ".sandcastle", "deep-marks.txt");
    const { r, stderr } = await runSync(h, { suiteGate: greenGate, deepGate: greenDeepGate(marksPath), landedTickets: new Set() });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(existsDeep(h, "deep-marks.txt"), false, "the stale marker never runs the deep gate");
    assert.doesNotMatch(stderr, /host full system test/);
    assert.match(stderr, /ignores a stale deepRequired marker/);
    assert.match(stderr, /it recorded 208 tickets at 2026-11-10T00:00:00.000Z/);
  } finally {
    h.cleanup();
  }
});

test("#907 a run below the threshold leaves a valid standing marker as it was, not rewritten with this run's smaller count", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    commitPendingTicket(h, 102);
    mkdirSync(join(h.dir, ".sandcastle"), { recursive: true });
    const marker = { schema: 2, requiredAt: "2026-11-11T00:00:00.000Z", landed: 6, minTickets: 5, pending: [], source: "ticket close" };
    writeFileSync(join(h.dir, ".sandcastle", "deepRequired"), `${JSON.stringify(marker, null, 2)}\n`);
    const gate = { argv: ["sh", "-c", "exit 7"], minTickets: 5, timeoutSecs: 5 };
    const { r } = await runSync(h, { suiteGate: greenGate, deepGate: gate, landedTickets: new Set() });
    assert.equal(r.kind, "deep");
    assert.deepEqual(JSON.parse(readFileSync(join(h.dir, ".sandcastle", "deepRequired"), "utf8")), marker);
    assert.equal(existsDeep(h, "deep-marks.txt"), false);
  } finally {
    h.cleanup();
  }
});
