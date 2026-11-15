import { MANIFEST, contractCommand, readManifest } from "./manifest.mjs";
import { select, touchedPaths } from "./select.mjs";

function dedupeExempt(hits) {
  const seen = new Map();
  for (const hit of hits) if (!seen.has(hit.path)) seen.set(hit.path, hit);
  return [...seen.values()];
}

export function plan(root, opts) {
  const manifest = readManifest(root);
  const touched = opts.all ? { range: `${opts.base}...HEAD`, paths: [] } : touchedPaths(root, opts.base);
  const selection = opts.all
    ? { selected: new Map(manifest.domains.map((d) => [d.name, "every domain (--all)"])), exemptHits: [], globalHits: [] }
    : select(manifest, touched.paths);
  const domains = manifest.domains.map((domain) => ({ domain, because: selection.selected.get(domain.name) }));
  return {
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
}

export function printPlan(result) {
  const lines = [`   scope ${result.all ? "all domains (--all)" : result.range}`];
  for (const entry of result.selected) lines.push(`   RUN  ${entry.domain.name} — ${entry.because}`);
  lines.push(`   RUN  contract group — ${result.contract.paths.length} always-run cross-domain pins`);
  for (const hit of result.globalHits) lines.push(`   GLOBAL ${hit.path}`);
  for (const hit of result.exemptHits) lines.push(`   EXEMPT ${hit.path} — ${hit.because}`);
  for (const entry of result.skipped) lines.push(`   SKIP ${entry.name} — ${entry.because}`);
  process.stdout.write(`${lines.join("\n")}\n`);
}

export function jsonPlan(result) {
  return {
    base: result.range,
    all: result.all,
    touched: result.touched,
    selected: result.selected.map((entry) => ({
      name: entry.domain.name,
      because: entry.because,
      suite: entry.domain.suite.map((s) => s.command),
      requires: entry.domain.requires || [],
    })),
    skipped: result.skipped,
    exempt: result.exemptHits,
    contract: result.contract,
  };
}
