import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PUSH_HARNESS_TRIGGERS } from "../../../.github/scripts/domains.mjs";
import { ROOT, RUNNER, manifest, sitsUnder, fixtureMap, tempRepo, runPlanner, fallback, names } from "../../../harness/lib/domainmapkit.mjs";

test("a one-domain diff runs that domain's suite and names the host it did not run", () => {
  const repo = tempRepo();
  repo.commit("herdr/test/example.mjs");
  const { status, json, stderr } = runPlanner(repo.dir);
  assert.equal(status, 0, stderr);
  assert.deepEqual(names(json), ["herdr"]);
  assert.ok(json.skipped.some((s) => s.name === "host" && s.because.includes("untouched")), "the host must be named as skipped, not dropped");
  assert.equal(json.contract.paths[0], "test/contract-pin.test.mjs");
  assert.equal(fallback(repo.dir).stdout, "scoped\n", "the push gate's fallback scopes the same one-domain diff the general plan scopes");
  rmSync(repo.dir, { recursive: true, force: true });
});

test("a service contract edit escalates to its consumers, and a rendered source edit escalates to the host", () => {
  const contract = tempRepo();
  contract.commit("credential-proxy/README.md");
  const contractPlan = runPlanner(contract.dir);
  assert.equal(contractPlan.status, 0, contractPlan.stderr);
  assert.deepEqual(names(contractPlan.json), ["credential-proxy", "host"]);
  assert.equal(fallback(contract.dir).stdout, "scoped\n", "a contract edit stays scoped: consumer closure is ordinary planning's job, not --all's");
  rmSync(contract.dir, { recursive: true, force: true });

  const rendered = tempRepo();
  rendered.commit("herdr/src/broker.mjs");
  const renderedPlan = runPlanner(rendered.dir);
  assert.equal(renderedPlan.status, 0, renderedPlan.stderr);
  assert.deepEqual(names(renderedPlan.json), ["herdr", "host"]);
  assert.equal(fallback(rendered.dir).stdout, "scoped\n", "a rendered source edit stays scoped for the push gate too");
  rmSync(rendered.dir, { recursive: true, force: true });
});

test("a global trigger selects every domain, the manifest itself among them", () => {
  const global = tempRepo();
  global.commit(".github/scripts/example.mjs");
  const globalPlan = runPlanner(global.dir);
  assert.equal(globalPlan.status, 0, globalPlan.stderr);
  assert.deepEqual(names(globalPlan.json), fixtureMap().domains.map((d) => d.name).sort());
  assert.equal(fallback(global.dir).stdout, "all\n", "the push gate's fallback answers all on the same fixture the general plan selects every domain for");
  rmSync(global.dir, { recursive: true, force: true });
});

test("touching the manifest is a global trigger — the dependency surface moves with it", () => {
  const mapTouch = tempRepo();
  mapTouch.commit("domains.json", JSON.stringify({ ...fixtureMap(), note: "touched" }, null, 2));
  const mapTouchPlan = runPlanner(mapTouch.dir);
  assert.equal(mapTouchPlan.status, 0, mapTouchPlan.stderr);
  assert.deepEqual(names(mapTouchPlan.json), fixtureMap().domains.map((d) => d.name).sort(), "the manifest itself is a global trigger — the dependency surface moves with it");
  assert.equal(fallback(mapTouch.dir).stdout, "all\n");
  rmSync(mapTouch.dir, { recursive: true, force: true });
});

test("a docs-only diff selects no domain but still plans the contract group", () => {
  const docs = tempRepo();
  docs.commit("docs/notes.md");
  const docsPlan = runPlanner(docs.dir);
  assert.equal(docsPlan.status, 0, docsPlan.stderr);
  assert.deepEqual(names(docsPlan.json), []);
  assert.ok(docsPlan.json.exempt.some((e) => e.path === "docs/notes.md" && e.because.length > 10), "a docs-only diff must name why it ran nothing");
  assert.deepEqual(docsPlan.json.contract.paths, ["test/contract-pin.test.mjs"]);
  assert.equal(fallback(docs.dir).stdout, "scoped\n", "a docs-only diff stays scoped: the contract group still runs inside the scoped answer");
  rmSync(docs.dir, { recursive: true, force: true });
});

test("an unowned path refuses the plan instead of scoping to nothing", () => {
  const unowned = tempRepo();
  unowned.commit("new-tree/mystery.txt");
  const unownedPlan = runPlanner(unowned.dir);
  assert.equal(unownedPlan.status, 1, "an unowned path must fail the plan");
  assert.match(unownedPlan.stderr, /no domain owns new-tree\/mystery\.txt/);
  const unownedFallback = fallback(unowned.dir);
  assert.equal(unownedFallback.status, 1, "the fallback cannot answer an unowned path either");
  assert.equal(unownedFallback.stdout, "", "a refused answer prints nothing on stdout — the hook treats that as the whole tree");
  rmSync(unowned.dir, { recursive: true, force: true });
});

