#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { EXIT, LAYERS, STATE, worst, layerUrls, key, modelFindings, progress, countAnswers, outcome, agreement, reportBody } from "./zanitymodel.mjs";

const TITLE = "[zanity] nightly model-layer report";
const DEFAULT_BUDGET = 1800;
const DEFAULT_LAYERS = "semantic";
const UNKNOWN = -1;

const USAGE = `usage: zanity-model-check.mjs [--scope <path>]... [--layers semantic,infer] [--budget-secs <n>]
       [--store-dir <dir>] [--infer-url <url>] [--semantic-url <url>] [--report <file>]
       [--repo OWNER/REPO] [--no-tracker] [--dry-run]

Measures zanity's model layers on this tree: what each costs, what it finds beyond the
deterministic run, and how it agrees with the run before it. A measurement, never a gate:
it refuses nothing, and a layer that could not run is reported as a skip, not hidden.

--layers defaults to ${DEFAULT_LAYERS}. --infer is opt-in per --scope, and this script does not
chunk the rule set: #1478 measured that default-width path at 58s per function, while #1844's
1.11s per function came from a 39-rule chunk this script does not send.`;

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
  const out = {
    layers,
    budget,
    scope: argList(argv, "--scope").length ? argList(argv, "--scope") : ["."],
    storeDir: argValue(argv, "--store-dir", join("tmp", "zanity-measure")),
    overrides: { infer: argValue(argv, "--infer-url", ""), semantic: argValue(argv, "--semantic-url", "") },
    report: argValue(argv, "--report", ""),
    repo: argValue(argv, "--repo", ""),
    dryRun: argv.includes("--dry-run"),
    tracker: !argv.includes("--no-tracker"),
  };
  assert(out.scope.length >= 1, `readOptions took no path to scan, and a run with an empty scope would report a tree it never measured`);
  assert(typeof out.storeDir === "string" && out.storeDir !== "", `readOptions took ${JSON.stringify(out.storeDir)} as --store-dir, and an empty one puts the measurement databases in the root of the tree`);
  return out;
}

const git = (cwd, ...args) => {
  assert(typeof cwd === "string" && cwd !== "", `git runs in ${JSON.stringify(cwd)}, and an empty cwd runs it in this process's directory instead of the tree being measured`);
  assert(args.length >= 1, `git was asked to run with no subcommand, which prints its usage rather than answering anything`);
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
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
    findings = JSON.parse(r.stdout || "[]");
  } catch {
    findings = null;
  }
  return { status: r.status ?? 1, findings, stderr: r.stderr ?? "", timedOut: r.error?.code === "ETIMEDOUT" };
}

function storedAnswers(env, { cwd, store }) {
  assert(typeof store === "string" && store !== "", `storedAnswers counts the answers in ${JSON.stringify(store)}, and an empty store path counts the developer's own store`);
  const r = spawnSync(bin(env), ["stats", "--plain"], { cwd, env: childEnv(env, store), encoding: "utf8", timeout: 120_000 });
  const answers = r.status === 0 ? countAnswers(r.stdout) : UNKNOWN;
  assert(answers === UNKNOWN || answers >= 0, `storedAnswers counted ${answers} answers in ${store}, and a negative count that is not UNKNOWN is a store this reader cannot read`);
  return answers;
}

export function measureLayer(env, ctx, entry, deterministic) {
  assert(Array.isArray(deterministic), `measureLayer subtracts ${typeof deterministic}, which is what the deterministic run already reported`);
  const { layer, url } = entry;
  const store = join(ctx.storeDir, `${layer}.db`);
  const started = performance.now();
  const r = runZanity(env, { ...ctx, args: [`--${layer}`, ...ctx.scope], store });
  const secs = Math.round((performance.now() - started) / 1000);
  const answers = layer === "infer" ? storedAnswers(env, { cwd: ctx.cwd, store }) : UNKNOWN;
  const verdict = outcome({ status: r.status, findings: r.findings, timedOut: r.timedOut, budgetSecs: ctx.budget, answers, stderr: r.stderr });
  const out = {
    layer, url, source: entry.source, secs, state: verdict.state, cause: verdict.cause, progress: progress(r.stderr, layer),
    model: verdict.state === STATE.measured ? modelFindings(r.findings, deterministic) : [],
    measured: verdict.state === STATE.measured,
  };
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
  const number = open.find((i) => i.title === TITLE)?.number ?? 0;
  assert(number > 0 || open.length < 200, `"${TITLE}" is not among the 200 most recent open issues, so this run would open a second standing report instead of commenting on the first`);
  return number;
}

export function publish(repo, body, { dryRun }) {
  assert(typeof repo === "string" && repo !== "", `publish posts to ${JSON.stringify(repo)}, and gh would pick the repository of whatever directory it runs in`);
  assert(typeof body === "string" && body.trim() !== "", `publish was handed a body of ${JSON.stringify(body).slice(0, 40)}, and an empty one leaves the standing report with nothing in it`);
  if (dryRun) return "dry run — the tracker was not touched";
  const number = standingIssue(repo);
  const [args, verb] = number ? [["issue", "comment", String(number), "--body", body], `commented on #${number}`] : [["issue", "create", "--title", TITLE, "--body", body], `opened "${TITLE}"`];
  const r = gh(repo, args);
  if (r.status !== 0) throw new Error(`the tracker write failed: ${(r.stderr || "").trim().split("\n").pop()}`);
  return verb;
}

export function buildRecord({ cwd, opts, env }) {
  assert(Array.isArray(opts.scope) && opts.scope.length > 0, `buildRecord measures ${typeof opts.scope}, and a run over no paths would report a clean tree it never looked at`);
  const storeDir = join(cwd, opts.storeDir);
  const ctx = { cwd, scope: opts.scope, budget: opts.budget, storeDir };
  const treeSha = git(cwd, "rev-parse", "HEAD");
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
  const cwd = git(process.cwd(), "rev-parse", "--show-toplevel");
  mkdirSync(join(cwd, opts.storeDir), { recursive: true });
  const record = buildRecord({ cwd, opts, env });
  const body = reportBody(record);
  if (opts.report) writeFileSync(join(cwd, opts.report), body);
  appendFileSync(join(cwd, opts.storeDir, "history.jsonl"), `${JSON.stringify(record)}\n`);
  process.stdout.write(`${body}\n`);
  if (!opts.tracker) return exitCodeFor(record);
  const code = worst([exitCodeFor(record), reportToTracker(cwd, opts, body)]);
  assert(Object.values(EXIT).includes(code), `main finished with exit ${code}, which is not an exit this script defines`);
  return code;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit(main(process.argv.slice(2), process.env));