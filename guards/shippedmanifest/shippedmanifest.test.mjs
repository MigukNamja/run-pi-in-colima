import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AFK_SHIPGATE, MODULE, runModule } from "./shippedmanifest-helpers.mjs";

const AFKSLICE = resolve(import.meta.dirname, "..", "..", "bin", "lib", "slice", "afkslice.sh");
const readAfksliceSources = () => [AFKSLICE, ...["wiring", "shipgate", "renderbuild", "stageextras"].map((n) => resolve(import.meta.dirname, "..", "..", "bin", "lib", "slice", "afkslicelib", `${n}.sh`))].map((p) => readFileSync(p, "utf8")).join("\n");
const INTERACTIVE = resolve(import.meta.dirname, "..", "..", "bin", "lib", "slice", "interactiveslice.sh");

const ROUTES_TSV = resolve(import.meta.dirname, "..", "..", "bin", "lib", "slice", "shipmanifest-routes.tsv");
const readRouteRows = () => {
  const rows = readFileSync(ROUTES_TSV, "utf8").split("\n").filter((line) => line.length > 0).map((line) => line.split("\t"));
  assert.ok(rows.length > 0, "the routes table must carry rows — shipmanifest.sh parses it at source time, and an empty table leaves every shipped module without an owner row");
  assert.ok(rows.every((row) => row.length === 4), "every routes row must be module, service root, family, group — the group column drives the coverage map's split derivation, so a row of the wrong shape loses a module's attribution");
  return rows;
};

const ROUTE_PINS = [
  ["afklock.mjs", "afk-run"],
  ["signalpolicy.mjs", "afk-run"],
  ["afksync/afksync-base.mjs", "afk-run"],
  ["afkq/afkq-loop.mjs", "afk-run"],
  ["diffcov.mjs", "afk-run"],
  ["proxylifecycle/proxylifecycle.mjs", "credential-proxy"],
  ["proxylifecycle/proxylifecycle-cli.mjs", "credential-proxy"],
  ["forwards.mjs", "credential-proxy"],
  ["herdr-broker/herdr-broker.mjs", "herdr"],
  ["herdr/herdr-ladder.mjs", "herdr"],
  ["herdr/herdr-working.mjs", "herdr"],
  ["pipatch.mjs", "tui-run"],
  ["tui.mts", "tui-run"],
  ["tui-launch.mts", "tui-run"],
  ["vmguard.mjs", "vmguard"],
  ["vmguard-docker.mjs", "vmguard"],
  ["main.mts", ".sandcastle"],
];

