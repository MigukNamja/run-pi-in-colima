/**
 * Seam: deps.list — the dependency index (#1444). The manifest holds no pin of
 * its own: every row's `pin` is a locator into the tree, so a bump moves the
 * existing literal and the index follows. A locator that finds nothing is a
 * failure, not a skip, and no field but the locator or the exclusion may
 * restate a version.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SOURCES = new Set(["gh-release", "gh-branch", "npm-latest", "npm-lock", "unchecked"]);
const STATES = new Set(["checked", "declared-uncheckable", "image-only"]);
const KEYS = new Set(["pin", "source", "assets", "constraint", "reason", "upstream", "recheck", "state"]);
const VERSION = /\d+\.\d+/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ASSET_KEYS = new Set(["x86_64", "aarch64", "tarball", "parser.h"]);
const SHA256 = /^[0-9a-f]{64}$/;
const MANIFEST = "vito/cezar/lib/tools.list";
const INVENTORIED = [
  "zanity", "ripgrep", "fd", "gitleaks", "tree-sitter-parser.h", "repowise", "npm",
  "@earendil-works/pi-coding-agent", "pi-web-access", "playwright",
  "@ai-hero/sandcastle", "dependency-cruiser", "tsx", "typebox", "yaml", "zod",
  "node-base-image", "gh", "cezar-fork", "earendil-works/pi", "uv",
  "bash", "git", "jq", "curl", "ca-certificates", "gnupg", "gcc", "libc6-dev",
  "python3", "python3-dev", "python3-venv",
];

const tracked = new Set(
  execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" }).split("\0"),
);

const lines = readFileSync(resolve(ROOT, "deps.list"), "utf8").split("\n");
const rows = lines
  .map((text, i) => ({ at: i + 1, text: text.trim() }))
  .filter((r) => r.text && !r.text.startsWith("#"))
  .map(({ at, text }) => ({ at, name: text.split(" ")[0], fields: parse(text) }));

function parse(text) {
  const out = {};
  for (const m of text.matchAll(/([a-z]+)=("[^"]*"|\S+)/g)) out[m[1]] = m[2].replace(/^"(.*)"$/, "$1");
  return out;
}

const cache = new Map();

function located(row) {
  const where = `deps.list:${row.at} (${row.name})`;
  const colon = row.fields.pin ? row.fields.pin.indexOf(":") : -1;
  assert.ok(colon > 0, `${where}: pin is a locator, path:line or path:regex, got ${row.fields.pin}`);
  const rel = row.fields.pin.slice(0, colon);
  const rest = row.fields.pin.slice(colon + 1);
  assert.ok(tracked.has(rel), `${where}: the locator points at ${rel}, which the repo does not track`);
  assert.ok(existsSync(resolve(ROOT, rel)), `${where}: the locator points at ${rel}, which is not on disk`);
  const file = readFileSync(resolve(ROOT, rel), "utf8").split("\n");
  if (/^\d+$/.test(rest)) {
    const hit = file[Number(rest) - 1] ?? "";
    assert.ok(hit.trim(), `${where}: line locator ${rest} of ${rel} is empty — a dangling locator is a failure, not a skip`);
    assert.ok(hit.includes(row.name), `${where}: line locator ${rest} of ${rel} does not name ${row.name} — the tree moved under the locator`);
    return hit;
  }
  const re = new RegExp(rest);
  const found = file.find((l) => re.test(l));
  assert.ok(found, `${where}: regex locator ${rest} of ${rel} matches nothing — a dangling locator is a failure, not a skip`);
  return found;
}

function hit(row) {
  if (!cache.has(row.at)) cache.set(row.at, located(row));
  return cache.get(row.at);
}

test("#1444 the manifest parses into rows whose every field is one the row shape carries", () => {
  assert.ok(rows.length > 0, "deps.list carries no rows");
  for (const row of rows) {
    assert.ok(row.fields.pin && row.fields.source && row.fields.state, `deps.list:${row.at} needs pin, source and state`);
    for (const key of Object.keys(row.fields)) {
      assert.ok(KEYS.has(key), `deps.list:${row.at} (${row.name}): ${key} is not a field of the row shape`);
    }
  }
  const names = rows.map((r) => r.name);
  assert.equal(new Set(names).size, names.length, `duplicate rows: ${names.filter((n, i) => names.indexOf(n) !== i)}`);
});

test("#1444 every row's locator resolves against the tracked tree — a dangling locator fails the run", () => {
  for (const row of rows) located(row);
});

test("#1444 no row restates a version it does not locate: the pin, the digests and the name are the only literals", () => {
  const stale = [];
  for (const row of rows) {
    const found = hit(row);
    const named = row.name.match(VERSION);
    if (named) assert.ok(found.includes(named[0]), `deps.list:${row.at} (${row.name}): the name carries ${named[0]}, which its locator's ${row.fields.pin} does not`);
    for (const [key, value] of Object.entries(row.fields)) {
      if (key === "pin" || key === "constraint") continue;
      const restated = value.match(VERSION);
      if (restated) assert.fail(`deps.list:${row.at} (${row.name}): ${key} restates ${restated[0]}, a version this row does not locate — point at the literal instead`);
    }
    if (!row.fields.assets) continue;
    const rel = row.fields.pin.slice(0, row.fields.pin.indexOf(":"));
    const source = readFileSync(resolve(ROOT, rel), "utf8");
    const keyed = row.fields.assets.split(",").map((a) => a.split(":")[1]);
    assert.equal(new Set(keyed).size, keyed.length, `deps.list:${row.at} (${row.name}): two assets key the same digest`);
    for (const digest of keyed) {
      if (!source.includes(digest)) {
        stale.push(`deps.list:${row.at} (${row.name}): the keyed digest ${digest.slice(0, 12)}… is not a literal in ${rel} — the manifest keyed a stale copy`);
      }
    }
  }
  assert.deepEqual(stale, [], `the manifest keyed ${stale.length} digest(s) the tree no longer carries`);
});

test("#1465 a manifest row's digests and the deps.list row keying them are the same set, in both directions", () => {
  const keying = new Map();
  for (const row of rows) {
    if (!row.fields.assets) continue;
    if (row.fields.pin.slice(0, row.fields.pin.indexOf(":")) !== MANIFEST) continue;
    const line = hit(row);
    assert.ok(!keying.has(line), `deps.list:${row.at} (${row.name}) and another row locate the same ${MANIFEST} line`);
    keying.set(line, row);
  }
  const disagreements = [];
  readFileSync(resolve(ROOT, MANIFEST), "utf8").split("\n").forEach((text, i) => {
    if (!text.trim() || text.trimStart().startsWith("#")) return;
    const digests = text.split("|").filter((field) => SHA256.test(field)).sort();
    const row = keying.get(text);
    const keyed = (row ? row.fields.assets.split(",").map((pair) => pair.split(":")[1]) : []).sort();
    if (digests.length === keyed.length && digests.every((digest, n) => digest === keyed[n])) return;
    const owner = row ? `deps.list:${row.at} (${row.name}) keys ${keyed.length}` : "no deps.list row keys them";
    disagreements.push(`${MANIFEST}:${i + 1} (${text.split("|")[0]}) carries ${digests.length} digest(s), but ${owner}`);
  });
  assert.deepEqual(disagreements, [], "a pin bump must carry its deps.list row with it, and no row keys another row's digests");
});

test("#1444 every constraint is an exclusion carrying a reason, an upstream ref and a recheck date", () => {
  for (const row of rows) {
    const c = row.fields.constraint;
    if (!c) continue;
    assert.match(c, /^!?=[\d.]+$/, `deps.list:${row.at} (${row.name}): a constraint is an exclusion (!=<version>), never a ceiling — got ${c}`);
    for (const key of ["reason", "upstream", "recheck"]) {
      assert.ok(row.fields[key], `deps.list:${row.at} (${row.name}): the constraint ${c} carries no ${key}`);
    }
    assert.match(row.fields.recheck, DATE, `deps.list:${row.at} (${row.name}): recheck is a YYYY-MM-DD date, got ${row.fields.recheck}`);
    assert.match(row.fields.upstream, /^[\w.-]+\/[\w.-]+#\d+$/, `deps.list:${row.at} (${row.name}): upstream is an issue ref, got ${row.fields.upstream}`);
  }
});

test("#1444 source and state come from the closed vocabularies, and declared-uncheckable names its reason", () => {
  for (const row of rows) {
    assert.ok(SOURCES.has(row.fields.source), `deps.list:${row.at} (${row.name}): source ${row.fields.source} is not one of ${[...SOURCES].join(", ")}`);
    assert.ok(STATES.has(row.fields.state), `deps.list:${row.at} (${row.name}): state ${row.fields.state} is not one of ${[...STATES].join(", ")}`);
    if (row.fields.state === "declared-uncheckable") {
      assert.ok(row.fields.reason, `deps.list:${row.at} (${row.name}): a declared-uncheckable row must say why`);
    }
    if (row.fields.assets) {
      for (const pair of row.fields.assets.split(",")) {
        const [key, digest] = pair.split(":");
        assert.match(pair, /^[a-z0-9_.-]+:[0-9a-f]{64}$/, `deps.list:${row.at} (${row.name}): assets are keyed <asset>:<sha256>, got ${key}`);
        assert.ok(ASSET_KEYS.has(key), `deps.list:${row.at} (${row.name}): ${key} is not an asset key — an architecture for a per-arch binary, otherwise the asset's own name`);
      }
    }
  }
});

test("#1444 the index is closed over #1444's swept inventory — no inventoried dependency may lose its row", () => {
  const names = new Set(rows.map((r) => r.name));
  assert.deepEqual(INVENTORIED.filter((n) => !names.has(n)), [], "the swept inventory lost a row from deps.list");
});