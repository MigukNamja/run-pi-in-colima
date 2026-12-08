import { MANIFEST, SCOPED_BASELINES, PUSH_HARNESS_TRIGGERS, fail, git, matches, readManifest } from "./manifest.mjs";

function owningDomain(manifest, path) {
  let owner = null;
  for (const domain of manifest.domains) {
    for (const owned of domain.paths) {
      if (!matches(owned, path)) continue;
      if (!owner || owned.length > owner.owned.length) owner = { domain, owned };
    }
  }
  return owner;
}

export function classify(manifest, path) {
  const baselineDomains = SCOPED_BASELINES[path];
  if (baselineDomains && manifest.globalTriggers.includes(path)) return { kind: "baseline", domains: baselineDomains };
  const trigger = manifest.globalTriggers.find((t) => matches(t, path));
  if (trigger) return { kind: "global", trigger };
  const owner = owningDomain(manifest, path);
  if (owner) return { kind: "domain", domain: owner.domain };
  const exempt = (manifest.exempt || []).find((e) => matches(e.path, path));
  if (exempt) return { kind: "exempt", exempt };
  return { kind: "unclassified" };
}

function requireRead(label, result) {
  const { status, stderr } = result;
  if (status !== 0) fail(`cannot read the ${label} changes (${stderr.trim() || `git exited ${status}`})`);
}

export function touchedPaths(root, base) {
  const range = git(root, ["diff", "--name-only", "--no-renames", `${base}...HEAD`]);
  if (range.status !== 0) {
    fail(`cannot read the diff against ${base} (${range.stderr.trim() || `git diff exited ${range.status}`}) — fetch the base ref, or run with --all`);
  }
  const worktree = git(root, ["diff", "--name-only", "--no-renames", "HEAD"]);
  const untracked = git(root, ["ls-files", "--others", "--exclude-standard"]);
  requireRead("worktree", worktree);
  requireRead("untracked", untracked);
  const lines = [range.stdout, worktree.stdout, untracked.stdout]
    .flatMap((out) => out.split("\n"))
    .map((line) => line.trim())
    .filter(Boolean);
  return { range: `${base}...HEAD`, paths: [...new Set(lines)].sort() };
}

function classificationBuckets(classifications) {
  const exemptHits = [];
  const globalHits = [];
  const unknown = [];
  for (const hit of classifications) {
    if (hit.kind === "unclassified") unknown.push(hit.path);
    if (hit.kind === "exempt") {
      const { because } = hit.exempt;
      exemptHits.push({ path: hit.path, because });
    }
    if (hit.kind === "global") globalHits.push({ path: hit.path, trigger: hit.trigger });
  }
  return { exemptHits, globalHits, unknown };
}

function mapAdd(selected, name, because) {
  if (selected.has(name)) return false;
  selected.set(name, because);
  return true;
}

function domainHitsAdd(selected, classifications) {
  for (const hit of classifications) {
    if (hit.kind === "domain") {
      const { name } = hit.domain;
      mapAdd(selected, name, `touched ${hit.path}`);
    }
    if (hit.kind === "baseline") {
      for (const name of hit.domains) mapAdd(selected, name, `pins ${hit.path}`);
    }
  }
}

function touchedIn(paths, pattern) {
  return paths.some((path) => matches(pattern, path));
}

function contractConsumers(contracts, name, paths, selected) {
  let grew = false;
  for (const contract of contracts || []) {
    if (!touchedIn(paths, contract.path)) continue;
    for (const consumer of contract.consumers || []) {
      if (mapAdd(selected, consumer, `consumer of ${name} — contract ${contract.path} moved`)) grew = true;
    }
  }
  return grew;
}

function renderInputConsumers(inputs, name, paths, selected) {
  let grew = false;
  for (const input of inputs || []) {
    if (!touchedIn(paths, input.path)) continue;
    for (const consumer of input.rerun || ["host"]) {
      if (mapAdd(selected, consumer, `ships ${name} — rendered source ${input.path} moved`)) grew = true;
    }
  }
  return grew;
}

function domainConsumers(manifest, name, paths, selected) {
  const domain = manifest.domains.find((d) => d.name === name);
  const fromContracts = contractConsumers(domain.contracts, name, paths, selected);
  const fromInputs = renderInputConsumers(domain.renderInputs, name, paths, selected);
  return fromContracts || fromInputs;
}

function consumerClosure(manifest, selected, paths) {
  let grew = true;
  while (grew) {
    grew = false;
    for (const name of [...selected.keys()]) {
      if (domainConsumers(manifest, name, paths, selected)) grew = true;
    }
  }
}

export function select(manifest, paths) {
  const selected = new Map();
  const classifications = paths.map((path) => ({ path, ...classify(manifest, path) }));
  const { exemptHits, globalHits, unknown } = classificationBuckets(classifications);
  if (unknown.length > 0) {
    fail(`no domain owns ${unknown.join(", ")} — add a row to ${MANIFEST} (or an exempt entry with its reason) before scoping can be trusted`);
  }
  if (globalHits.length > 0) {
    for (const domain of manifest.domains) selected.set(domain.name, `the verification surface moved (${globalHits[0].path})`);
    return { selected, exemptHits, globalHits };
  }
  domainHitsAdd(selected, classifications);
  consumerClosure(manifest, selected, paths);
  return { selected, exemptHits, globalHits };
}

export function pushGateAnswer(root, opts) {
  const manifest = readManifest(root);
  const touched = touchedPaths(root, opts.base);
  const classifications = touched.paths.map((path) => ({ path, ...classify(manifest, path) }));
  const unknown = classifications.filter((hit) => hit.kind === "unclassified").map((hit) => hit.path);
  if (unknown.length > 0) {
    fail(`no domain owns ${unknown.join(", ")} — the push gate runs the whole tree when the planner cannot answer`);
  }
  const global = classifications.find((hit) => hit.kind === "global");
  if (global) return { answer: "all", because: `a global trigger moved (${global.trigger})` };
  const harness = touched.paths.find((path) => PUSH_HARNESS_TRIGGERS.some((t) => matches(t, path)));
  if (harness) return { answer: "all", because: `the suite's own harness moved (${harness})` };
  return { answer: "scoped", because: "no global trigger and no harness path is touched" };
}
