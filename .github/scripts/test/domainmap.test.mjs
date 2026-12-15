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
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, PKG, manifest, doc, domainMapGit, tracked, sitsUnder, backtickedIn, rootGlobs, contractPaths, names } from "../../../harness/lib/domainmapkit.mjs";

test("every tracked file is owned by exactly one domain, a global trigger, or a named exemption", () => {
  const map = manifest();
  const missing = [];
  const doubled = [];
  for (const path of tracked()) {
    const triggers = map.globalTriggers.filter((t) => sitsUnder(t, path));
    const owners = map.domains.filter((d) => d.paths.some((p) => sitsUnder(p, path)));
    const exemptions = (map.exempt || []).filter((e) => sitsUnder(e.path, path));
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
      .map((path) => [path, domainMapGit(["ls-files", "--", path]).split("\n").filter(Boolean)]),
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
  const swept = new Set(allGlobs.filter((glob) => domainMapGit(["ls-files", "--", `:(glob)${glob}`]).split("\n").filter(Boolean).length > 0));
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

test("#1801 the guard that judges the dependency index is an always-run pin, because its locators reach outside the host domain", () => {
  const map = manifest();
  const guard = "guards/depsmanifest.test.mjs";
  const locators = readFileSync(join(ROOT, "deps.list"), "utf8").split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => (/ pin=(\S+)/.exec(line) || [])[1])
    .filter((pin) => pin && pin.indexOf(":") > 0)
    .map((pin) => pin.slice(0, pin.indexOf(":")));
  assert.ok(locators.length > 0, "deps.list keys no locator");
  const hostPaths = (map.domains.find((d) => d.name === "host") || { paths: [] }).paths;
  const outside = [...new Set(locators)].filter(
    (rel) => !hostPaths.some((p) => sitsUnder(p, rel)) && !map.globalTriggers.some((t) => sitsUnder(t, rel)),
  );
  assert.ok(outside.length > 0, "every locator the index keys is a host path or a global trigger — an always-run entry for this guard may no longer be needed");
  assert.ok(
    map.contractSuites.some((s) => s.path === guard),
    `${guard} must be a contract suite: ${outside.join(", ")} select${outside.length === 1 ? "s" : ""} a domain whose suite never runs it, so a bump there leaves deps.list keying stale digests and nothing says so`,
  );
});
