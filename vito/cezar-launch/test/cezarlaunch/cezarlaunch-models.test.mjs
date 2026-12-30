import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { renderPiAgent } from "../../src/cezarlaunch/cezarlaunch-models.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..", "..");
const FAKE_KEY = ["sk", "abcdefgh12345"].join("-");
const GRANTS = [{ name: "ANTHROPIC_API_KEY", hosts: ["api.anthropic.com"] }, { name: "GREENPT_API_KEY", hosts: ["api.greenpt.invalid"] }];
const ANTHROPIC = { baseUrl: "https://api.anthropic.com", api: "anthropic-messages", apiKey: "${ANTHROPIC_API_KEY}", models: [{ id: "claude-opus-5-5" }] };
const GREENPT = { baseUrl: "https://api.greenpt.invalid/v1", apiKey: "${GREENPT_API_KEY}", models: [{ id: "glm-5.3-flash" }] };
const ADVISOR = { advisor: "anthropic/claude-opus-5-5", executor: "anthropic/claude-opus-5-5", advisorFallbackModel: "greenpt/glm-5.3-flash" };
const SPLASH = { baseUrl: "http://127.0.0.1:8005/v1", api: "openai-completions", apiKey: "${SPLASH_M5NANO_API_KEY}", authHeader: true, models: [{ id: "m5-nano-q4", reasoning: true, input: ["text"], thinkingLevelMap: { high: "high" } }] };
const SPLASH_ADVISOR = { advisor: "anthropic/claude-opus-5-5", advisorEffort: "high", executor: "splash-m5nano/m5-nano-q4", executorEffort: "high", advisorFallbackModel: "greenpt/glm-5.3-flash" };

function fixture({ providers = { anthropic: ANTHROPIC, greenpt: GREENPT }, advisor = ADVISOR } = {}) {
  const home = mkdtempSync(join(tmpdir(), "models-render-"));
  mkdirSync(join(home, ".pi", "agent"), { recursive: true });
  writeFileSync(join(home, ".pi", "agent", "models.json"), JSON.stringify({ providers, extra: "dropped" }));
  if (advisor) writeFileSync(join(home, ".pi", "agent", "advisor.json"), JSON.stringify(advisor));
  return { home, out: join(home, ".cezar", "cockpit", "pi-agent") };
}

const render = (home, grants = GRANTS, options = {}) => renderPiAgent({ home, vitoRoot: ROOT, grants, ...options });
const cockpitEntries = (home) => readdirSync(join(home, ".cezar", "cockpit")).sort();

test("an env reference renders as the placeholder, only providers survive, advisor.json and the extension are copied", () => {
  const { home, out } = fixture();
  render(home);
  const doc = JSON.parse(readFileSync(join(out, "models.json"), "utf8"));
  assert.deepEqual(Object.keys(doc), ["providers"]);
  assert.equal(doc.providers.anthropic.apiKey, "placeholder");
  assert.equal(readFileSync(join(out, "advisor.json"), "utf8"), JSON.stringify(ADVISOR));
  assert.ok(existsSync(join(out, "extensions", "only-my-models.js")));
  assert.equal(statSync(join(out, "models.json")).mode & 0o222, 0);
  assert.deepEqual(cockpitEntries(home), ["pi-agent"]);
});

test("the splash route renders a loopback forward with placeholder auth and preserves both efforts", () => {
  const { home, out } = fixture({ providers: { anthropic: ANTHROPIC, greenpt: GREENPT, "splash-m5nano": SPLASH }, advisor: SPLASH_ADVISOR });
  render(home, [...GRANTS, { name: "SPLASH_API_KEY", hosts: ["host.docker.internal"] }], { splash: "host.docker.internal:8005" });
  const doc = JSON.parse(readFileSync(join(out, "models.json"), "utf8"));
  assert.equal(doc.providers["splash-m5nano"].baseUrl, "http://127.0.0.1:8010/v1");
  assert.equal(doc.providers["splash-m5nano"].apiKey, "placeholder");
  assert.equal(doc.providers["splash-m5nano"].authHeader, true);
  assert.deepEqual(doc.providers["splash-m5nano"].models[0].thinkingLevelMap, { high: "high" });
  assert.deepEqual(JSON.parse(readFileSync(join(out, "advisor.json"), "utf8")), SPLASH_ADVISOR);
});

test("the splash route leaves the upstream host grant to the proxy", () => {
  const { home, out } = fixture({ providers: { anthropic: ANTHROPIC, greenpt: GREENPT, "splash-m5nano": SPLASH }, advisor: SPLASH_ADVISOR });
  render(home, [...GRANTS, { name: "SPLASH_API_KEY", hosts: ["route.example"] }], { splash: "route.example:9005" });
  const doc = JSON.parse(readFileSync(join(out, "models.json"), "utf8"));
  assert.equal(doc.providers["splash-m5nano"].baseUrl, "http://127.0.0.1:8010/v1");
});

test("a literal key refuses the start, names the provider and leaves no file", () => {
  const { home } = fixture({ providers: { anthropic: { ...ANTHROPIC, apiKey: FAKE_KEY } } });
  assert.throws(() => render(home), /anthropic/);
  assert.deepEqual(cockpitEntries(home), []);
});

