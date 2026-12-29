import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { JS_MAP } from "../../harness/lib/coveragemap-js.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const ROUTES_TSV = resolve(ROOT, "bin", "lib", "slice", "shipmanifest-routes.tsv");

const GROUP_ATTRIBUTION = {
  moved: { prefix: "afk-run/src/", owner: "afk-run/test/diffcov/diffcovmoved", via: "diffcov.mjs", twinVia: "SHIPMANIFEST_ROUTES" },
  freeids: { prefix: "afk-run/src/", owner: "afk-run/test/freeids", via: "freeids.mjs", twinVia: "SHIPMANIFEST_ROUTES" },
  sync: { prefix: "afk-run/src/", owner: "afk-run/test/afksyncrunner/afksyncrunner-landing", via: "afksync.mjs", twinVia: "SHIPMANIFEST_ROUTES" },
  proxy: { prefix: "credential-proxy/src/", owner: "credential-proxy/test/proxylifecycle/proxylifecycle", via: "proxylifecycle.mjs", twinVia: "proxylifecycle.mjs" },
  broker: { prefix: "herdr/src/", owner: "herdr/test/herdrbroker/herdrbroker", via: "herdr-broker/herdr-broker.mjs", twinVia: "SHIPMANIFEST_ROUTES" },
  ladder: { prefix: "herdr/src/", owner: "herdr/test/herdrladder", via: "herdr/herdr-ladder.mjs", twinVia: "SHIPMANIFEST_ROUTES" },
};

const MEMBERS = {
  proxy: ["proxylifecycle/proxylifecycle-shared.mjs", "proxylifecycle/proxylifecycle-derive.mjs", "proxylifecycle/proxylifecycle-store.mjs", "proxylifecycle/proxylifecycle-config.mjs", "proxylifecycle/proxylifecycle-validate.mjs", "proxylifecycle/proxylifecycle-docker.mjs", "proxylifecycle/proxylifecycle-postmortem.mjs", "proxylifecycle/proxylifecycle-lifecycle.mjs", "proxylifecycle/proxylifecycle-migrate.mjs", "proxylifecycle/proxylifecycle-bootstrap.mjs", "proxylifecycle/proxylifecycle-smoke.mjs", "proxylifecycle/proxylifecycle-egress.mjs", "proxylifecycle/proxylifecycle-github.mjs", "proxylifecycle/proxylifecycle-npm.mjs", "proxylifecycle/proxylifecycle-ghrw.mjs", "proxylifecycle/proxylifecycle-obsidian.mjs", "proxylifecycle/proxylifecycle-egresslog.mjs", "proxylifecycle/proxylifecycle-egressproxy.mjs", "proxylifecycle/proxylifecycle-cli.mjs"],
  sync: ["afksync/afksync-base.mjs", "afksync/afksync-bounded.mjs", "afksync/afksync-containerveto.mjs", "afksync/afksync-copytree.mjs", "afksync/afksync-gatelog.mjs", "afksync/afksync-capturefiles.mjs", "afksync/afksync-captureglobs.mjs", "afksync/afksync-capturerun.mjs", "afksync/afksync-coveragegate.mjs", "afksync/afksync-coveragerefusal.mjs", "afksync/afksync-deepgate.mjs", "afksync/afksync-deeprecord.mjs", "afksync/afksync-domains.mjs", "afksync/afksync-endofrun.mjs", "afksync/afksync-freeids.mjs", "afksync/afksync-freshness.mjs", "afksync/afksync-gates.mjs", "afksync/afksync-gatetree.mjs", "afksync/afksync-imageown.mjs", "afksync/afksync-landing.mjs", "afksync/afksync-merge.mjs", "afksync/afksync-mergedtree.mjs", "afksync/afksync-rebase.mjs", "afksync/afksync-reconcile.mjs", "afksync/afksync-refusal.mjs", "afksync/afksync-shape.mjs", "afksync/afksync-staging.mjs", "afksync/afksync-suitecfg.mjs", "afksync/afksync-suiterun.mjs", "afksync/afksync-wholetree.mjs"],
  broker: ["herdr-broker/herdr-broker-auth.mjs", "herdr-broker/herdr-broker-connection.mjs", "herdr-broker/herdr-broker-context.mjs", "herdr-broker/herdr-broker-inspect.mjs", "herdr-broker/herdr-broker-listen.mjs", "herdr-broker/herdr-broker-pause.mjs", "herdr-broker/herdr-broker-report.mjs", "herdr-broker/herdr-broker-request.mjs", "herdr-broker/herdr-broker-resume.mjs", "herdr-broker/herdr-broker-session-meta.mjs", "herdr-broker/herdr-broker-upstream.mjs", "herdr-broker/herdr-broker-watchdog.mjs", "herdr-broker/herdr-broker-wire.mjs"],
  ladder: ["herdr/herdr-ladder-channel.mjs", "herdr/herdr-ladder-tier.mjs", "herdr/herdr-ladder-wire.mjs"],
  moved: ["diffcovmoved.mjs", "diffcovremoved.mjs", "diffcovtrailers.mjs", "diffcovmovedscope.mjs"],
  freeids: ["freeids.mjs", "freeidsglobals.mjs", "freeidsparse.mjs", "freeidsscope.mjs"],
};

