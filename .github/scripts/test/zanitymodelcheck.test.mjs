import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, chmodSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { layerUrls, modelFindings, outcome, worst, countAnswers, baseUrl, ruleCatalogue, chunkRules, mergeRuns, EXIT, STATE, MARKER } from "../zanitymodel.mjs";

const SCRIPT = resolve(import.meta.dirname, "..", "zanity-model-check.mjs");

const f = (path, line, rule) => ({ path, line, rule, severity: "warning", message: "m" });

test("an unset infer url is refused before zanity is asked, and semantic falls back to loopback", () => {
  const bare = layerUrls({ layers: ["infer", "semantic"], treeConfigured: "" });
  assert.match(bare[0].problem, /api\.typesafe\.ai/);
  assert.equal(bare[1].problem, "");
  assert.equal(bare[1].url, "http://127.0.0.1:8080");
  assert.equal(bare[1].source, "zanity's own default");
  const off = layerUrls({ layers: ["infer"], treeConfigured: '[infer]\nurl = "https://kev.example.test"\n' });
  assert.match(off[0].problem, /not a loopback address/);
  assert.equal(layerUrls({ layers: ["infer"], treeConfigured: '[infer]\nurl = "http://127.0.0.1:8009"\n' })[0].problem, "");
});

test("a semantic url that already names the embed path is trimmed to the base", () => {
  assert.equal(baseUrl("http://127.0.0.1:8080/v1/embeddings"), "http://127.0.0.1:8080");
  const [semantic] = layerUrls({ layers: ["semantic"], treeConfigured: '[semantic]\nurl = "http://127.0.0.1:8080/v1/embeddings"\n' });
  assert.equal(semantic.url, "http://127.0.0.1:8080");
});

test("model findings are the flagged run minus the deterministic run, keyed on place and rule", () => {
  const flagged = [f("a.mjs", 3, "shared"), f("a.mjs", 3, "model-only"), f("a.mjs", 3, "model-only"), f("b.mjs", 9, "vague-error")];
  const keys = modelFindings(flagged, [f("a.mjs", 3, "shared"), f("z.mjs", 1, "elsewhere")]).map((x) => `${x.path}:${x.line}:${x.rule}`);
  assert.deepEqual(keys, ["a.mjs:3:model-only", "b.mjs:9:vague-error"]);
});

test("a failed layer is a skip when nothing landed and a partial when something did", () => {
  const dead = { status: 74, findings: null, stderr: "x\nNothing answered at that address", budgetSecs: 60, answers: 0 };
  assert.equal(outcome({ ...dead, timedOut: false }).state, STATE.skipped);
  assert.match(outcome({ ...dead, timedOut: false }).cause, /Nothing answered/);
  assert.equal(outcome({ ...dead, timedOut: false, answers: 4 }).state, STATE.partial);
  assert.equal(outcome({ status: 0, findings: [], stderr: "", timedOut: false, answers: 0, budgetSecs: 60 }).state, STATE.measured);
  assert.match(outcome({ ...dead, timedOut: true, answers: 9 }).cause, /budget cut the run off/);
  assert.equal(outcome({ ...dead, timedOut: true }).state, STATE.skipped);
});

test("the worst layer outcome decides the exit, and a refusal outranks a partial", () => {
  assert.equal(worst([EXIT.ok, EXIT.ok]), EXIT.ok);
  assert.equal(worst([EXIT.ok, EXIT.skip]), EXIT.skip);
  assert.equal(worst([EXIT.skip, EXIT.partial]), EXIT.partial);
  assert.equal(worst([EXIT.partial, EXIT.refusal]), EXIT.refusal);
  assert.equal(countAnswers('rule="a"\tanswers=3\nrule="b"\tanswers=0\n'), 3);
});

test("the rule catalogue comes from the refusal, and slicing loses no rule", () => {
  assert.deepEqual(ruleCatalogue("Unknown rule 'x'.\nThe rules are: all aaa bbb ccc\n"), ["aaa", "bbb", "ccc"]);
  assert.deepEqual(ruleCatalogue("nothing here"), []);
  assert.deepEqual(chunkRules(["a", "b", "c"], 2), ["a,b", "c"]);
  assert.deepEqual(chunkRules(["a", "b"], 0), ["a,b"]);
  assert.deepEqual(chunkRules([], 2), []);
  assert.equal(mergeRuns([{ status: 0, findings: [1], stderr: "a" }, { status: 0, findings: [2], stderr: "" }]).status, 0);
  assert.deepEqual(mergeRuns([{ status: 0, findings: [1], stderr: "" }, { status: 74, findings: null, stderr: "b" }]).findings, [1]);
  assert.equal(mergeRuns([{ status: 0, findings: [1], stderr: "" }, { status: 74, findings: null, stderr: "b" }]).status, 74);
});

