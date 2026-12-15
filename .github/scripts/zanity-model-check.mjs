#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { EXIT, LAYERS, STATE, worst, layerUrls, key, modelFindings, progress, countAnswers, outcome, agreement, reportBody, ruleCatalogue, chunkRules, mergeRuns } from "./zanitymodel.mjs";

const TITLE = "[zanity] nightly model-layer report";
const DEFAULT_BUDGET = 1800;
const DEFAULT_LAYERS = "semantic";
const DEFAULT_RULE_CHUNK = 39;
const PROBE_RULE = "zanity-rule-catalogue-probe";
const UNKNOWN = -1;
const NO_CATALOGUE = `--rule-chunk asked zanity to name its rules and it named none; run \`zanity check --rules ${PROBE_RULE}\` and read what it says`;

const USAGE = `usage: zanity-model-check.mjs [--scope <path>]... [--layers semantic,infer] [--budget-secs <n>]
       [--rule-chunk <n>] [--store-dir <dir>] [--infer-url <url>] [--semantic-url <url>] [--report <file>]
       [--repo OWNER/REPO] [--no-tracker] [--dry-run]

Measures zanity's model layers on this tree: what each costs, what it finds beyond the
deterministic run, and how it agrees with the run before it. A measurement, never a gate:
it refuses nothing, and a layer that could not run is reported as a skip, not hidden.

--layers defaults to ${DEFAULT_LAYERS}. --infer is opt-in per --scope.

--rule-chunk sends the --infer layer's rules in slices of n rather than all at once, one run per
slice over one store, because #1478 measured the whole catalogue at 58s per function and an abort at
the server's token limit, while #1844's 1.11s per function came from a 39-rule slice. Every rule is
still asked about and the answers all land in the same store, so nothing is dropped to get there.
0 sends the whole catalogue in one run, which is the path #1478 measured.`;

const argList = (argv, name) => {
  assert(Array.isArray(argv), `argList reads ${typeof argv} for a flag that may repeat, and only a list can be walked for it`);
  const out = [];
  for (let i = 0; i < argv.length; i += 1) if (argv[i] === name) out.push(argv[++i]);
  for (const value of out) {
    assert(typeof value === "string", `argList took ${JSON.stringify(value)} as the value of ${name}, which is the argument after the flag rather than a value: the flag was the last word on the command line`);
  }
  return out;
};

const argValue = (argv, name, fallback) => {
  assert(Array.isArray(argv), `argValue reads ${typeof argv} for the value of one flag`);
  assert(typeof name === "string" && name !== "", `argValue looks for ${JSON.stringify(name)}, and an empty flag name matches the first argument that is a value rather than a flag`);
  const i = argv.indexOf(name);
  return i < 0 || argv[i + 1] === undefined ? fallback : argv[i + 1];
};

export function readOptions(argv) {
  assert(Array.isArray(argv), `readOptions reads ${typeof argv} off the command line, and a usage error is a thing a reader has to be shown`);
  if (argv.includes("--help") || argv.includes("-h")) return { help: true };
  const layers = String(argValue(argv, "--layers", DEFAULT_LAYERS)).split(",").map((s) => s.trim()).filter(Boolean);
  const unknown = layers.filter((l) => !LAYERS.includes(l));
  if (unknown.length) return { error: `unknown layer ${unknown.join(", ")}; the layers are ${LAYERS.join(", ")}` };
  const budget = Number(argValue(argv, "--budget-secs", process.env.ZANITY_MODEL_BUDGET_SECS || DEFAULT_BUDGET));
  if (!Number.isInteger(budget) || budget < 1) return { error: `--budget-secs must be a positive whole number of seconds, got '${budget}'` };
  const chunk = ruleChunkOption(argv);
  if (chunk === null) return { error: `--rule-chunk must be a whole number of rules per request, or 0 to send the whole catalogue at once` };
  const out = {
    layers,
    budget,
    ruleChunk: chunk,
    scope: argList(argv, "--scope").length ? argList(argv, "--scope") : ["."],
    storeDir: argValue(argv, "--store-dir", join("tmp", "zanity-measure")),
    overrides: { infer: argValue(argv, "--infer-url", ""), semantic: argValue(argv, "--semantic-url", "") },
    report: argValue(argv, "--report", ""),
    repo: argValue(argv, "--repo", ""),
    dryRun: argv.includes("--dry-run"),
    tracker: !argv.includes("--no-tracker"),
  };
  assert(out.scope.length >= 1, `readOptions took no path to scan, and a run with an empty scope would report a tree it never measured`);
  return out;
}

