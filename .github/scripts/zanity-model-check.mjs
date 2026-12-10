#!/usr/bin/env node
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

--layers defaults to ${DEFAULT_LAYERS}. --infer is opt-in per --scope: measured on this tree
at zanity 0.7.31 it costs 58s per function on real code, which puts the whole tree near
ten days, and it aborts at the first function past the model server's token limit.`;

const argList = (argv, name) => {
  const out = [];
  for (let i = 0; i < argv.length; i += 1) if (argv[i] === name) out.push(argv[++i]);
  return out;
};

const argValue = (argv, name, fallback) => {
  const i = argv.indexOf(name);
  return i < 0 || argv[i + 1] === undefined ? fallback : argv[i + 1];
};

export function readOptions(argv) {
  if (argv.includes("--help") || argv.includes("-h")) return { help: true };
  const layers = String(argValue(argv, "--layers", DEFAULT_LAYERS)).split(",").map((s) => s.trim()).filter(Boolean);
  const unknown = layers.filter((l) => !LAYERS.includes(l));
  if (unknown.length) return { error: `unknown layer ${unknown.join(", ")}; the layers are ${LAYERS.join(", ")}` };
  const budget = Number(argValue(argv, "--budget-secs", process.env.ZANITY_MODEL_BUDGET_SECS || DEFAULT_BUDGET));
  if (!Number.isInteger(budget) || budget < 1) return { error: `--budget-secs must be a positive whole number of seconds, got '${budget}'` };
  return {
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
}

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const bin = (env) => env.ZANITY_BIN || "zanity";

function childEnv(env, store) {
  const out = { ...env, ZANITY_STORE: store, ZANITY_NO_UPDATE_NOTIFIER: "1" };
  delete out.TYPESAFE_API_KEY;
  delete out.KEV_API_KEY;
  return out;
}

export function runZanity(env, { cwd, args, store, budget }) {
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
  const r = spawnSync(bin(env), ["stats", "--plain"], { cwd, env: childEnv(env, store), encoding: "utf8", timeout: 120_000 });
  return r.status === 0 ? countAnswers(r.stdout) : UNKNOWN;
}

export function measureLayer(env, ctx, entry, deterministic) {
  const { layer, url } = entry;
  const store = join(ctx.storeDir, `${layer}.db`);
  const started = performance.now();
  const r = runZanity(env, { ...ctx, args: [`--${layer}`, ...ctx.scope], store });
  const secs = Math.round((performance.now() - started) / 1000);
  const answers = layer === "infer" ? storedAnswers(env, { cwd: ctx.cwd, store }) : UNKNOWN;
  const verdict = outcome({ status: r.status, findings: r.findings, timedOut: r.timedOut, budgetSecs: ctx.budget, answers, stderr: r.stderr });
  return {
    layer, url, source: entry.source, secs, state: verdict.state, cause: verdict.cause, progress: progress(r.stderr, layer),
    model: verdict.state === STATE.measured ? modelFindings(r.findings, deterministic) : [],
    measured: verdict.state === STATE.measured,
  };
}

function readHistory(storeDir) {
  const file = join(storeDir, "history.jsonl");
  if (!existsSync(file)) return null;
  const lines = readFileSync(file, "utf8").trim().split("\n").filter(Boolean);
  if (!lines.length) return null;
  try {
    return JSON.parse(lines[lines.length - 1]);
  } catch {
    return null;
  }
}

const ghArgs = (repo, args) => ["-R", repo, ...args];

function gh(repo, args) {
  return spawnSync("gh", ghArgs(repo, args), { encoding: "utf8" });
}

export function standingIssue(repo) {
  const list = gh(repo, ["issue", "list", "--state", "open", "--limit", "200", "--json", "number,title"]);
  if (list.status !== 0) throw new Error(`the open-issue listing failed: ${(list.stderr || "").trim().split("\n").pop()}`);
  return JSON.parse(list.stdout).find((i) => i.title === TITLE)?.number ?? 0;
}

export function publish(repo, body, { dryRun }) {
  if (dryRun) return "dry run — the tracker was not touched";
  const number = standingIssue(repo);
  const [args, verb] = number ? [["issue", "comment", String(number), "--body", body], `commented on #${number}`] : [["issue", "create", "--title", TITLE, "--body", body], `opened "${TITLE}"`];
  const r = gh(repo, args);
  if (r.status !== 0) throw new Error(`the tracker write failed: ${(r.stderr || "").trim().split("\n").pop()}`);
  return verb;
}

export function buildRecord({ cwd, opts, env }) {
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
  const record = {
    date: new Date().toISOString().slice(0, 10), treeSha, version, scope: opts.scope, layers, deterministic, deterministicSecs,
    previousSha: previous?.treeSha ?? "",
  };
  return { ...record, modelKeys: layers.flatMap((l) => l.model.map(key)), agreement: agreement(layers.flatMap((l) => l.model.map(key)), previous?.modelKeys) };
}

export const exitCodeFor = (record) => worst(record.layers.map((l) => (l.state === STATE.partial ? EXIT.partial : l.measured ? EXIT.ok : EXIT.skip)));

const refuse = (why) => {
  process.stderr.write(`zanity-model-check: REFUSED — ${why}\n`);
  return EXIT.refusal;
};

function reportToTracker(cwd, opts, body) {
  const repo = opts.repo || spawnSync("gh", ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], { cwd, encoding: "utf8" }).stdout.trim();
  if (!repo) return refuse("no repository to report to");
  try {
    process.stderr.write(`zanity-model-check: ${publish(repo, body, { dryRun: opts.dryRun })}\n`);
  } catch (e) {
    return refuse(e.message);
  }
  return EXIT.ok;
}

function main(argv, env) {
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
  return worst([exitCodeFor(record), reportToTracker(cwd, opts, body)]);
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit(main(process.argv.slice(2), process.env));