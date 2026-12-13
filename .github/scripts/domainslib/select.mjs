import assert from "node:assert/strict";
import { MANIFEST, SCOPED_BASELINES, PUSH_HARNESS_TRIGGERS, fail, git, matches, readManifest } from "./manifest.mjs";

function owningDomain(manifest, path) {
  assert(Array.isArray(manifest?.domains), `every domain is walked to find the one that owns ${JSON.stringify(path)}, and a manifest without a list of rows owns nothing and classifies every path as unclaimed`);
  assert(manifest.domains.every(({ paths }) => Array.isArray(paths)), `each row's paths are matched against ${JSON.stringify(path)}, and a row that carries no list throws mid-walk and refuses a run over a manifest that only one row got wrong`);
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
  assert(Array.isArray(manifest?.globalTriggers), `the triggers are searched before any domain owns ${JSON.stringify(path)}, and a manifest without them classifies a moved gate as a domain row and scopes a run that must run everything`);
  assert(typeof path === "string" && path.length > 0, `every pattern in the manifest is matched against ${JSON.stringify(path)}, and a path that is not one finds no owner and refuses the run as unclaimed`);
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
  assert(typeof label === "string" && label.length > 0, `the refusal names the read that failed, and one without a label tells the operator it cannot read the  changes`);
  assert(typeof result?.stderr === "string", `git's own words follow the refusal for the ${label ?? "read"} read, and a result with no stderr leaves the operator nothing to fetch a ref with`);
  const { status, stderr } = result;
  if (status !== 0) fail(`cannot read the ${label} changes (${stderr.trim() || `git exited ${status}`})`);
}

export function touchedPaths(root, base) {
  assert(root?.length > 0, `git is run in ${JSON.stringify(root)}, the tree the operator asked to scope, and an empty root diffs the directory the runner stands in`);
  assert(typeof base === "string" && base.length > 0, `the diff is taken against ${JSON.stringify(base)}...HEAD, and a base that is not a ref makes git fail or answer for an empty range, which scopes the run to nothing`);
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
  assert(Array.isArray(classifications), `the three buckets are filled by walking ${typeof classifications}, and anything that is not a list reports no exemptions and no unclaimed paths at all`);
  assert(classifications.every(({ path }) => typeof path === "string" && path.length > 0), `every bucket entry carries the path that moved so the plan can name it, and one without a path lists a blank line the operator cannot act on`);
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
  assert(typeof selected?.set === "function" && typeof selected?.has === "function", `the reason a domain was selected is recorded in ${typeof selected}, and anything else throws after the run has already decided to scope it in`);
  assert(typeof name === "string" && name.length > 0 && typeof because === "string" && because.length > 0, `the plan prints ${JSON.stringify(name)} — ${JSON.stringify(because)}, and a name or a reason that is empty or missing prints a row the operator cannot tell which domain it is`);
  if (selected.has(name)) return false;
  selected.set(name, because);
  return true;
}

function domainHitsAdd(selected, classifications) {
  assert(Array.isArray(classifications), `every classified path is walked for the domains it touches, and ${typeof classifications} would select nothing and scope the run out`);
  assert(classifications.every(({ kind, domain }) => kind !== "domain" || typeof domain?.name === "string"), `a domain hit is selected by the name written on its row, and a hit whose row carries no name selects an undefined row the plan then prints as blank`);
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
  assert(Array.isArray(paths), `every touched path is matched against ${JSON.stringify(pattern)}, and ${typeof paths} would match nothing and pull in no consumer of a contract that moved`);
  assert(typeof pattern === "string" && pattern.length > 0, `the pattern is matched against the whole diff, and an empty one matches no path, so the domains downstream of it never rerun`);
  return paths.some((path) => matches(pattern, path));
}

function contractConsumers(contracts, name, paths, selected) {
  assert(typeof name === "string" && name.length > 0, `the consumers are recorded as consumers of ${JSON.stringify(name)}, and a name that is not a row of the manifest selects a domain no operator can find in the plan`);
  assert(contracts === undefined || Array.isArray(contracts), `the contracts of ${JSON.stringify(name)} are walked, and anything that is not a list is walked one character at a time, each of which matches no path`);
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
  assert(typeof name === "string" && name.length > 0, `the consumers are recorded as those that ship ${JSON.stringify(name)}, and a name that is not one says the plan shipped a domain it never planned`);
  assert(inputs === undefined || inputs.every(({ path }) => typeof path === "string" && path.length > 0), `each rendered input of ${JSON.stringify(name)} is matched by the path it renders, and one without a path matches nothing and leaves its consumers out of the run`);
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
  assert(typeof name === "string" && name.length > 0, `the row is looked up by ${JSON.stringify(name)} for the contracts and rendered inputs whose consumers must rerun, and a name that is not text finds no row at all`);
  assert(manifest.domains.some(({ name: known }) => known === name), `every domain the plan selected is a row of ${MANIFEST}, and a name that is not one is looked up as undefined and the run crashes on the row it tried to read`);
  const domain = manifest.domains.find((d) => d.name === name);
  const fromContracts = contractConsumers(domain.contracts, name, paths, selected);
  const fromInputs = renderInputConsumers(domain.renderInputs, name, paths, selected);
  return fromContracts || fromInputs;
}

function consumerClosure(manifest, selected, paths) {
  assert(typeof selected?.keys === "function", `the closure walks ${typeof selected} and copies its keys before it grows it, and anything else stops the walk before the first consumer is added`);
  assert(Array.isArray(paths), `the whole diff is matched against every contract and rendered input of every domain the closure reaches, and a partial list stops the closure short`);
  let grew = true;
  while (grew) {
    grew = false;
    for (const name of [...selected.keys()]) {
      if (domainConsumers(manifest, name, paths, selected)) grew = true;
    }
  }
}

export function select(manifest, paths) {
  assert(Array.isArray(paths), `every path in the diff is classified before anything is selected, and ${typeof paths} classifies as nothing and scopes the run out`);
  assert(manifest.domains.every(({ name }) => typeof name === "string" && name.length > 0), `every row of ${MANIFEST} is selected by name when a global trigger moves the verification surface, and one without a name selects a blank row`);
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
  assert(root?.length > 0, `the manifest and the diff are read in ${JSON.stringify(root)}, the tree the gate is judging, and an empty root answers for the directory the hook runs in`);
  assert(typeof opts?.base === "string" && opts.base.length > 0, `the gate asks what moved against ${JSON.stringify(opts.base)}, and a base that is not a ref reads as no path at all and answers scoped for a diff it never took`);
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