const git = (cwd, argv) => {
  assert(typeof cwd === "string" && cwd !== "", `git runs in ${JSON.stringify(cwd)}, and an empty cwd runs it in this process's directory instead of the tree being measured`);
  assert(Array.isArray(argv) && argv.length >= 1, `git was asked to run with ${JSON.stringify(argv)}, and a run with no subcommand prints its usage rather than answering anything`);
  return execFileSync("git", argv, { cwd, encoding: "utf8" }).trim();
};

const bin = (env) => {
  assert(typeof env === "object", `bin reads ZANITY_BIN out of ${typeof env}, and without it every layer runs whichever zanity is on this machine's PATH`);
  const name = env.ZANITY_BIN || "zanity";
  assert(typeof name === "string" && name !== "", `bin is about to run ${JSON.stringify(name)}, and an empty program name fails every layer with an error the report reads as a skip`);
  return name;
};

function childEnv(env, store) {
  assert(typeof env === "object", `childEnv copies ${typeof env} for the child run, and the API keys it strips are keys of it`);
  assert(typeof store === "string" && store !== "", `childEnv hands zanity the store ${JSON.stringify(store)}, and an empty one lets it fall back to the developer's own store, which is what this run is measuring apart from`);
  const out = { ...env, ZANITY_STORE: store, ZANITY_NO_UPDATE_NOTIFIER: "1" };
  delete out.TYPESAFE_API_KEY;
  delete out.KEV_API_KEY;
  return out;
}

export function runZanity(env, { cwd, args, store, budget }) {
  assert(Array.isArray(args), `runZanity runs ${typeof args} through zanity check, and spawnSync would pass that value on as one argument`);
  assert(Number.isInteger(budget) && budget > 0, `runZanity was given ${budget} seconds to run in, and a budget that is not a positive whole number leaves the child running for ever`);
  const r = spawnSync(bin(env), ["check", ...args, "--json"], {
    cwd, env: childEnv(env, store), encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: budget * 1000, killSignal: "SIGKILL",
  });
  let findings = null;
  try {
    const parsed = JSON.parse(r.stdout || "[]");
    findings = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.findings) ? parsed.findings : null);
  } catch {
    findings = null;
  }
  return { status: r.status ?? 1, findings, stderr: r.stderr ?? "", timedOut: r.error?.code === "ETIMEDOUT" };
}

function catalogue(env, ctx) {
  assert(Array.isArray(ctx.scope) && ctx.scope.length > 0, `catalogue probes the scope ${JSON.stringify(ctx.scope)}, and an empty scope asks zanity about nothing`);
  assert(typeof ctx.storeDir === "string" && ctx.storeDir !== "", `catalogue would write its probe store to ${JSON.stringify(ctx.storeDir)}`);
  const r = spawnSync(bin(env), ["check", "--rules", PROBE_RULE, ...ctx.scope, "--json"], {
    cwd: ctx.cwd, env: childEnv(env, join(ctx.storeDir, "deterministic.db")), encoding: "utf8", timeout: 120_000, maxBuffer: 16 * 1024 * 1024,
  });
  const names = ruleCatalogue(`${r.stderr ?? ""}\n${r.stdout ?? ""}`);
  assert(!names.includes(PROBE_RULE), `catalogue read the probe rule '${PROBE_RULE}' back as a real rule, so the probe could not tell a name from a refusal`);
  return names;
}

