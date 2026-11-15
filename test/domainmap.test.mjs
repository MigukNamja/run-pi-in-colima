/**
 * Seam: domains.json + docs/architecture/gates.md (## Change-scoped selection).
 * The change-scoped verify is only safe if the map is true in both directions:
 * every tracked file is owned exactly once, every domain's suite is exactly the
 * globs package.json runs for it, every published contract names its consumers
 * and its pin, and the doc's table is the JSON's table. The planner's own
 * behaviour — touched path → domain, contract escalation, global triggers,
 * exemptions, and the fail-closed paths — is exercised in throwaway git repos,
 * so a diff can never be scoped by a map that has drifted from the tree.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PUSH_HARNESS_TRIGGERS } from "../.github/scripts/domains.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const RUNNER = join(ROOT, ".github", "scripts", "domains.mjs");
const MANIFEST = join(ROOT, "domains.json");
const DOC = join(ROOT, "docs", "architecture", "gates.md");
const PKG = join(ROOT, "package.json");
const VERIFY = join(ROOT, ".github", "scripts", "verify-local.sh");

const manifest = () => JSON.parse(readFileSync(MANIFEST, "utf8"));
const doc = () => readFileSync(DOC, "utf8");

function git(args, cwd = ROOT) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

const tracked = () => git(["ls-files"]).split("\n").filter(Boolean);

function matches(prefix, path) {
  return path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);
}

function backtickedIn(text, pattern) {
  return [...text.matchAll(new RegExp(`\`(${pattern})\``, "g"))].map((m) => m[1]);
}

function globToRegExp(glob) {
  const m = glob.match(/^(.*)\/\*\.test\.mjs$/);
  assert.ok(m, `${glob} is not a <dir>/*.test.mjs glob`);
  return new RegExp(`^${m[1].replaceAll(".", "\\.")}/[^/]+\\.test\\.mjs$`);
}

const rootGlobs = () => manifest().domains.flatMap((d) => d.suite.flatMap((s) => s.rootGlobs ?? []));

function sweptByRootSuite(file) {
  return rootGlobs().some((glob) => globToRegExp(glob).test(file));
}

function contractPaths(domain) {
  return (domain.contracts || []).map((c) => c.path);
}

test("every tracked file is owned by exactly one domain, a global trigger, or a named exemption", () => {
  const map = manifest();
  const missing = [];
  const doubled = [];
  for (const path of tracked()) {
    const triggers = map.globalTriggers.filter((t) => matches(t, path));
    const owners = map.domains.filter((d) => d.paths.some((p) => matches(p, path)));
    const exemptions = (map.exempt || []).filter((e) => matches(e.path, path));
    const claims = triggers.length + owners.length + exemptions.length;
    if (claims === 0) missing.push(path);
    if (owners.length > 1) doubled.push(`${path} is owned by ${owners.map((d) => d.name).join(" and ")}`);
    if (owners.length > 0 && claims > owners.length) doubled.push(`${path} is both owned and triggered/exempt`);
  }
  assert.deepEqual(doubled, [], "a path may have one owner");
  assert.deepEqual(
    missing.slice(0, 10),
    [],
    `${missing.length} tracked paths are owned by no domain and exempted by none — add a row to domains.json or an exemption with its reason`,
  );
});

test("every declared path, trigger and exemption is tracked — a stale map row would scope a diff to nothing", () => {
  const map = manifest();
  const declared = [
    ...map.domains.flatMap((d) => [...d.paths, ...contractPaths(d), ...(d.requires || []).map((r) => r.path)]),
    ...map.globalTriggers,
    ...(map.exempt || []).map((e) => e.path),
    ...map.contractSuites.map((s) => s.path),
  ];
  const hitsByPath = new Map(
    [...new Set(declared)]
      .filter((path) => !path.endsWith("node_modules"))
      .map((path) => [path, git(["ls-files", "--", path]).split("\n").filter(Boolean)]),
  );
  const stale = [...hitsByPath].filter(([, hits]) => hits.length === 0).map(([path]) => path);
  assert.deepEqual(stale, [], "these domains.json paths match no tracked file");
});

test("each domain's suite is exactly the globs package.json runs for it, once each, and every glob sweeps a file", () => {
  const map = manifest();
  const script = JSON.parse(readFileSync(PKG, "utf8")).scripts.test;
  const inRootSuite = [...script.matchAll(/"([^"]+\.test\.mjs)"/g)].map((m) => m[1]);
  const declared = rootGlobs();
  assert.deepEqual([...declared].sort(), [...inRootSuite].sort(), "domains.json's rootGlobs must be package.json's npm test globs, and no more");
  assert.equal(new Set(declared).size, declared.length, "a glob may be owned by one domain only");
  const allGlobs = map.domains.flatMap((d) => d.suite.flatMap((e) => e.rootGlobs ?? []));
  const swept = new Set(allGlobs.filter((glob) => git(["ls-files", "--", glob]).split("\n").filter(Boolean).length > 0));
  for (const domain of map.domains) {
    for (const entry of domain.suite) {
      assert.ok(typeof entry.command === "string" && entry.command.length > 0, `${domain.name} carries a suite entry with no command`);
      for (const glob of entry.rootGlobs ?? []) {
        assert.ok(entry.command.includes(glob), `${domain.name}'s command does not run its declared glob ${glob}`);
        assert.ok(swept.has(glob), `${glob} matches no tracked test`);
      }
    }
    const suiteInRoot = domain.suite.some((s) => (s.rootGlobs ?? []).length > 0);
    assert.equal(suiteInRoot, domain.rootSuite !== false, `${domain.name}: rootSuite must say whether npm test runs it`);
  }
});

function pinTexts(domains) {
  const pins = [...new Set(domains.flatMap((d) => (d.contracts || []).filter((c) => c.pin).map((c) => c.pin)))];
  return new Map(
    pins.map((pin) => [
      pin,
      git(["ls-files", "--", pin]).trim() ? readFileSync(join(ROOT, pin), "utf8") : null,
    ]),
  );
}

function assertContractPin(domain, contract, pinText) {
  assert.ok(pinText !== null, `${domain.name}'s contract ${contract.path} names pin ${contract.pin}, which is not tracked`);
  assert.ok(
    pinText.includes(contract.path) || pinText.includes(domain.name),
    `${contract.pin} is declared as the pin for ${contract.path} but names neither the contract nor ${domain.name}`,
  );
}

function assertContract(domain, contract, names, pins) {
  assert.ok(contract.because && contract.because.length > 20, `${domain.name}'s contract ${contract.path} needs a because`);
  assert.ok(domain.paths.some((p) => matches(p, contract.path)), `${domain.name}'s contract ${contract.path} lies outside its own paths`);
  for (const consumer of contract.consumers || []) {
    assert.ok(names.includes(consumer), `${domain.name}'s contract ${contract.path} names consumer ${consumer}, which is no domain`);
    assert.notEqual(consumer, domain.name, `${domain.name}'s contract ${contract.path} names itself as its consumer`);
  }
  if ((contract.consumers || []).length === 0) {
    assert.ok(contract.unconsumedBecause && contract.unconsumedBecause.length > 20, `${domain.name}'s contract ${contract.path} has no consumer and no unconsumedBecause`);
  }
  if (contract.pin) assertContractPin(domain, contract, pins.get(contract.pin));
}

test("every service folder's README is a declared contract, and every contract has a because, a tracked path and real consumers", () => {
  const map = manifest();
  const names = map.domains.map((d) => d.name);
  const pins = pinTexts(map.domains);
  const readmeTracked = new Set(
    map.domains.map((d) => d.name).filter((name) => git(["ls-files", "--", `${name}/README.md`]).trim()),
  );
  for (const domain of map.domains) {
    const folded = contractPaths(domain);
    if (readmeTracked.has(domain.name)) {
      assert.ok(
        folded.includes(`${domain.name}/README.md`),
        `${domain.name}/README.md is tracked but is not one of ${domain.name}'s declared contracts — a folder contract that is not declared is not escalated to anyone`,
      );
    }
    for (const contract of domain.contracts || []) {
      assertContract(domain, contract, names, pins);
    }
    if ((domain.contracts || []).length === 0) {
      assert.ok(domain.contractlessBecause && domain.contractlessBecause.length > 20, `${domain.name} publishes no contract and says nothing about why`);
    }
  }
});

test("the always-run contract group is non-empty, tracked, swept and argues for each member", () => {
  const map = manifest();
  assert.ok(map.contractSuites.length > 0, "the contract group is what a domain-only run still verifies — it may not be empty");
  const trackedSuites = new Set(
    map.contractSuites.map((entry) => entry.path).filter((p) => git(["ls-files", "--", p]).trim()),
  );
  for (const entry of map.contractSuites) {
    assert.ok(trackedSuites.has(entry.path), `the contract group names ${entry.path}, which is not tracked`);
    assert.ok(sweptByRootSuite(entry.path), `the contract group names ${entry.path}, which no npm-test glob sweeps`);
    assert.ok(entry.because && entry.because.length > 20, `the contract group names ${entry.path} without saying what it pins`);
  }
  for (const domain of map.domains) {
    for (const contract of domain.contracts || []) {
      if (!contract.pin || !contract.pin.startsWith("test/")) continue;
      assert.ok(
        map.contractSuites.some((s) => s.path === contract.pin),
        `${contract.pin} pins ${contract.path} but is a root test outside the always-run contract group, so a domain-only diff would never run it`,
      );
    }
  }
});

function selectionTable() {
  const text = doc();
  const start = text.indexOf("## Change-scoped selection");
  const end = text.indexOf("\n## ", start + 1);
  assert.ok(start > 0, "docs/architecture/gates.md must carry a '## Change-scoped selection' section");
  const section = text.slice(start, end > start ? end : text.length);
  const rows = section
    .split("\n")
    .filter((line) => line.startsWith("| `"))
    .map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim()))
    .filter((cells) => cells.length === 3);
  assert.ok(rows.length > 0, "the change-scoped selection section must carry the domain table");
  return { section, rows };
}

function assertDomainRow(domain, byName) {
  const cells = byName.get(domain.name);
  assert.ok(cells, `the doc has no row for ${domain.name}`);
  const docPaths = backtickedIn(cells[1], "[\\.A-Za-z0-9_/-]+");
  assert.deepEqual([...docPaths].sort(), [...domain.paths].sort(), `the ${domain.name} row's paths cell is not domains.json's paths`);
  const named = new Set(backtickedIn(cells[2], "[\\.A-Za-z0-9_/-]+"));
  const allowed = new Set([...contractPaths(domain), ...(domain.contracts || []).flatMap((c) => c.consumers || [])]);
  for (const token of named) {
    assert.ok(allowed.has(token), `the ${domain.name} row's contract cell names ${token}, which is neither one of its contract paths nor a declared consumer`);
  }
  for (const contract of contractPaths(domain)) {
    assert.ok(named.has(contract), `the ${domain.name} row never names its contract ${contract}`);
  }
  for (const consumer of (domain.contracts || []).flatMap((c) => c.consumers || [])) {
    assert.ok(named.has(consumer), `the ${domain.name} row never names its consumer ${consumer}`);
  }
}

test("the doc's domain table is the map's table — names, paths and contracts in both directions", () => {
  const map = manifest();
  const { section, rows } = selectionTable();
  const byName = new Map(rows.map((cells) => [cells[0].replaceAll("`", ""), cells]));
  assert.deepEqual([...byName.keys()].sort(), map.domains.map((d) => d.name).sort(), "the doc's domain rows and domains.json's domains must be the same set");
  map.domains.forEach((domain) => assertDomainRow(domain, byName));
  for (const token of ["domains.json", ".github/scripts/domains.mjs", "--all", "--strict"]) {
    assert.ok(section.includes(token), `the change-scoped selection section must name ${token}`);
  }
});

test("verify-local delegates its suite step to the scoped runner and forwards the flags it promises", () => {
  const text = readFileSync(join(ROOT, ".github", "scripts", "verifylocallib", "steps.sh"), "utf8");
  const suiteCall = text.match(/step_suite\(\) \{[\s\S]*?\n\}/);
  assert.ok(suiteCall, "verify-local's suite module must define step_suite");
  for (const token of ["domains.mjs", "--base", "--log"]) {
    assert.ok(suiteCall[0].includes(token), `step_suite no longer forwards ${token} to the scoped runner`);
  }
  const help = readFileSync(join(ROOT, ".github", "scripts", "verifylocallib", "usage.txt"), "utf8");
  assert.ok(help.includes("--all"), "verify-local's usage must document --all, the whole-tree form");
});

function fixtureMap() {
  const map = manifest();
  const noop = { command: "node -e \"process.exit(0)\"", tap: false, bite: false, rootGlobs: [] };
  return {
    ...map,
    domains: map.domains.map((domain) => ({ ...domain, suite: [{ ...noop }], requires: [] })),
    contractSuites: [{ path: "test/contract-pin.test.mjs", because: "a fixture contract pin that must always run" }],
  };
}

function tempRepo({ manifestText = JSON.stringify(fixtureMap(), null, 2) } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "domainmap-"));
  const run = (args) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} in fixture: ${r.stderr}`);
  };
  writeFileSync(join(dir, "domains.json"), manifestText);
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, "test", "contract-pin.test.mjs"), "import { test } from 'node:test';\ntest('pin', () => {});\n");
  run(["init", "-q", "-b", "main"]);
  run(["add", "-A"]);
  run(["commit", "-q", "-m", "base"]);
  const base = spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim();
  return { dir, base, commit: (path, content = "x\n") => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
    run(["add", "-A"]);
    run(["commit", "-q", "-m", `touch ${path}`]);
  } };
}

function plan(dir, args = []) {
  const r = spawnSync(process.execPath, [RUNNER, "plan", "--root", dir, "--base", "HEAD~1", "--json", ...args], { cwd: dir, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json: r.status === 0 ? JSON.parse(r.stdout) : null };
}

function fallback(dir, args = []) {
  const r = spawnSync(process.execPath, [RUNNER, "plan", "--fallback-all", "--root", dir, "--base", "HEAD~1", ...args], { cwd: dir, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function names(json) {
  return json.selected.map((entry) => entry.name).sort();
}

test("a cockpit-only diff runs the cockpit's suite and names the host it did not run", () => {
  const repo = tempRepo();
  repo.commit("vito/front-end/src/api/client.ts");
  const { status, json, stderr } = plan(repo.dir);
  assert.equal(status, 0, stderr);
  assert.deepEqual(names(json), ["vito/front-end"]);
  assert.ok(json.skipped.some((s) => s.name === "host" && s.because.includes("untouched")), "the host must be named as skipped, not dropped");
  assert.equal(json.contract.paths[0], "test/contract-pin.test.mjs");
  assert.equal(fallback(repo.dir).stdout, "scoped\n", "the push gate's fallback scopes the same one-domain diff the general plan scopes");
  rmSync(repo.dir, { recursive: true, force: true });
});

test("a service contract edit escalates to its consumers, and a rendered source edit escalates to the host", () => {
  const contract = tempRepo();
  contract.commit("vito/back-end/README.md");
  const contractPlan = plan(contract.dir);
  assert.equal(contractPlan.status, 0, contractPlan.stderr);
  assert.deepEqual(names(contractPlan.json), ["vito/back-end", "vito/front-end"]);
  assert.equal(fallback(contract.dir).stdout, "scoped\n", "a contract edit stays scoped: consumer closure is ordinary planning's job, not --all's");
  rmSync(contract.dir, { recursive: true, force: true });

  const rendered = tempRepo();
  rendered.commit("herdr/src/broker.mjs");
  const renderedPlan = plan(rendered.dir);
  assert.equal(renderedPlan.status, 0, renderedPlan.stderr);
  assert.deepEqual(names(renderedPlan.json), ["herdr", "host"]);
  assert.equal(fallback(rendered.dir).stdout, "scoped\n", "a rendered source edit stays scoped for the push gate too");
  rmSync(rendered.dir, { recursive: true, force: true });
});

test("a global trigger selects every domain, and a docs-only diff selects none but still plans the contract group", () => {
  const global = tempRepo();
  global.commit(".github/workflows/test.yml");
  const globalPlan = plan(global.dir);
  assert.equal(globalPlan.status, 0, globalPlan.stderr);
  assert.deepEqual(names(globalPlan.json), fixtureMap().domains.map((d) => d.name).sort());
  assert.equal(fallback(global.dir).stdout, "all\n", "the push gate's fallback answers all on the same fixture the general plan selects every domain for");
  rmSync(global.dir, { recursive: true, force: true });

  const mapTouch = tempRepo();
  mapTouch.commit("domains.json", JSON.stringify({ ...fixtureMap(), note: "touched" }, null, 2));
  const mapTouchPlan = plan(mapTouch.dir);
  assert.equal(mapTouchPlan.status, 0, mapTouchPlan.stderr);
  assert.deepEqual(names(mapTouchPlan.json), fixtureMap().domains.map((d) => d.name).sort(), "the manifest itself is a global trigger — the dependency surface moves with it");
  assert.equal(fallback(mapTouch.dir).stdout, "all\n");
  rmSync(mapTouch.dir, { recursive: true, force: true });

  const docs = tempRepo();
  docs.commit("docs/notes.md");
  const docsPlan = plan(docs.dir);
  assert.equal(docsPlan.status, 0, docsPlan.stderr);
  assert.deepEqual(names(docsPlan.json), []);
  assert.ok(docsPlan.json.exempt.some((e) => e.path === "docs/notes.md" && e.because.length > 10), "a docs-only diff must name why it ran nothing");
  assert.deepEqual(docsPlan.json.contract.paths, ["test/contract-pin.test.mjs"]);
  assert.equal(fallback(docs.dir).stdout, "scoped\n", "a docs-only diff stays scoped: the contract group still runs inside the scoped answer");
  rmSync(docs.dir, { recursive: true, force: true });
});

test("an unowned path, a malformed map and an unresolvable base each refuse the plan instead of scoping to nothing", () => {
  const unowned = tempRepo();
  unowned.commit("new-tree/mystery.txt");
  const unownedPlan = plan(unowned.dir);
  assert.equal(unownedPlan.status, 1, "an unowned path must fail the plan");
  assert.match(unownedPlan.stderr, /no domain owns new-tree\/mystery\.txt/);
  const unownedFallback = fallback(unowned.dir);
  assert.equal(unownedFallback.status, 1, "the fallback cannot answer an unowned path either");
  assert.equal(unownedFallback.stdout, "", "a refused answer prints nothing on stdout — the hook treats that as the whole tree");
  rmSync(unowned.dir, { recursive: true, force: true });

  const malformed = tempRepo({ manifestText: "{ not json" });
  const malformedPlan = plan(malformed.dir);
  assert.equal(malformedPlan.status, 1);
  assert.match(malformedPlan.stderr, /does not parse/);
  assert.equal(fallback(malformed.dir).status, 1, "the fallback refuses a malformed map the same way");
  rmSync(malformed.dir, { recursive: true, force: true });

  const moved = tempRepo();
  const r = spawnSync(process.execPath, [RUNNER, "plan", "--root", moved.dir, "--base", "no-such-ref", "--json"], { cwd: moved.dir, encoding: "utf8" });
  assert.equal(r.status, 1, "an unresolvable base must fail the plan");
  assert.match(r.stderr, /cannot read the diff against no-such-ref/);
  const movedFallback = fallback(moved.dir, ["--base", "no-such-ref"]);
  assert.equal(movedFallback.status, 1, "the fallback cannot resolve an unresolvable base either");
  assert.equal(movedFallback.stdout, "");
  rmSync(moved.dir, { recursive: true, force: true });
});

test("#644 a test-harness touch escalates the push gate's fallback while general planning scopes it to the owning domain", () => {
  const repo = tempRepo();
  repo.commit("test/lib/netguard.cjs");
  const general = plan(repo.dir);
  assert.equal(general.status, 0, general.stderr);
  assert.deepEqual(names(general.json), ["host"], "general planning scopes the harness path to its owner");
  const fb = fallback(repo.dir);
  assert.equal(fb.status, 0, fb.stderr);
  assert.equal(fb.stdout, "all\n", "the push gate escalates: the suite's own harness moved");
  rmSync(repo.dir, { recursive: true, force: true });
});

test("#644 the fallback's harness list is the suite runner's own machinery, covered by the manifest's triggers except the domain-owned test/lib", () => {
  assert.deepEqual(
    [...PUSH_HARNESS_TRIGGERS].sort(),
    [".github/scripts/domains.mjs", ".github/scripts/suite-guard.mjs", ".github/scripts/suite-heartbeat.mjs", ".github/scripts/suite-log-verdict.sh", "test/lib/"].sort(),
    "the escalation rule must name the machinery it protects so a reader can judge it",
  );
  const map = manifest();
  for (const entry of PUSH_HARNESS_TRIGGERS) {
    if (entry === "test/lib/") {
      assert.ok(
        map.domains.some((d) => d.paths.some((p) => matches(p, "test/lib/netguard.cjs"))),
        "test/lib must stay domain-owned: general planning scopes it, and the harness list is what escalates it for the push gate",
      );
      continue;
    }
    assert.ok(
      map.globalTriggers.some((t) => matches(t, entry)),
      `${entry} is in the harness list but no domains.json globalTrigger covers it — the rule and the manifest must agree`,
    );
    assert.ok(existsSync(join(ROOT, entry)), `${entry} is named in the harness list but does not exist at that path`);
  }
});

test("#560 a failing domain suite publishes its full log under .sandcastle/logs and names that durable path", () => {
  const map = fixtureMap();
  map.domains = map.domains.map((d) =>
    d.name === "host"
      ? { ...d, requires: [], suite: [{ command: "printf 'TAP version 13\\nnot ok 1 - boom\\n'; exit 1", tap: false, bite: false, rootGlobs: [] }] }
      : d,
  );
  const repo = tempRepo({ manifestText: JSON.stringify(map, null, 2) });
  repo.commit("vito/front-end/src/api/client.ts");
  const scratch = mkdtempSync(join(tmpdir(), "domainmap-log-"));
  const r = spawnSync(process.execPath, [RUNNER, "run", "--root", repo.dir, "--base", "HEAD~1", "--all", "--log", join(scratch, "run.log")], {
    cwd: repo.dir,
    encoding: "utf8",
  });
  assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /FAIL host/);
  const shown = r.stdout.match(/^ {3}log {2}(\S+)$/m)?.[1];
  assert.ok(shown, `the failing log path must be printed, got:\n${r.stdout}`);
  assert.ok(shown.startsWith(join(repo.dir, ".sandcastle", "logs")), `the named log must outlive the ephemeral run log: ${shown}`);
  assert.ok(existsSync(shown), "the named file must exist after the run");
  assert.match(readFileSync(shown, "utf8"), /not ok 1 - boom/);
  rmSync(scratch, { recursive: true, force: true });
  rmSync(repo.dir, { recursive: true, force: true });
});

test("run mode executes every selected suite under --all — the deps step provisions declared requires before any suite runs", () => {
  const repo = tempRepo();
  try {
    repo.commit("vito/front-end/src/api/client.ts");
    const scopedLog = join(mkdtempSync(join(tmpdir(), "domainmap-log-")), "run.log");
    const scoped = spawnSync(process.execPath, [RUNNER, "run", "--root", repo.dir, "--base", "HEAD~1", "--log", scopedLog], { cwd: repo.dir, encoding: "utf8" });
    assert.equal(scoped.status, 0, `${scoped.stdout}\n${scoped.stderr}`);
    assert.match(scoped.stdout, /PASS vito\/front-end/);
    assert.doesNotMatch(scoped.stdout, /PASS host/, "an untouched domain's suite must not run");
    assert.match(scoped.stdout, /PASS contract/);
    const all = spawnSync(process.execPath, [RUNNER, "run", "--root", repo.dir, "--base", "HEAD~1", "--all", "--log", scopedLog], { cwd: repo.dir, encoding: "utf8" });
    assert.equal(all.status, 0, `${all.stdout}\n${all.stderr}`);
    assert.match(all.stdout, /PASS host/);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("#600: run mode refuses a stale served tree naming both hashes and runs the suite once the tree is served fresh", () => {
  const served = JSON.parse(JSON.stringify(fixtureMap()));
  const fe = served.domains.find((domain) => domain.name === "vito/front-end");
  fe.requires = [{ path: "vito/front-end/node_modules", hint: "echo no", servedBy: "FE_MARKER", servedLockfile: "vito/front-end/fe-lock.txt" }];
  const repo = tempRepo({ manifestText: JSON.stringify(served, null, 2) });
  try {
    const marker = join(repo.dir, "vito", "front-end", "fe-baked-marker");
    const manifestPath = join(repo.dir, "domains.json");
    writeFileSync(manifestPath, readFileSync(manifestPath, "utf8").replace("FE_MARKER", marker));
    const current = createHash("sha256").update("lock v1\n").digest("hex");
    repo.commit("vito/front-end/fe-lock.txt", "lock v1\n");
    const baked = createHash("sha256").update("older lock\n").digest("hex");
    writeFileSync(marker, `${baked}\n`);
    const runArgs = ["--root", repo.dir, "--base", "HEAD~1", "--log", join(mkdtempSync(join(tmpdir(), "domainmap-log-")), "run.log")];
    const stale = spawnSync(process.execPath, [RUNNER, "run", ...runArgs], { cwd: repo.dir, encoding: "utf8" });
    assert.equal(stale.status, 1, `${stale.stdout}\n${stale.stderr}`);
    assert.match(stale.stdout, /FAIL vito\/front-end/);
    assert.match(stale.stdout, /the baked tree is stale/);
    assert.match(stale.stdout, new RegExp(baked), "the baked tree's lockfile hash must be named");
    assert.match(stale.stdout, new RegExp(current), "the current lockfile's hash must be named");
    writeFileSync(marker, `${current}\n`);
    const fresh = spawnSync(process.execPath, [RUNNER, "run", ...runArgs], { cwd: repo.dir, encoding: "utf8" });
    assert.equal(fresh.status, 0, `${fresh.stdout}\n${fresh.stderr}`);
    assert.match(fresh.stdout, /PASS vito\/front-end/);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("#621 a run states its egress rung once — a marked run says it builds no rung, an unmarked run names the rung it selected", () => {
  const repo = tempRepo();
  try {
    repo.commit("vito/front-end/src/api/client.ts");
    const log = join(mkdtempSync(join(tmpdir(), "domainmap-log-")), "run.log");
    const marked = spawnSync(
      process.execPath,
      [RUNNER, "run", "--root", repo.dir, "--base", "HEAD~1", "--all", "--log", log],
      { cwd: repo.dir, encoding: "utf8", env: { ...process.env, RPI_EGRESS_DENIED_NS: "docker" } },
    );
    assert.equal(marked.status, 0, `${marked.stdout}\n${marked.stderr}`);
    const markedLines = marked.stderr.split("\n").filter((l) => l.startsWith("egress deny: "));
    assert.equal(markedLines.length, 1, `one egress line per process, never one per domain:\n${marked.stderr}`);
    assert.match(markedLines[0], /^egress deny: marker — /);
    assert.match(markedLines[0], /mechanism: docker/, "the inherited mechanism is named");
    assert.match(markedLines[0], /this run builds no rung/, "a green here exercised the outer wrap, not the docker rung");

    const { RPI_EGRESS_DENIED_NS: _marker, ...unmarkedEnv } = process.env;
    const unmarked = spawnSync(
      process.execPath,
      [RUNNER, "run", "--root", repo.dir, "--base", "HEAD~1", "--all", "--log", log],
      { cwd: repo.dir, encoding: "utf8", env: unmarkedEnv },
    );
    assert.equal(unmarked.status, 0, `${unmarked.stdout}\n${unmarked.stderr}`);
    const unmarkedLines = unmarked.stderr.split("\n").filter((l) => l.startsWith("egress deny: "));
    assert.equal(unmarkedLines.length, 1, `one egress line per process:\n${unmarked.stderr}`);
    assert.match(
      unmarkedLines[0],
      /^egress deny: (unshare rung|docker rung|UNAVAILABLE)/,
      `the rung the host actually selected is named: ${unmarkedLines[0]}`,
    );
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("#610 the domains runner answers through a symlinked entry path (macOS /var -> /private/var)", () => {
  const link = mkdtempSync(join(tmpdir(), "domainmap-link-"));
  const repo = tempRepo();
  try {
    symlinkSync(join(ROOT, ".github", "scripts"), join(link, "scripts"));
    repo.commit("vito/front-end/src/api/client.ts");
    const r = spawnSync(
      process.execPath,
      [join(link, "scripts", "domains.mjs"), "plan", "--root", repo.dir, "--base", "HEAD~1", "--json"],
      { cwd: repo.dir, encoding: "utf8" },
    );
    assert.equal(r.status, 0, `the runner must answer, not fall silent, when its entry path resolves through a symlink:\n${r.stdout}${r.stderr}`);
    assert.deepEqual(names(JSON.parse(r.stdout)), ["vito/front-end"], "the plan must be printed, not a silent exit 0");
  } finally {
    rmSync(link, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("#610 no entry guard in .github/scripts carries the string-form identity check — the silent-pass hazard", () => {
  const stringForm = /import\.meta\.url\s*={2,3}\s*pathToFileURL\(|pathToFileURL\([^)]*\)(?:\.href)?\s*={2,3}\s*import\.meta\.url/;
  const offenders = readdirSync(join(ROOT, ".github", "scripts"))
    .filter((f) => f.endsWith(".mjs"))
    .filter((f) => stringForm.test(readFileSync(join(ROOT, ".github", "scripts", f), "utf8")));
  assert.deepEqual(
    offenders,
    [],
    "an entry guard must compare realpathSync(argv[1]) with realpathSync(fileURLToPath(import.meta.url)), false on throw — the string form falls silent when the entry path resolves through a symlink",
  );
});