test("#363/#2286/#2290: the routes table is the single owner of the shipped-module set — shipmanifest.sh reads it and nobody re-enumerates", () => {
  const src = readFileSync(MODULE, "utf8");
  assert.match(src, /shipmanifest-routes\.tsv/, "shipmanifest.sh must read the routes table at source time — the owner rows live in the data file and the module's functions build their arrays from it");
  assert.ok(!/^SHIPMANIFEST_ROUTES=\(\s*\n\s+"/m.test(src), "shipmanifest.sh must not carry literal owner rows — a second enumeration would be a second owner of the shipped-module set");
  assert.ok(!/^(SHIPMANIFEST_ROUTES|AFK_MODULES_SHIPPED|RENDERED_SERVICE_MODULES)=\(/m.test(readAfksliceSources()), "afkslice.sh (entry or afkslicelib module) must not define the owner table or the derived module lists — it consumes the authority");
  assert.ok(!/^(SHIPMANIFEST_ROUTES|AFK_MODULES_SHIPPED|RENDERED_SERVICE_MODULES)=\(/m.test(readFileSync(INTERACTIVE, "utf8")), "interactiveslice.sh must not define the owner table or the derived module lists — it consumes the authority");
  for (const f of ["slice/interactiveslicelib/renderherdr.sh", "slice/tuirender.sh", "slice/pipatchrender.sh"]) assert.ok(!/\b(?:local\s+)?-a\s+\w+=\(|^\s*\w+=\(\s*$/m.test(readFileSync(resolve(import.meta.dirname, "..", "..", "bin", "lib", f), "utf8")), `${f} must not declare a module name array — it selects from shipmanifest_rendered_entries`);
});

test("#363/#2286/#2290: every routes row is a well-formed owner row — module, service root, family, group", () => {
  const rows = readRouteRows();
  const names = rows.map((r) => r[0]);
  assert.equal(new Set(names).size, names.length, "no duplicate owner rows");
  for (const row of rows) {
    const [name, route, family, group] = row;
    assert.equal(row.length, 4, `owner row "${row.join(" ")}" must be module, service root, family, group`);
    assert.match(group, /^(proxy|sync|broker|ladder|moved|freeids|ship)$/, `${name}: group must be one of the six split groups or ship — the coverage map derives split membership from this column, and an unknown group derives no entries`);
    assert.match(route, /^(credential-proxy|afk-run|herdr|tui-run|vmguard|\.sandcastle)$/, `${name}: unknown service root ${route} — a new service root updates this pin and gains a ROUTE_PINS entry`);
    assert.match(family, /^(a|r|ar|-)$/, `${name}: family must be a (AFK), r (rendered), ar (both) or - (scaffold)`);
    assert.ok(!name.includes("/") || /^((afksync\/afksync|afkq\/afkq)-[a-z-]+|proxylifecycle\/proxylifecycle(-[a-z]+)?)\.mjs$/.test(name) || /^(herdr|herdr-broker)\/[^/]+$/.test(name), `owner rows name bare module filenames, or afksync/, afkq/, proxylifecycle/, herdr/ and herdr-broker/ folder entries — found ${name}`);
  }
  const scaffold = rows.filter((row) => row[1] === ".sandcastle");
  assert.deepEqual(scaffold, [["main.mts", ".sandcastle", "-", "ship"]], ".sandcastle survives only as the explicit scaffold row — the silent fallthrough that routed every unmanifested name there is gone");
});

test("#363: shipmanifest_afk_entries prints the AFK family in authority order", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipmanifest-afk-"));
  try {
    const r = runModule({ cwd: dir, call: "shipmanifest_afk_entries" });
    assert.equal(r.status, 0, r.stderr);
    const expected = readRouteRows().filter((row) => row[2].includes("a")).map((row) => row[0]);
    assert.deepEqual(r.stdout.trim().split("\n"), expected, "the lister prints the AFK family of the owner table in table order — membership lives in one place");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#384/#386: shipmanifest_rendered_entries prints the rendered family in authority order", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipmanifest-rendered-"));
  try {
    const r = runModule({ cwd: dir, call: "shipmanifest_rendered_entries" });
    assert.equal(r.status, 0, r.stderr);
    const expected = readRouteRows().filter((row) => row[2].includes("r")).map((row) => row[0]);
    assert.deepEqual(
      r.stdout.trim().split("\n"),
      expected,
      "the rendered set answers its names in authority order — servicefolder derives the folders from exactly this",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#384: shipmanifest_service_entries is the union — the AFK family plus the rendered family, appended in authority order", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipmanifest-union-"));
  try {
    const r = runModule({ cwd: dir, call: "shipmanifest_service_entries" });
    assert.equal(r.status, 0, r.stderr);
    const rows = readRouteRows();
    const expected = [
      ...rows.filter((row) => row[2].includes("a")).map((row) => row[0]),
      ...rows.filter((row) => row[2].includes("r")).map((row) => row[0]),
    ];
    assert.deepEqual(
      r.stdout.trim().split("\n"),
      expected,
      "the union appends the rendered family after the AFK family — one owner per module, no second enumeration (vmguard.mjs rides both families: shipped to the AFK slice, rendered by the interactive slice — same source bytes)",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#384/#2286: shipmanifest_service_source answers every owner row and fails loudly on a name with none", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipmanifest-svcsrc-"));
  try {
    const rows = readRouteRows();
    const r = runModule({
      cwd: dir,
      call: `for row in "\${SHIPMANIFEST_ROUTES[@]}"; do name="\${row%% *}"; rest="\${row#* }"; printf '%s %s\\n' "$name" "\${rest%% *}"; done`,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(
      r.stdout,
      rows.map(([name, route]) => `${name} ${route}`).join("\n") + "\n",
      "every owner row answers its own service root — the router reads the table it was handed",
    );
    for (const [name, route] of ROUTE_PINS) {
      const p = runModule({ cwd: dir, call: `shipmanifest_service_source ${name}` });
      assert.equal(p.status, 0, p.stderr);
      assert.equal(p.stdout.trim(), route, `${name} must route to ${route}`);
    }
    const u = runModule({ cwd: dir, call: "shipmanifest_service_source brandnew.mjs" });
    assert.notEqual(u.status, 0, "a name with no owner row must fail loudly — the old fallthrough routed every unmanifested name to .sandcastle by accident");
    assert.match(u.stderr, /ERROR:/);
    assert.match(u.stderr, /brandnew\.mjs/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#363: the two shipped families stay disjoint — one authority, two roots", () => {
  const src = readFileSync(MODULE, "utf8");
  const binBlock = src.match(/^SHIPMANIFEST_ENTRIES=\(([\s\S]*?)^\)/m)[1];
  const binNames = [...binBlock.matchAll(/"([^"]+)"/g)].map((x) => x[1].split("/").pop());
  const afkNames = readRouteRows().filter((row) => row[2].includes("a")).map((row) => row[0]);
  const overlap = afkNames.filter((n) => binNames.includes(n));
  assert.deepEqual(overlap, [], "bin/ shipped set and .sandcastle/ AFK module set must stay disjoint — two roots, one authority");
});

test("#363: the ship loop's #218 die text and -ef/cp semantics stay pinned in the ship step", () => {
  const asrc = readFileSync(AFK_SHIPGATE, "utf8");
  assert.match(asrc, /the installer checkout has no AFK runtime module to provision/, "the missing-source die keeps its wording");
  assert.match(asrc, /#218/, "the die keeps its issue anchor");
  assert.match(asrc, /ERR_MODULE_NOT_FOUND before pi even starts/, "the die keeps its consequence line");
  assert.match(
    asrc,
    /\[\[ "\$src" -ef "\.sandcastle\/\$mod" \]\] \|\| cp "\$src" "\.sandcastle\/\$mod"/,
    "same-file self-provision stays a no-op; cross-root sources copy — the -ef/cp semantics are pinned",
  );
});

test("#363: the ship mapping names each module's source root — service folders render into .sandcastle/", () => {
  const dir = mkdtempSync(join(tmpdir(), "shipmanifest-src-"));
  try {
    const r = runModule({
      cwd: dir,
      call: "for m in afklock.mjs afksync.mjs afkqueue.mjs proxylifecycle/proxylifecycle.mjs proxylifecycle/proxylifecycle-shared.mjs proxylifecycle/proxylifecycle-cli.mjs forwards.mjs vmguard.mjs diffcov.mjs; do printf '%s %s\\n' \"$m\" \"$(shipmanifest_afk_source \"$m\")\"; done",
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(
      r.stdout,
      "afklock.mjs afk-run\nafksync.mjs afk-run\nafkqueue.mjs afk-run\nproxylifecycle/proxylifecycle.mjs credential-proxy\nproxylifecycle/proxylifecycle-shared.mjs credential-proxy\nproxylifecycle/proxylifecycle-cli.mjs credential-proxy\nforwards.mjs credential-proxy\nvmguard.mjs vmguard\ndiffcov.mjs afk-run\n",
      "the proxy family ships from credential-proxy, the three runner modules from afk-run and the guard from vmguard; a name with no owner row now fails loudly instead of answering the .sandcastle default",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});