test("the catalogue the real binary prints carries a gloss after 'all', and a gloss is not a rule", () => {
  const printed = "The rules are: all (every rule, as --production runs) parse-error forbidden-call cwe-15 ext-human-004";
  assert.deepEqual(ruleCatalogue(printed), ["parse-error", "forbidden-call", "cwe-15", "ext-human-004"]);
  assert.deepEqual(chunkRules(ruleCatalogue(printed), 2), ["parse-error,forbidden-call", "cwe-15,ext-human-004"]);
  assert.throws(() => ruleCatalogue("The rules are: all (every rule) parse-error (broken"), /broken/);
});

function stub(dir, { exit = { infer: 0, semantic: 0 }, answers = 0, findings = {}, envelope = false } = {}) {
  const emit = envelope
    ? "const t = table[layer] ?? []; process.stdout.write(JSON.stringify({ findings: t, totals: { flagged: t.length } }));"
    : "process.stdout.write(JSON.stringify(table[layer] ?? []));";
  const bin = join(dir, "fakezanity");
  writeFileSync(bin, `#!/usr/bin/env node
const argv = process.argv.slice(2);
const layer = argv.includes("--infer") ? "infer" : argv.includes("--semantic") ? "semantic" : "deterministic";
if (argv[0] === "--version") { process.stdout.write("zanity 9.9.9\\n"); process.exit(0); }
if (argv[0] === "stats") { process.stdout.write("rule=\\"a\\"\\tanswers=${answers}\\n"); process.exit(0); }
if (argv.includes("zanity-rule-catalogue-probe")) { process.stderr.write("Unknown rule 'zanity-rule-catalogue-probe'.\\nThe rules are: all (every rule, as --production runs) aaa bbb ccc ddd eee\\n"); process.exit(2); }
if (argv.includes("--rules")) require("node:fs").appendFileSync(process.env.STUB_LOG, "rules:" + argv[argv.indexOf("--rules") + 1] + "\\n");
require("node:fs").appendFileSync(process.env.STUB_LOG, layer + "\\n");
const table = ${JSON.stringify(findings)};
process.stderr.write(layer === "infer"
  ? "zanity: --infer had questions about 7 functions: 0 answered from the store, 7 asked of stub-model in 1m0s.\\n"
  : "zanity: --semantic had 40 texts to embed: 0 from the store, 40 embedded by stub-embedder.\\n");
if (${JSON.stringify(exit)}.hasOwnProperty(layer) && ${JSON.stringify(exit)}[layer] !== 0) {
  process.stderr.write("stub-model could not reach its server: ConnectionFailed (HTTP 0, 3 attempts)\\n");
  process.exit(${JSON.stringify(exit)}[layer]);
}
${emit}
`);
  chmodSync(bin, 0o755);
  return bin;
}

function repo({ config = '[infer]\nurl = "http://127.0.0.1:8009"\n' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "zmc-"));
  const git = (words) => spawnSync("git", words, { cwd: dir, encoding: "utf8" });
  git(["init", "-q"]);
  git(["config", "user.email", "t@t"]);
  git(["config", "user.name", "t"]);
  writeFileSync(join(dir, "zanity.toml"), config);
  writeFileSync(join(dir, "a.mjs"), "export const a = 1;\n");
  git(["add", "-A"]);
  git(["commit", "-qm", "base"]);
  return dir;
}

function run(dir, extra = [], env = {}) {
  return spawnSync(process.execPath, [SCRIPT, "--store-dir", "store", ...extra], {
    cwd: dir, encoding: "utf8", env: { ...process.env, HOME: dir, STUB_LOG: join(dir, "asked.log"), ...env },
  });
}

const findings = {
  deterministic: [f("a.mjs", 1, "shared-rule")],
  infer: [f("a.mjs", 1, "shared-rule"), f("a.mjs", 1, "cryptic-error")],
  semantic: [f("a.mjs", 1, "shared-rule"), f("a.mjs", 1, "semantic-coupling")],
};

