/**
 * Seam: docs/architecture/gates.md — the enforcement model's inventory, pinned
 * to the live wiring in both directions. A hook, workflow, verify-local step,
 * npm gate script or landing gate that joins the repo without a row here fails
 * this suite, and so does a row whose wiring, implementation path or owning
 * suite no longer exists. The derivations read the wiring files themselves
 * (verify-local's --list, the .githooks and .github/workflows directories,
 * package.json) and afk-run/src/afksync.mjs's LANDING_GATES registry — the same
 * table endOfRunSync dispatches the landing gates from — so the doc cannot
 * ratify its own drift. The floor column speaks the five-token vocabulary of
 * ADR-0041 as extended by ADR-0044 (hook, human act, workflow only, launcher,
 * none) and the pin derives the hooks' actual invocations from the .githooks
 * files and the landing rows from the registry, so a floor cell whose claim no
 * wiring file backs fails too.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { LANDING_GATES, mergeBlockedLabel } from "../afk-run/src/afksync.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const DOC = join(ROOT, "docs", "architecture", "gates.md");
const VERIFY = join(ROOT, ".github", "scripts", "verify-local.sh");
const WORKFLOWS = join(ROOT, ".github", "workflows");
const HOOKS = join(ROOT, ".githooks");
const PKG = join(ROOT, "package.json");

const doc = () => readFileSync(DOC, "utf8");
const pkg = () => JSON.parse(readFileSync(PKG, "utf8"));

function trackedCounts(paths) {
  const unique = [...new Set(paths)];
  const r = spawnSync("git", ["ls-files", "--", ...unique], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `git ls-files ${unique.join(" ")}: ${r.stderr}`);
  const lines = r.stdout.split("\n").filter(Boolean);
  const map = new Map(unique.map((p) => [p, 0]));
  for (const line of lines) {
    for (const p of unique) {
      if (line === p || line.startsWith(`${p}/`)) map.set(p, map.get(p) + 1);
    }
  }
  return map;
}

function steps() {
  const r = spawnSync("bash", [VERIFY, "--list"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `verify-local.sh --list failed: ${r.stderr}`);
  return r.stdout.split("\n").filter(Boolean);
}

const backticked = (text, pattern) => [...text.matchAll(new RegExp("`(" + pattern + ")`", "g"))].map((m) => m[1]);

function gateRows() {
  const text = doc();
  const start = text.indexOf("## The gates");
  const end = text.indexOf("## The evals");
  assert.ok(start > 0 && end > start, "docs/architecture/gates.md must carry a '## The gates' section before '## The evals'");
  return text
    .slice(start, end)
    .split("\n")
    .filter((line) => line.startsWith("| `") && line.includes("|"))
    .map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim()))
    .filter((cells) => cells.length >= 6);
}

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

const FLOOR_VOCAB = ["hook", "human act", "workflow only", "launcher", "none"];

function floorTokens(cells) {
  const cell = cells[4];
  const head = cell.includes(" — ") ? cell.slice(0, cell.indexOf(" — ")) : cell;
  return head.replaceAll("*", "").split("+").map((t) => t.trim()).filter(Boolean);
}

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
  for (const cells of launcherRows) {
    const name = cells[0].replaceAll("`", "");
    assert.ok(
      ids.includes(name),
      `docs/architecture/gates.md's "${name}" row claims the launcher floor but LANDING_GATES registers only [${ids.join(", ")}] — a row advertising a landing gate the dispatch never runs`,
    );
    assert.ok(
      cells[3].includes("afk-run/src/afksync.mjs"),
      `the "${name}" row's wiring cell must name afk-run/src/afksync.mjs — the registry is the wiring the dispatch reads`,
    );
    for (const m of cells.join("|").matchAll(/--only ([a-z]+)/g)) {
      assert.ok(
        live.includes(m[1]),
        `the "${name}" row routes through verify-local step "${m[1]}", which .github/scripts/verify-local.sh does not run`,
      );
    }
    const gate = LANDING_GATES.find((g) => g.id === name);
    assert.ok(gate, `the "${name}" row claims the launcher floor but no registry entry matches its id`);
    const routed = mergeBlockedLabel(gate.refusalKind);
    if (routed === "ready-for-agent") {
      assert.ok(
        cells[5].includes("ready-for-agent"),
        `the "${name}" landing gate's refusal must label the merge-blocked bug ready-for-agent — a landing refusal is the next session's repair`,
      );
    } else {
      assert.equal(
        routed,
        "ready-for-human",
        `the "${name}" landing gate's refusal kind ${gate.refusalKind} routes somewhere #570's routing table does not name`,
      );
      assert.ok(
        cells[5].includes("ready-for-human"),
        `the "${name}" landing gate refuses as ${gate.refusalKind} → ready-for-human (#570) — the repair is the human's, and its refusal cell must say so`,
      );
    }
  }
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

function hookFileTexts() {
  return readdirSync(HOOKS).map((hook) => [`.githooks/${hook}`, readFileSync(join(HOOKS, hook), "utf8")]);
}

function gateStepListFromHooks() {
  const steps = new Set();
  for (const [, text] of hookFileTexts()) {
    const m = text.match(/GATE_STEPS=\(([^)]*)\)/);
    if (m) for (const step of m[1].split(/\s+/).filter(Boolean)) steps.add(step);
  }
  return steps;
}

function executorFlagTokens(cells) {
  const flags = [];
  for (const code of backticked(cells[2], "[^`]+")) {
    for (const m of code.matchAll(/--[\w-]+(?:[ =][^`\s|]+)?/g)) flags.push(m[0].trim());
  }
  return [...new Set(flags)];
}

function hookBackedSteps(rows) {
  const backed = gateStepListFromHooks();
  const hookText = hookFileTexts().map(([, text]) => text).join("\n");
  for (const cells of rows) {
    const step = cells[0].replaceAll("`", "");
    if (backed.has(step)) continue;
    const flags = executorFlagTokens(cells);
    if (flags.length > 0 && flags.every((f) => hookText.includes(f))) backed.add(step);
  }
  return backed;
}

test("every gate row's floor cell uses the floor vocabulary — hook, human act, workflow only, launcher, none — and the doc defines each token", () => {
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
        `the "${step}" row's floor cell says "${token}" — not one of the floor tokens (${FLOOR_VOCAB.join(", ")}); a floor cell is a falsifiable claim about this machine (ADR-0041), not free prose`,
      );
    }
  }
});

test("a hook floor is backed by an invocation a .githooks/ file actually makes — dropping the step from GATE_STEPS fails the row that still claims hook", () => {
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

test("a human act floor names npm run verify or verify-local.sh and no hook invokes the step — suite joining GATE_STEPS fails the suite row until its cell says hook", () => {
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
      `the "${step}" row claims a human act floor but a hook now invokes the step — GATE_STEPS in .githooks/pre-push carries it, so the floor cell must claim hook`,
    );
  }
});

test("a workflow-only floor names at least one tracked workflow", () => {
  const workflowRows = gateRows()
    .map((cells) => [cells[0].replaceAll("`", ""), cells])
    .filter(([, cells]) => floorTokens(cells).includes("workflow only"));
  const tracked = trackedCounts(
    workflowRows.flatMap(([, cells]) => [...cells[3].matchAll(/([a-z0-9-]+\.yml)/g)].map((m) => `.github/workflows/${m[1]}`)),
  );
  workflowRows.forEach(([step, cells]) => {
    const workflows = [...new Set([...cells[3].matchAll(/([a-z0-9-]+\.yml)/g)].map((m) => m[1]))];
    assert.ok(workflows.length >= 1, `the "${step}" row claims a workflow-only floor but its wiring cell names no workflow`);
    workflows.forEach((workflow) => {
      assert.equal(tracked.get(`.github/workflows/${workflow}`), 1, `the "${step}" row's workflow-only floor names ${workflow}, which is not tracked`);
    });
  });
});

function assertHooksAndWorkflowsNamed(text) {
  for (const hook of readdirSync(HOOKS)) {
    assert.ok(text.includes(`.githooks/${hook}`), `.githooks/${hook} is not named in docs/architecture/gates.md`);
  }
  for (const workflow of readdirSync(WORKFLOWS).filter((f) => f.endsWith(".yml"))) {
    assert.ok(text.includes(workflow), `.github/workflows/${workflow} is not named in docs/architecture/gates.md`);
  }
}

function assertBacktickedWiringTracked(text) {
  const workflowTokens = [...new Set(backticked(text, "[a-z0-9-]+\\.yml"))];
  const hookTokens = [...new Set(backticked(text, "\\.githooks/[A-Za-z0-9._-]+"))];
  const tracked = trackedCounts([...workflowTokens.map((t) => `.github/workflows/${t}`), ...hookTokens]);
  for (const token of workflowTokens) {
    assert.equal(
      tracked.get(`.github/workflows/${token}`),
      1,
      `docs/architecture/gates.md names ${token}, which is not a tracked workflow file`,
    );
  }
  for (const token of hookTokens) {
    assert.equal(tracked.get(token), 1, `docs/architecture/gates.md names ${token}, which is not tracked`);
  }
}

function assertGateScriptsNamed(text) {
  const scripts = pkg().scripts;
  const gateScripts = Object.entries(scripts)
    .filter(([, cmd]) => /verify-local\.sh|graphscan\.py|complexity\.test\.mjs|repowise/.test(cmd))
    .map(([name]) => name);
  assert.ok(gateScripts.length >= 4, `expected the gate scripts in package.json, found: ${gateScripts.join(", ")}`);
  for (const name of gateScripts) {
    assert.ok(
      text.includes(`npm run ${name}`),
      `package.json's "${name}" script runs a gate but docs/architecture/gates.md never names it — a reader cannot reach the command`,
    );
  }
  for (const token of new Set(backticked(text, "npm run [A-Za-z0-9:_-]+"))) {
    const name = token.slice("npm run ".length);
    assert.ok(name in scripts, `docs/architecture/gates.md names "${token}", which package.json does not define`);
  }
}

test("every hook, workflow and npm gate script is named, and every name resolves", () => {
  const text = doc();
  assertHooksAndWorkflowsNamed(text);
  assertBacktickedWiringTracked(text);
  assertGateScriptsNamed(text);
});

function docPathTokens(text) {
  const prefixes = ["bin/", "test/", "docs/", ".github/", ".githooks/", ".pi/", "comment-gate/"];
  const exact = ["package.json", "AGENTS.md", ".gitleaks.toml"];
  const tokens = [...new Set(backticked(text, "[\\.A-Za-z0-9_/-]+"))];
  return tokens
    .filter((token) => prefixes.some((p) => token.startsWith(p)) || exact.includes(token))
    .map((token) => (token.endsWith("/") ? token.slice(0, -1) : token));
}

function gateRowSuitePaths() {
  const rowPaths = [];
  for (const cells of gateRows()) {
    const suite = cells[cells.length - 1];
    const paths = backticked(suite, "(?:[A-Za-z0-9_-]+/)?test/[A-Za-z0-9_./-]+\\.test\\.mjs");
    if (suite.includes("no in-repo suite")) {
      assert.equal(paths.length, 0, `a row claiming "no in-repo suite" names one anyway: ${suite}`);
      continue;
    }
    assert.ok(paths.length >= 1, `a gate row must name its owning suite (or say "no in-repo suite"), got: ${suite}`);
    rowPaths.push(paths);
  }
  return rowPaths;
}

function assertPathsTracked(tokens, extra) {
  const tracked = trackedCounts([...tokens, ...extra]);
  for (const token of tokens) {
    assert.ok(tracked.get(token) > 0, `docs/architecture/gates.md names ${token}, which is not tracked`);
  }
  return tracked;
}

function assertOwningSuitesSwept(rowPaths, tracked, sweeps) {
  for (const paths of rowPaths) {
    for (const path of paths) {
      assert.equal(tracked.get(path), 1, `owning suite ${path} is not tracked`);
      assert.ok(sweeps(path), `${path} is matched by no npm-test glob, so it never runs`);
    }
  }
}

test("every repo path the doc names is tracked, and every gate row names a swept owning suite", () => {
  const text = doc();
  const pathTokens = docPathTokens(text);
  const rowPaths = gateRowSuitePaths();
  const tracked = assertPathsTracked(pathTokens, rowPaths.flat());
  const pkgScripts = pkg().scripts.test;
  const globs = [...pkgScripts.matchAll(/"([^"]+\.test\.mjs)"/g)].map((m) => m[1]);
  const sweeps = (file) =>
    globs.some((g) => {
      const m = g.match(/^(.*)\/\*\.test\.mjs$/);
      return m ? new RegExp(`^${m[1]}/[^/]+\\.test\\.mjs$`).test(file) : false;
    });
  assertOwningSuitesSwept(rowPaths, tracked, sweeps);
});

test("every ADR the doc cites exists, and the doc's own ruling is one of them", () => {
  const cited = new Set([...doc().matchAll(/docs\/adr\/[0-9]{4}-[a-z0-9-]+\.md/g)].map((m) => m[0]));
  assert.ok(cited.size >= 3, `expected the gate rulings cited by path, found: ${[...cited].join(", ")}`);
  const tracked = trackedCounts([...cited]);
  for (const path of cited) {
    assert.equal(tracked.get(path), 1, `docs/architecture/gates.md cites ${path}, which is not tracked`);
  }
  assert.ok(
    [...cited].some((p) => p.includes("0034")),
    "the doc must cite the ADR that rules it — the inventory is a decision, not only a table",
  );
});
