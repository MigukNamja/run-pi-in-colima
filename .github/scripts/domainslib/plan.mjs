import { strict as assert } from "node:assert";
import { MANIFEST, contractCommand, readManifest } from "./manifest.mjs";
import { select } from "./select.mjs";
import { touchedPaths } from "./touched.mjs";

function dedupeExempt(hits) {
  assert(Array.isArray(hits), `dedupeExempt got ${typeof hits}; pass the exemptHits array from select()`);
  const seen = new Map();
  for (const hit of hits) if (!seen.has(hit.path)) seen.set(hit.path, hit);
  const deduped = [...seen.values()];
  assert(deduped.length <= hits.length, `deduped ${deduped.length} of ${hits.length} hits; the Map must only shrink the list`);
  return deduped;
}

function suiteCommands(domain) {
  const { suite } = domain;
  assert(Array.isArray(suite), `domain ${domain.name} suite is ${typeof suite}; fix its manifest entry`);
  const commands = suite.map((s) => s.command);
  assert(commands.length === suite.length, `${commands.length} commands for ${suite.length} suite entries of ${domain.name}`);
  return commands;
}

export function plan(root, opts) {
  assert(typeof root === "string", `root is ${typeof root}; pass the repository path`);
  assert(opts !== null && typeof opts === "object", `opts is ${opts}; pass { all, base }`);
  const manifest = readManifest(root);
  const touched = opts.all ? { range: `${opts.base}...HEAD`, paths: [], deleted: new Set() } : touchedPaths(root, opts.base);
  const selection = opts.all
    ? { selected: new Map(manifest.domains.map((d) => [d.name, "every domain (--all)"])), exemptHits: [], globalHits: [] }
    : select(manifest, touched.paths, touched.deleted);
  const domains = manifest.domains.map((domain) => ({ domain, because: selection.selected.get(domain.name) }));
  const result = {
    manifest,
    range: touched.range,
    touched: touched.paths,
    all: opts.all,
    selected: domains.filter((d) => d.because),
    skipped: domains.filter((d) => !d.because).map((d) => ({ name: d.domain.name, because: `untouched by ${touched.range}` })),
    exemptHits: dedupeExempt(selection.exemptHits),
    globalHits: selection.globalHits,
    contract: { command: contractCommand(manifest), paths: manifest.contractSuites.map((s) => s.path) },
  };
  assert(result.selected.length + result.skipped.length === manifest.domains.length, `${result.selected.length} selected plus ${result.skipped.length} skipped differ from ${manifest.domains.length} domains`);
  return result;
}

function contractPathCount(contract) {
  const { paths } = contract;
  assert(Array.isArray(paths), `contract.paths is ${typeof paths}; build the plan with plan()`);
  assert(paths.length >= 0, `contract.paths has length ${paths.length}; it must be a real array`);
  return paths.length;
}

export function printPlan(result) {
  assert(result !== null && typeof result === "object", `result is ${result}; pass the value plan() returned`);
  assert(Array.isArray(result.selected), `result.selected is ${typeof result.selected}; pass the value plan() returned`);
  const lines = [`   scope ${result.all ? "all domains (--all)" : result.range}`];
  for (const { domain, because } of result.selected) lines.push(`   RUN  ${domain.name} — ${because}`);
  lines.push(`   RUN  contract group — ${contractPathCount(result.contract)} always-run cross-domain pins`);
  for (const hit of result.globalHits) lines.push(`   GLOBAL ${hit.path}`);
  for (const hit of result.exemptHits) lines.push(`   EXEMPT ${hit.path} — ${hit.because}`);
  for (const entry of result.skipped) lines.push(`   SKIP ${entry.name} — ${entry.because}`);
  process.stdout.write(`${lines.join("\n")}\n`);
}

export function jsonPlan(result) {
  assert(result !== null && typeof result === "object", `result is ${result}; pass the value plan() returned`);
  assert(Array.isArray(result.selected), `result.selected is ${typeof result.selected}; pass the value plan() returned`);
  const out = {
    base: result.range,
    all: result.all,
    touched: result.touched,
    selected: result.selected.map((entry) => ({
      name: entry.domain.name,
      because: entry.because,
      suite: suiteCommands(entry.domain),
      requires: entry.domain.requires || [],
    })),
    skipped: result.skipped,
    exempt: result.exemptHits,
    contract: result.contract,
  };
  assert(out.selected.length === result.selected.length, `${out.selected.length} entries emitted for ${result.selected.length} selected domains`);
  return out;
}
