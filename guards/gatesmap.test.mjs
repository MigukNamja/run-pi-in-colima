/**
 * Seam: docs/architecture/gates.md — the enforcement inventory, pinned to the
 * live wiring in both directions. A hook, verify-local step, npm gate script or
 * landing gate that joins the repo without a row here fails this suite, and so
 * does a row whose wiring, implementation path or owning suite no longer
 * exists. The derivations read the wiring files themselves (verify-local's
 * --list, the .githooks directory, package.json) and afk-run/src/afksync.mjs's
 * LANDING_GATES registry — the same table endOfRunSync dispatches the landing
 * gates from — so the doc cannot ratify its own drift. The floor column speaks
 * the four-token vocabulary (hook, human act, launcher, none) and the pin
 * derives the hooks' actual invocations from the .githooks files and the
 * landing rows from the registry, so a floor cell whose claim no wiring file
 * backs fails too. gatesmap-paths.test.mjs pins the doc's paths and suites.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { doc } from "../harness/lib/domainmapkit.mjs";
import { LANDING_GATES } from "../afk-run/src/afksync.mjs";
import {
  FLOOR_VOCAB,
  assertLauncherRow,
  executorFlagTokens,
  floorTokens,
  gateRows,
  gateStepListFromHooks,
  hookBackedSteps,
  hookFileTexts,
  steps,
} from "./gatesmapkit.mjs";

test("every verify-local step has exactly one gate row, and every row naming verify-local is a real step", () => {
  const live = steps();
  const rows = gateRows();
  assert.ok(rows.length >= live.length, `the gates table carries ${rows.length} rows for ${live.length} verify-local steps`);
  const named = rows.filter(
    (cells) => cells.some((cell) => cell.includes("verify-local.sh")) && !floorTokens(cells).includes("launcher"),
  );
  const rowSteps = named.map((cells) => cells[0].replaceAll("`", ""));
  for (const step of live) {
    assert.equal(
      rowSteps.filter((s) => s === step).length,
      1,
      `verify-local.sh's "${step}" step has no single row in docs/architecture/gates.md — a step that joins the mirror undocumented is a gate no reader can find`,
    );
  }
  for (const step of rowSteps) {
    assert.ok(
      live.includes(step),
      `docs/architecture/gates.md names verify-local step "${step}", which .github/scripts/verify-local.sh does not run (its steps: ${live.join(", ")})`,
    );
  }
  assert.equal(new Set(rowSteps).size, rowSteps.length, "each verify-local step owns one row (a duplicated step row drifts)");
});

test("every registered landing gate has exactly one launcher-floor row, and every launcher-floor row is a registered gate", () => {
  const ids = LANDING_GATES.map((gate) => gate.id);
  assert.ok(ids.length >= 2, `expected the landing registry to carry the gates that already ship, found: ${ids.join(", ")}`);
  const launcherRows = gateRows().filter((cells) => floorTokens(cells).includes("launcher"));
  for (const id of ids) {
    const named = launcherRows.filter((cells) => cells[0].replaceAll("`", "") === id);
    assert.equal(
      named.length,
      1,
      `the landing gate "${id}" is registered in afk-run/src/afksync.mjs's LANDING_GATES but carries ${named.length} launcher-floor rows in docs/architecture/gates.md — a gate that refuses a land must have exactly one row on the page that claims to list every gate`,
    );
  }
  const live = steps();
  for (const cells of launcherRows) assertLauncherRow(cells, ids, live);
});

test("the landing registry's own claims hold: every entry carries the fields a row is derived from, and its bound is its default's bound", () => {
  for (const gate of LANDING_GATES) {
    assert.ok(gate.id, "a registry entry without an id cannot be pinned to a row");
    for (const field of ["judges", "executor", "boundSecs", "refusalKind", "defaults", "run", "option", "phase"]) {
      assert.ok(gate[field] !== undefined && gate[field] !== "", `the "${gate.id}" registry entry is missing its ${field} — the inventory row (or the dispatch) would be derived from nothing`);
    }
    assert.equal(
      gate.boundSecs,
      gate.defaults({}).timeoutSecs,
      `the "${gate.id}" entry's boundSecs (${gate.boundSecs}) drifts from its own default config's timeoutSecs — the row's bound would be a lie about the dispatch`,
    );
    assert.equal(typeof gate.run, "function", `the "${gate.id}" entry carries no runner — endOfRunSync would have nothing to call`);
  }
});

test("every gate row's floor cell uses the floor vocabulary — hook, human act, launcher, none — and the doc defines each token", () => {
  const text = doc();
  const vocabStart = text.indexOf("## The vocabulary, once");
  const vocabEnd = text.indexOf("## The layers");
  assert.ok(vocabStart > 0 && vocabEnd > vocabStart, "docs/architecture/gates.md must define its vocabulary before the layers section");
  const vocab = text.slice(vocabStart, vocabEnd);
  for (const token of FLOOR_VOCAB) {
    assert.ok(vocab.includes(`**${token}**`), `the floor token "${token}" is not defined in docs/architecture/gates.md's vocabulary section`);
  }
  for (const cells of gateRows()) {
    const step = cells[0].replaceAll("`", "");
    const tokens = floorTokens(cells);
    assert.ok(tokens.length >= 1, `the "${step}" row's floor cell carries no token`);
    for (const token of tokens) {
      assert.ok(
        FLOOR_VOCAB.includes(token),
        `the "${step}" row's floor cell says "${token}" — not one of the floor tokens (${FLOOR_VOCAB.join(", ")}); a floor cell is a falsifiable claim about this machine, not free prose`,
      );
    }
  }
});

test("a hook floor is backed by an invocation a .githooks/ file actually makes — dropping the step from the registry's push class fails the row that still claims hook", () => {
  const hookText = hookFileTexts().map(([, text]) => text).join("\n");
  const hookSteps = gateStepListFromHooks();
  gateRows().forEach((cells) => {
    const step = cells[0].replaceAll("`", "");
    if (!floorTokens(cells).includes("hook")) return;
    if (hookSteps.has(step)) {
      assert.ok(
        cells[3].includes(`verify-local.sh --only ${step}`),
        `the "${step}" row claims a hook floor but its wiring cell never names verify-local.sh --only ${step}`,
      );
    } else {
      const flags = executorFlagTokens(cells);
      assert.ok(
        flags.length > 0 && flags.every((f) => hookText.includes(f)),
        `the "${step}" row claims a hook floor but no .githooks/ file invokes its executor (derived flag arguments: ${flags.join(", ") || "none"}) — the hook no longer runs it, so the floor cell must drop the hook token`,
      );
    }
  });
});

test("a human act floor names npm run verify or verify-local.sh and no hook invokes the step — suite joining the registry's push class fails the suite row until its cell says hook", () => {
  const backed = hookBackedSteps(gateRows());
  for (const cells of gateRows()) {
    const step = cells[0].replaceAll("`", "");
    if (!floorTokens(cells).includes("human act")) continue;
    assert.ok(
      cells[3].includes("npm run verify") || cells[3].includes("verify-local.sh"),
      `the "${step}" row claims a human act floor but its wiring cell names neither npm run verify nor verify-local.sh`,
    );
    assert.ok(
      !backed.has(step),
      `the "${step}" row claims a human act floor but a hook now invokes the step — the registry classes it as a push step, so the floor cell must claim hook`,
    );
  }
});