test("#2103 a deletion no row names selects every domain, while a deletion under an owned prefix names that row", () => {
  const vanished = tempRepo();
  vanished.commit("ratchet-left-behind.json");
  vanished.remove("ratchet-left-behind.json");
  const gonePlan = runPlanner(vanished.dir);
  assert.equal(gonePlan.status, 0, gonePlan.stderr);
  assert.deepEqual(names(gonePlan.json), fixtureMap().domains.map((d) => d.name).sort(), "a deleted path the manifest never named has no owner left to name it, and a row cannot be declared for a file the tree no longer tracks");
  assert.equal(fallback(vanished.dir).stdout, "all\n", "the push gate answers all on the same deletion the plan scopes to every domain");
  rmSync(vanished.dir, { recursive: true, force: true });

  const owned = tempRepo();
  owned.commit("herdr/test/removed.test.mjs");
  owned.remove("herdr/test/removed.test.mjs");
  const ownedPlan = runPlanner(owned.dir);
  assert.equal(ownedPlan.status, 0, ownedPlan.stderr);
  assert.deepEqual(names(ownedPlan.json), ["herdr"], "a deletion under a prefix a row owns still names that row — the map loses nothing because the file is gone");
  rmSync(owned.dir, { recursive: true, force: true });
});

test("a malformed map refuses the plan and the fallback alike", () => {
  const malformed = tempRepo({ manifestText: "{ not json" });
  const malformedPlan = runPlanner(malformed.dir);
  assert.equal(malformedPlan.status, 1);
  assert.match(malformedPlan.stderr, /does not parse/);
  assert.equal(fallback(malformed.dir).status, 1, "the fallback refuses a malformed map the same way");
  rmSync(malformed.dir, { recursive: true, force: true });
});

test("an unresolvable base refuses the plan and the fallback alike", () => {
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
  repo.commit("harness/lib/netguard.cjs");
  const general = runPlanner(repo.dir);
  assert.equal(general.status, 0, general.stderr);
  assert.deepEqual(names(general.json), ["host"], "general planning scopes the harness path to its owner");
  const fb = fallback(repo.dir);
  assert.equal(fb.status, 0, fb.stderr);
  assert.equal(fb.stdout, "all\n", "the push gate escalates: the suite's own harness moved");
  rmSync(repo.dir, { recursive: true, force: true });
});

test("#644 the fallback's harness list is the suite runner's own machinery, covered by the manifest's triggers except the domain-owned harness/lib", () => {
  assert.deepEqual(
    [...PUSH_HARNESS_TRIGGERS].sort(),
    [".github/scripts/domains.mjs", ".github/scripts/suite-guard.mjs", ".github/scripts/suite-heartbeat.mjs", ".github/scripts/suite-log-verdict.sh", "harness/lib/"].sort(),
    "the escalation rule must name the machinery it protects so a reader can judge it",
  );
  const map = manifest();
  for (const entry of PUSH_HARNESS_TRIGGERS) {
    if (entry === "harness/lib/") {
      assert.ok(
        map.domains.some((d) => d.paths.some((p) => sitsUnder(p, "harness/lib/netguard.cjs"))),
        "harness/lib must stay domain-owned: general planning scopes it, and the harness list is what escalates it for the push gate",
      );
      continue;
    }
    assert.ok(
      map.globalTriggers.some((t) => sitsUnder(t, entry)),
      `${entry} is in the harness list but no domains.json globalTrigger covers it — the rule and the manifest must agree`,
    );
    assert.ok(existsSync(join(ROOT, entry)), `${entry} is named in the harness list but does not exist at that path`);
  }
});

test("the function ratchet is a plain global trigger, and the file-length ratchet is gone from the manifest", () => {
  const ratchet = tempRepo();
  ratchet.commit(".functionlength-baseline.json");
  const scoped = runPlanner(ratchet.dir);
  assert.equal(scoped.status, 0, scoped.stderr);
  assert.deepEqual(names(scoped.json), fixtureMap().domains.map((d) => d.name).sort(), "the function ratchet decides what the whole tree's function census refuses, so a change to it re-runs every domain rather than one");
  assert.equal(fallback(ratchet.dir).stdout, "all\n");
  rmSync(ratchet.dir, { recursive: true, force: true });

  assert.ok(!manifest().globalTriggers.includes(".filelength-baseline.json"), "the file-length ceiling is absolute and writes no baseline, so its path is no longer a trigger that re-runs every domain");
  assert.ok(!existsSync(join(ROOT, ".filelength-baseline.json")), "the tree carries no file-length baseline for the absolute ceiling to be read past");
});