function storedAnswers(env, { cwd, store }) {
  assert(typeof store === "string" && store !== "", `storedAnswers counts the answers in ${JSON.stringify(store)}, and an empty store path counts the developer's own store`);
  const r = spawnSync(bin(env), ["stats", "--plain"], { cwd, env: childEnv(env, store), encoding: "utf8", timeout: 120_000 });
  const answers = r.status === 0 ? countAnswers(r.stdout) : UNKNOWN;
  assert(answers === UNKNOWN || answers >= 0, `storedAnswers counted ${answers} answers in ${store}, and a negative count that is not UNKNOWN is a store this reader cannot read`);
  return answers;
}

function planGroups(env, ctx, layer) {
  assert(LAYERS.includes(layer), `planGroups slices the rule catalogue for the ${layer} layer, which is not a layer this script measures`);
  assert(Number.isInteger(ctx.ruleChunk) && ctx.ruleChunk >= 0, `planGroups was handed ${ctx.ruleChunk} rules per request, which is not a whole count`);
  if (layer !== "infer" || ctx.ruleChunk < 1) return [null];
  return chunkRules(catalogue(env, ctx), ctx.ruleChunk);
}

function ruleChunkOption(argv) {
  assert(Array.isArray(argv), `ruleChunkOption reads ${typeof argv} off the command line for a width that has to be a whole number of rules`);
  const value = argValue(argv, "--rule-chunk", process.env.ZANITY_MODEL_RULE_CHUNK || DEFAULT_RULE_CHUNK);
  assert(
    String(value).trim() !== "",
    `--rule-chunk was given an empty value; Number("") reads as 0, and 0 means "send the whole catalogue at once", so a mistyped flag would silently switch chunking off instead of refusing`,
  );
  const raw = Number(value);
  return Number.isInteger(raw) && raw >= 0 ? raw : null;
}

export function measureLayer(env, ctx, entry, deterministic) {
  assert(Array.isArray(deterministic), `measureLayer subtracts ${typeof deterministic}, which is what the deterministic run already reported`);
  assert(Number.isInteger(ctx.ruleChunk) && ctx.ruleChunk >= 0, `measureLayer was handed ${ctx.ruleChunk} rules per chunk, which is not a whole count`);
  const { layer, url } = entry;
  const store = join(ctx.storeDir, `${layer}.db`);
  const groups = planGroups(env, ctx, layer);
  if (!groups.length) {
    return { layer, url, source: entry.source, secs: 0, state: STATE.skipped, cause: NO_CATALOGUE, progress: null, model: [], measured: false, chunks: 0, width: 0 };
  }
  const started = performance.now();
  const runs = groups.map((rules) => runZanity(env, { ...ctx, args: [`--${layer}`, ...(rules ? ["--rules", rules] : []), ...ctx.scope], store }));
  const merged = mergeRuns(runs);
  const secs = Math.round((performance.now() - started) / 1000);
  const answers = layer === "infer" ? storedAnswers(env, { cwd: ctx.cwd, store }) : UNKNOWN;
  const verdict = outcome({ ...merged, budgetSecs: ctx.budget, answers });
  const out = {
    layer, url, source: entry.source, secs, state: verdict.state, cause: verdict.cause, progress: progress(merged.stderr, layer),
    chunks: runs.length, width: ctx.ruleChunk,
    model: verdict.state === STATE.measured ? modelFindings(merged.findings, deterministic) : [],
    measured: verdict.state === STATE.measured,
  };
  assert(out.chunks >= 1, `measureLayer ran ${out.chunks} runs of the ${layer} layer, and a layer that ran is run at least once`);
  assert(out.measured || out.model.length === 0, `measureLayer reported ${out.model.length} model findings for a ${out.state} layer, and a layer that did not measure has nothing to subtract the deterministic run from`);
  return out;
}