test("a measured run reports each layer's cost, its model findings and its zanity version", () => {
  const dir = repo();
  const r = run(dir, ["--no-tracker", "--layers", "infer,semantic"], { ZANITY_BIN: stub(dir, { findings }) });
  assert.equal(r.status, EXIT.ok, r.stderr);
  assert.match(r.stdout, /### infer — measured/);
  assert.match(r.stdout, /functions: 7, asked: 7/);
  assert.match(r.stdout, /texts: 40, embedded: 40/);
  assert.match(r.stdout, /cryptic-error \| 1/);
  assert.match(r.stdout, /semantic-coupling \| 1/);
  assert.doesNotMatch(r.stdout, /shared-rule \|/);
  assert.match(r.stdout, /zanity 9\.9\.9/);
  assert.ok(existsSync(join(dir, "store", "history.jsonl")));
});

test("a --json envelope is read as the findings it wraps, as a bare array is", () => {
  const dir = repo();
  const r = run(dir, ["--no-tracker", "--layers", "infer"], { ZANITY_BIN: stub(dir, { findings, envelope: true }) });
  assert.equal(r.status, EXIT.ok, r.stderr);
  assert.match(r.stdout, /### infer — measured/);
  assert.match(r.stdout, /cryptic-error \| 1/);
  assert.doesNotMatch(r.stdout, /shared-rule \|/);
});

test("an absolute --store-dir keeps its store outside the tree instead of nesting a copy inside it", () => {
  const dir = repo();
  const outside = mkdtempSync(join(tmpdir(), "zmc-outside-"));
  const r = spawnSync(process.execPath, [SCRIPT, "--no-tracker", "--layers", "infer", "--store-dir", join(outside, "keep")], {
    cwd: dir, encoding: "utf8", env: { ...process.env, HOME: dir, STUB_LOG: join(dir, "asked.log"), ZANITY_BIN: stub(dir, { findings }) },
  });
  assert.equal(r.status, EXIT.ok, r.stderr);
  assert.ok(existsSync(join(outside, "keep", "history.jsonl")), "the night's history belongs where --store-dir names");
  assert.equal(existsSync(join(dir, "outside")), false, "an absolute path joined onto the tree root would nest a second store under the repository");
});

test("a layer whose server never answered is a skip that names zanity's own cause", () => {
  const dir = repo();
  const r = run(dir, ["--no-tracker", "--layers", "infer,semantic"], { ZANITY_BIN: stub(dir, { exit: { infer: 74 }, findings }) });
  assert.equal(r.status, EXIT.skip, r.stderr);
  assert.match(r.stdout, /### infer — skipped/);
  assert.match(r.stdout, /ConnectionFailed/);
  assert.match(r.stdout, /### semantic — measured/);
});

test("a layer that died partway is a partial, never a measurement", () => {
  const dir = repo();
  const r = run(dir, ["--no-tracker", "--layers", "infer,semantic"], { ZANITY_BIN: stub(dir, { exit: { infer: 74 }, answers: 5, findings }) });
  assert.equal(r.status, EXIT.partial, r.stderr);
  assert.match(r.stdout, /### infer — partial/);
  assert.doesNotMatch(r.stdout, /### infer — measured[\s\S]*cryptic-error/);
});

test("an unset infer url skips the layer without asking zanity for it", () => {
  const dir = repo({ config: "" });
  const r = run(dir, ["--no-tracker", "--layers", "infer"], { ZANITY_BIN: stub(dir, { findings }) });
  assert.equal(r.status, EXIT.skip, r.stderr);
  assert.match(r.stdout, /api\.typesafe\.ai/);
  assert.equal(readFileSync(join(dir, "asked.log"), "utf8"), "deterministic\n");
});

test("the infer layer is asked in rule slices, one run per slice on one store", () => {
  const dir = repo();
  const r = run(dir, ["--no-tracker", "--layers", "infer", "--rule-chunk", "2"], { ZANITY_BIN: stub(dir, { findings }) });
  assert.equal(r.status, EXIT.ok, r.stderr);
  const asked = readFileSync(join(dir, "asked.log"), "utf8").trim().split("\n");
  assert.deepEqual(asked.filter((l) => l.startsWith("rules:")), ["rules:aaa,bbb", "rules:ccc,ddd", "rules:eee"]);
  assert.equal(asked.filter((l) => l === "infer").length, 3);
  assert.match(r.stdout, /### infer — measured/);
  assert.match(r.stdout, /rule chunks: 3 at 2 rules each/);
  assert.match(r.stdout, /cryptic-error \| 1/);
});

test("the report goes to one standing issue, and a tracker that refuses is a refusal", () => {
  const dir = repo();
  const bin = stub(dir, { findings });
  const ghDir = join(dir, "gh");
  const mode = join(dir, "gh-mode");
  const log = join(dir, "gh-log");
  mkdirSync(ghDir, { recursive: true });
  writeFileSync(join(ghDir, "gh"), `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(process.env.GH_LOG, JSON.stringify(process.argv.slice(2)) + "\\n");
if (fs.readFileSync(process.env.GH_MODE, "utf8") === "fail") { process.stderr.write("gh: simulated failure\\n"); process.exit(1); }
process.stdout.write("[]\\n");
`);
  chmodSync(join(ghDir, "gh"), 0o755);
  writeFileSync(mode, "ok");
  writeFileSync(log, "");
  const env = { ZANITY_BIN: bin, PATH: `${ghDir}:${process.env.PATH}`, GH_LOG: log, GH_MODE: mode };
  const dry = run(dir, ["--repo", "o/r", "--layers", "infer,semantic", "--dry-run"], env);
  assert.equal(dry.status, EXIT.ok, dry.stderr);
  assert.equal(readFileSync(join(dir, "gh-log"), "utf8"), "");
  const live = run(dir, ["--repo", "o/r", "--layers", "infer,semantic"], env);
  assert.equal(live.status, EXIT.ok, live.stderr);
  const calls = readFileSync(log, "utf8");
  assert.match(calls, /"issue","create"/);
  assert.ok(calls.includes(MARKER), "the report body carries the standing-issue marker");
  assert.match(readFileSync(join(dir, "gh-log"), "utf8"), /"-R","o\/r"/);
  writeFileSync(mode, "fail");
  const refused = run(dir, ["--repo", "o/r", "--layers", "infer,semantic"], env);
  assert.equal(refused.status, EXIT.refusal);
  assert.match(refused.stderr, /REFUSED/);
});