test("a literal header value refuses, naming provider and field", () => {
  const { home } = fixture({ providers: { anthropic: { ...ANTHROPIC, headers: { "x-org": "literalvalue" } } } });
  assert.throws(() => render(home), /anthropic\.headers\.x-org/);
});

test("a provider whose host no grant binds refuses, naming provider and host", () => {
  const { home } = fixture();
  assert.throws(() => render(home, [GRANTS[0]]), /provider 'greenpt' \(host api\.greenpt\.invalid\) has no credential-proxy grant/);
  assert.deepEqual(cockpitEntries(home), []);
});

test("an advisor.json model absent from models.json refuses, naming the field", () => {
  const { home } = fixture({ advisor: { ...ADVISOR, advisorFallbackModel: "greenpt/not-there" } });
  assert.throws(() => render(home), /advisorFallbackModel names 'greenpt\/not-there'/);
  assert.deepEqual(cockpitEntries(home), []);
});

test("a new known provider appears in the next render", () => {
  const { home, out } = fixture({ providers: { anthropic: ANTHROPIC }, advisor: { advisor: "anthropic/claude-opus-5-5" } });
  render(home);
  writeFileSync(join(home, ".pi", "agent", "models.json"), JSON.stringify({ providers: { anthropic: ANTHROPIC, greenpt: GREENPT } }));
  render(home);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(out, "models.json"), "utf8")).providers), ["anthropic", "greenpt"]);
});

test("a refused re-render leaves the previous files untouched; a good one overwrites them fully", () => {
  const { home, out } = fixture();
  render(home);
  const before = readFileSync(join(out, "models.json"), "utf8");
  writeFileSync(join(home, ".pi", "agent", "models.json"), JSON.stringify({ providers: { anthropic: { ...ANTHROPIC, apiKey: FAKE_KEY } } }));
  assert.throws(() => render(home));
  assert.equal(readFileSync(join(out, "models.json"), "utf8"), before);
  writeFileSync(join(home, ".pi", "agent", "models.json"), JSON.stringify({ providers: { anthropic: ANTHROPIC } }));
  writeFileSync(join(home, ".pi", "agent", "advisor.json"), JSON.stringify({ advisor: "anthropic/claude-opus-5-5" }));
  render(home);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(out, "models.json"), "utf8")).providers), ["anthropic"]);
  assert.equal(readFileSync(join(out, "advisor.json"), "utf8"), JSON.stringify({ advisor: "anthropic/claude-opus-5-5" }));
  assert.deepEqual(cockpitEntries(home), ["pi-agent"]);
});

test("a render whose script fails part-way leaves no staging directory", () => {
  const { home } = fixture();
  assert.throws(() => renderPiAgent({ home, vitoRoot: ROOT, grants: GRANTS, run: () => ({ status: 3, stderr: "boom" }) }), /boom/);
  assert.deepEqual(cockpitEntries(home), []);
});

test("without a host models.json nothing is rendered and a notice says so", () => {
  const home = mkdtempSync(join(tmpdir(), "models-render-"));
  const notes = [];
  renderPiAgent({ home, vitoRoot: ROOT, grants: GRANTS, notify: (m) => notes.push(m) });
  assert.equal(notes.length, 1);
  assert.ok(!existsSync(join(home, ".cezar")));
});

test("modelsrender.sh run without arguments prints its usage and exits 2", () => {
  const res = spawnSync("bash", [join(ROOT, "bin", "lib", "modelsrender.sh")], { encoding: "utf8" });
  assert.equal(res.status, 2);
  assert.match(res.stderr, /usage: modelsrender\.sh/);
});

test("the advisor and subagent extensions and the user's agent definitions are staged, and a later start replaces them", () => {
  const { home, out } = fixture();
  mkdirSync(join(home, ".pi", "agent", "agents"));
  writeFileSync(join(home, ".pi", "agent", "agents", "work-ticket-worker.md"), "one");
  render(home);
  assert.ok(existsSync(join(out, "extensions", "advisor", "index.ts")));
  assert.ok(existsSync(join(out, "extensions", "subagent", "index.ts")));
  assert.equal(readFileSync(join(out, "agents", "work-ticket-worker.md"), "utf8"), "one");
  assert.ok(existsSync(join(out, "agents", "researcher.md")));
  writeFileSync(join(home, ".pi", "agent", "agents", "work-ticket-worker.md"), "two");
  writeFileSync(join(home, ".pi", "agent", "agents", "researcher.md"), "---\nname: researcher\ndescription: host\n---\nhost researcher\n");
  render(home);
  assert.equal(readFileSync(join(out, "agents", "work-ticket-worker.md"), "utf8"), "two");
  assert.match(readFileSync(join(out, "agents", "researcher.md"), "utf8"), /host researcher/);
  rmSync(join(home, ".pi", "agent", "agents", "researcher.md"));
  render(home);
  assert.match(readFileSync(join(out, "agents", "researcher.md"), "utf8"), /Investigate a question/);
  assert.deepEqual(cockpitEntries(home), ["pi-agent"]);
});

test("no agents folder on the host still stages the tracked researcher fallback", () => {
  const { home, out } = fixture();
  render(home);
  const definition = readFileSync(join(out, "agents", "researcher.md"), "utf8");
  assert.match(definition, /^---\nname: researcher\n/);
  assert.match(definition, /description: /);
});