function readHistory(storeDir) {
  assert(typeof storeDir === "string" && storeDir !== "", `readHistory reads ${JSON.stringify(storeDir)} for the run before this one, and an empty directory is the tree itself`);
  const file = join(storeDir, "history.jsonl");
  if (!existsSync(file)) return null;
  const lines = readFileSync(file, "utf8").trim().split("\n").filter(Boolean);
  if (!lines.length) return null;
  let record = null;
  try {
    record = JSON.parse(lines[lines.length - 1]);
  } catch {
    return null;
  }
  assert(typeof record === "object", `the last line of ${file} is ${typeof record}, and the run-to-run comparison reads the model keys off it`);
  return record;
}

const ghArgs = (repo, args) => {
  assert(typeof repo === "string" && repo !== "", `ghArgs addresses ${JSON.stringify(repo)}, and gh answers for the repository the working directory happens to be in`);
  assert(Array.isArray(args) && args.length >= 1, `ghArgs builds a gh call out of ${typeof args}, and a call with no subcommand prints usage instead of reporting anything`);
  return ["-R", repo, ...args];
};

function gh(repo, args) {
  assert(typeof repo === "string" && repo !== "", `gh is called as ${JSON.stringify(repo)}, and an empty repository is the one the working directory resolves to`);
  assert(Array.isArray(args), `gh is called with ${typeof args}, and only a list of arguments reaches gh as arguments`);
  return spawnSync("gh", ghArgs(repo, args), { encoding: "utf8" });
}

export function standingIssue(repo) {
  const list = gh(repo, ["issue", "list", "--state", "open", "--limit", "200", "--json", "number,title"]);
  if (list.status !== 0) throw new Error(`the open-issue listing failed: ${(list.stderr || "").trim().split("\n").pop()}`);
  const open = JSON.parse(list.stdout);
  assert(Array.isArray(open), `gh answered the issue listing with ${typeof open}, and the standing report is looked up in it by title`);
  assert(open.every((i) => Number.isInteger(i.number) && typeof i.title === "string"), `gh listed an open issue carrying ${JSON.stringify(open.find((i) => !Number.isInteger(i.number) || typeof i.title !== "string"))}, and the run matches on the title and comments by the number`);
  const number = open.find((i) => i.title === TITLE)?.number ?? 0;
  return number;
}

export function publish(repo, body, { dryRun }) {
  if (dryRun) return "dry run — the tracker was not touched";
  assert(typeof repo === "string" && repo !== "", `publish posts to ${JSON.stringify(repo)}, and gh would pick the repository of whatever directory it runs in`);
  assert(typeof body === "string" && body.trim() !== "", `publish was handed a body of ${JSON.stringify(body).slice(0, 40)}, and an empty one leaves the standing report with nothing in it`);
  const number = standingIssue(repo);
  const [args, verb] = number ? [["issue", "comment", String(number), "--body", body], `commented on #${number}`] : [["issue", "create", "--title", TITLE, "--body", body], `opened "${TITLE}"`];
  const r = gh(repo, args);
  if (r.status !== 0) throw new Error(`the tracker write failed: ${(r.stderr || "").trim().split("\n").pop()}`);
  return verb;
}