const SHIP_ONLY_COLLISIONS = ["proxylifecycle/proxylifecycle.mjs", "proxylifecycle/proxylifecycle-signalpolicy.mjs", "herdr-broker/herdr-broker.mjs"];

const ROUTE_ROWS = readFileSync(ROUTES_TSV, "utf8")
  .split("\n")
  .filter((line) => line.length > 0)
  .map((line) => line.split("\t"));

test("#2290 the routes table carries the oracle's accounting — 174 rows, the 73 grouped modules, 101 ship", () => {
  assert.equal(ROUTE_ROWS.length, 174, `the routes table must hold exactly the 174 owner rows the shipped set has — a row added or lost without a matching edit here means the split-module set and the ship manifest have diverged, which is the drift #2290 closes`);
  const grouped = new Map();
  for (const [mod, root, , group] of ROUTE_ROWS) {
    if (group === "ship") continue;
    assert(group in GROUP_ATTRIBUTION, `the routes table names group "${group}" for ${mod}, and the oracle declares no such group — an unknown group would derive no map entries and the module would go unmeasured`);
    assert(!grouped.has(mod), `the routes table carries ${mod} in two groups — a module in two groups would collapse to one owner and the other group would lose it`);
    assert.equal(root, GROUP_ATTRIBUTION[group].prefix.split("/")[0], `${mod} is grouped ${group} but its routes row says service root ${root} — the group's map keys are derived from the attribution's root, so a mismatched row routes the module's coverage to the wrong service`);
    grouped.set(mod, group);
  }
  const oracle = Object.entries(MEMBERS).flatMap(([group, mods]) => mods.map((mod) => [`${mod}`, group]));
  assert.equal(grouped.size, oracle.length, `the routes table groups ${grouped.size} modules and the oracle names ${oracle.length} — the split-module membership has diverged from the pinned set`);
  assert.deepEqual([...grouped].sort(), oracle.sort(), `the grouped module→group assignments must equal the oracle's exactly — a reassignment moves the module's source and twin keys, and the coverage map would attribute its execution to the wrong owner`);
  const ship = ROUTE_ROWS.filter((row) => row[3] === "ship").map((row) => row[0]);
  assert.equal(ship.length, 101, `the routes table must carry 101 ship rows (174 minus the 73 grouped) — the accounting must hold at every refactor step`);
  for (const name of SHIP_ONLY_COLLISIONS) {
    assert(ship.includes(name), `${name} matches a group's prefix but is a ship-only entry module — grouping it would move its own source and twin entries into a group's spread and the entry's owner attribution would be lost`);
  }
});

test("#2290 every grouped module's source and twin keys carry the oracle's attribution", () => {
  for (const [group, mods] of Object.entries(MEMBERS)) {
    const g = GROUP_ATTRIBUTION[group];
    for (const mod of mods) {
      const source = JS_MAP[`${g.prefix}${mod}`];
      assert(source, `${g.prefix}${mod} is grouped ${group} but the coverage map carries no source-side entry for it — the derived map lost the module, and its execution would go unmeasured`);
      assert.equal(source.mode, "direct", `${g.prefix}${mod}'s source entry must be exercised directly by its owner suite — the group's attribution says so`);
      assert.equal(source.owner, g.owner, `${g.prefix}${mod}'s source entry must be owned by ${g.owner} — a wrong owner sends the module's coverage verdict to the wrong suite`);
      assert.equal(source.via, g.via, `${g.prefix}${mod}'s source entry must carry via "${g.via}" — the via name is the lockstep needle the owner suite must reference, and the group's suites carry it`);
      const twin = JS_MAP[`.sandcastle/${mod}`];
      assert(twin, `.sandcastle/${mod} is grouped ${group} but the coverage map carries no twin entry for it — the rendered twin would go unmeasured`);
      assert.equal(twin.mode, "indirect", `.sandcastle/${mod}'s twin entry must be indirect — the twin executes container-side, beyond the host tracers`);
      assert.equal(twin.owner, "shippedmanifest", `.sandcastle/${mod}'s twin entry must be owned by shippedmanifest — the manifest owns the shipped bytes`);
      assert.equal(twin.via, g.twinVia, `.sandcastle/${mod}'s twin entry must carry via "${g.twinVia}" — the via name is the lockstep needle the owning suite must reference`);
    }
  }
});
