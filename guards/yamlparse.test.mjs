import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { parseDocument } from "yaml";
import { yamlErrors } from "../.github/scripts/yamlerrors.mjs";

const ROOT = resolve(import.meta.dirname, "..");

const tracked = spawnSync("git", ["ls-files", "*.yaml", "*.yml"], { cwd: ROOT, encoding: "utf8" }).stdout.split("\n").filter(Boolean);

test("at least one tracked yaml file exists to judge", () => {
  assert.ok(tracked.includes("vito/cezar/afk-ticket.yaml"));
});

test("every tracked .yaml/.yml file parses with zero errors", () => {
  const bad = tracked.flatMap((f) => yamlErrors(readFileSync(join(ROOT, f), "utf8")).map((m) => `${f}: ${m}`));
  assert.deepEqual(bad, []);
});

test("vito/cezar/afk-ticket.yaml carries version, name, nodes and edges", () => {
  const doc = parseDocument(readFileSync(join(ROOT, "vito/cezar/afk-ticket.yaml"), "utf8")).toJS();
  for (const k of ["version", "name", "nodes", "edges"]) assert.ok(doc[k] !== undefined, k);
  assert.ok(Array.isArray(doc.nodes) && Array.isArray(doc.edges));
});