export function buildRecord({ cwd, opts, env }) {
  assert(Array.isArray(opts.scope) && opts.scope.length > 0, `buildRecord measures ${typeof opts.scope}, and a run over no paths would report a clean tree it never looked at`);
  const storeDir = resolve(cwd, opts.storeDir);
  const ctx = { cwd, scope: opts.scope, budget: opts.budget, storeDir, ruleChunk: opts.ruleChunk };
  const treeSha = git(cwd, ["rev-parse", "HEAD"]);
  const version = spawnSync(bin(env), ["--version"], { cwd, encoding: "utf8" }).stdout.trim();
  const treeConfigured = existsSync(join(cwd, "zanity.toml")) ? readFileSync(join(cwd, "zanity.toml"), "utf8") : "";
  const started = performance.now();
  const base = runZanity(env, { ...ctx, args: ctx.scope, store: join(storeDir, "deterministic.db") });
  const deterministicSecs = Math.round((performance.now() - started) / 1000);
  const deterministic = base.findings ?? [];
  const layers = layerUrls({ overrides: opts.overrides, layers: opts.layers, treeConfigured }).map((entry) =>
    entry.problem
      ? { layer: entry.layer, url: entry.url, source: entry.source, secs: 0, state: STATE.skipped, cause: entry.problem, progress: null, model: [], measured: false }
      : measureLayer(env, ctx, entry, deterministic),
  );
  const previous = readHistory(storeDir);
  const modelKeys = layers.flatMap((l) => l.model.map(key));
  const record = {
    date: new Date().toISOString().slice(0, 10), treeSha, version, scope: opts.scope, layers, deterministic, deterministicSecs,
    previousSha: previous?.treeSha ?? "",
  };
  const out = { ...record, modelKeys, agreement: agreement(modelKeys, previous?.modelKeys) };
  assert(out.layers.length === opts.layers.length, `buildRecord reported ${out.layers.length} layers for the ${opts.layers.length} it was asked to measure, so a layer went missing from the report`);
  return out;
}

export const exitCodeFor = (record) => {
  assert(Array.isArray(record.layers), `exitCodeFor ranks ${typeof record.layers}, and the worst layer is what the run exits with`);
  const code = worst(record.layers.map((l) => (l.state === STATE.partial ? EXIT.partial : l.measured ? EXIT.ok : EXIT.skip)));
  assert(Object.values(EXIT).includes(code), `exitCodeFor mapped the run to exit ${code}, which is not an exit this script defines`);
  return code;
};

const refuse = (why) => {
  assert(typeof why === "string", `refuse prints ${typeof why} as the reason the run stopped`);
  assert(why.trim() !== "", `refuse prints a blank reason, and the nightly would exit 1 with nothing a human can act on`);
  process.stderr.write(`zanity-model-check: REFUSED — ${why}\n`);
  return EXIT.refusal;
};

function reportToTracker(cwd, opts, body) {
  assert(typeof opts === "object", `reportToTracker reads the tracker flags out of ${typeof opts}, and a run that was told not to report still has to exit honestly`);
  const repo = opts.repo || spawnSync("gh", ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], { cwd, encoding: "utf8" }).stdout.trim();
  assert(repo === "" || repo.includes("/"), `reportToTracker resolved "${repo}" as the repository to report to, and gh cannot address anything but OWNER/REPO`);
  if (!repo) return refuse("no repository to report to");
  try {
    process.stderr.write(`zanity-model-check: ${publish(repo, body, { dryRun: opts.dryRun })}\n`);
  } catch (e) {
    return refuse(e.message);
  }
  return EXIT.ok;
}

function main(argv, env) {
  assert(Array.isArray(argv), `main runs on ${typeof argv}, and the flags it reads are arguments`);
  assert(typeof env === "object", `main reads its budget and ZANITY_BIN out of ${typeof env}`);
  const opts = readOptions(argv);
  if (opts.help) return process.stdout.write(`${USAGE}\n`) ?? EXIT.ok;
  if (opts.error) return process.stderr.write(`zanity-model-check: ${opts.error}\n\n${USAGE}\n`) ?? EXIT.usage;
  const cwd = git(process.cwd(), ["rev-parse", "--show-toplevel"]);
  const storeDir = resolve(cwd, opts.storeDir);
  mkdirSync(storeDir, { recursive: true });
  const record = buildRecord({ cwd, opts, env });
  const body = reportBody(record);
  if (opts.report) writeFileSync(join(cwd, opts.report), body);
  appendFileSync(join(storeDir, "history.jsonl"), `${JSON.stringify(record)}\n`);
  process.stdout.write(`${body}\n`);
  if (!opts.tracker) return exitCodeFor(record);
  const code = worst([exitCodeFor(record), reportToTracker(cwd, opts, body)]);
  assert(Object.values(EXIT).includes(code), `main finished with exit ${code}, which is not an exit this script defines`);
  return code;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit(main(process.argv.slice(2), process.env));