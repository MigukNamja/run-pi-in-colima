import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { renderPiAgent } from "../../src/cezarlaunch/cezarlaunch-models.mjs";
import { createArgs } from "../../src/cezarlaunch/cezarlaunch-args.mjs";
import { requireBraveGrant, webSearchConfig } from "../../src/cezarlaunch/cezarlaunch-web.mjs";
import { WEB_ACCESS_ENTRY } from "../../src/cezarlaunch/cezarlaunch-shared.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..", "..");
const BRAVE = { name: "BRAVE_API_KEY", hosts: ["api.search.brave.com"], header: "x-subscription-token" };
const ANTHROPIC = { baseUrl: "https://api.anthropic.com", api: "anthropic-messages", apiKey: "${ANTHROPIC_API_KEY}", models: [{ id: "m" }] };
const ANTHROPIC_GRANT = { name: "ANTHROPIC_API_KEY", hosts: ["api.anthropic.com"] };

function home({ models = true } = {}) {
  const h = mkdtempSync(join(tmpdir(), "web-render-"));
  mkdirSync(join(h, ".pi", "agent"), { recursive: true });
  if (models) writeFileSync(join(h, ".pi", "agent", "models.json"), JSON.stringify({ providers: { anthropic: ANTHROPIC } }));
  return { h, out: join(h, ".cezar", "cockpit", "pi-agent") };
}

const render = (h, web, grants = [ANTHROPIC_GRANT, BRAVE]) => renderPiAgent({ home: h, vitoRoot: ROOT, grants, web });
const base = { name: "n", tag: "t", network: "net", proxyEnv: {}, caMount: "/ca:/ca:ro", dataMounts: [] };

test("--web renders a search-only brave config and the extension shim, read-only", () => {
  const { h, out } = home();
  render(h, true);
  const cfg = JSON.parse(readFileSync(join(out, "web-search.json"), "utf8"));
  assert.deepEqual(cfg, webSearchConfig());
  assert.equal(cfg.provider, "brave");
  assert.equal(cfg.ssrf.trustEnvProxy, true);
  assert.equal(cfg.tools.fetchContent.enabled, false);
  assert.equal(cfg.toolActivation, "eager");
  assert.equal(readFileSync(join(out, "extensions", "pi-web-access.js"), "utf8"), `export { default } from ${JSON.stringify(WEB_ACCESS_ENTRY)};\n`);
  assert.equal(statSync(join(out, "web-search.json")).mode & 0o222, 0);
});

test("with a search route the config drops the strict provider and routes brave-then-searxng", () => {
  const { h, out } = home();
  renderPiAgent({ home: h, vitoRoot: ROOT, grants: [ANTHROPIC_GRANT, BRAVE], web: true, search: "host.docker.internal:8888" });
  const cfg = JSON.parse(readFileSync(join(out, "web-search.json"), "utf8"));
  assert.deepEqual(cfg, webSearchConfig({ search: "host.docker.internal:8888" }));
  assert.equal(cfg.provider, undefined);
  assert.deepEqual(cfg.webSearch.allowedProviders, ["brave", "searxng"]);
  assert.deepEqual(cfg.webSearch.searchRouting.providers, ["brave", "searxng"]);
  assert.ok(cfg.webSearch.searchRouting.fallbackOn.includes("quota"));
  assert.equal(cfg.searxngBaseUrl, "http://127.0.0.1:8011");
  assert.equal(cfg.braveApiKey, "placeholder");
});

test("webSearchConfig keeps the strict brave shape without a route and the chain with one", () => {
  const bare = webSearchConfig();
  assert.equal(bare.provider, "brave");
  assert.deepEqual(bare.webSearch.allowedProviders, ["brave"]);
  assert.equal(bare.searxngBaseUrl, undefined);
  const routed = webSearchConfig({ search: "host.docker.internal:8888" });
  assert.equal(routed.provider, undefined);
  assert.deepEqual(routed.webSearch.allowedProviders, ["brave", "searxng"]);
});

test("the rendered config holds the placeholder and no real key", () => {
  const { h, out } = home();
  render(h, true, [ANTHROPIC_GRANT, { ...BRAVE, value: "real-brave-secret" }]);
  assert.equal(JSON.parse(readFileSync(join(out, "web-search.json"), "utf8")).braveApiKey, "placeholder");
  assert.ok(!readFileSync(join(out, "web-search.json"), "utf8").includes("real-brave-secret"));
});

test("without --web nothing web is rendered and a previous --web render is removed", () => {
  const { h, out } = home();
  render(h, true);
  render(h, false);
  assert.ok(!existsSync(join(out, "web-search.json")));
  assert.ok(!existsSync(join(out, "extensions", "pi-web-access.js")));
  assert.ok(existsSync(join(out, "extensions", "only-my-models.js")));
});

test("--web without models.json still renders the web files", () => {
  const { h, out } = home({ models: false });
  render(h, true);
  assert.ok(existsSync(join(out, "web-search.json")));
  render(h, false);
  assert.ok(!existsSync(join(out, "web-search.json")));
});

test("--web without a Brave grant, or with one bound elsewhere, refuses and renders nothing", () => {
  const { h } = home();
  assert.throws(() => render(h, true, [ANTHROPIC_GRANT]), /--web needs the BRAVE_API_KEY grant.*--grant BRAVE_API_KEY/);
  assert.throws(() => render(h, true, [ANTHROPIC_GRANT, { ...BRAVE, hosts: ["example.com"] }]), /not bound to api\.search\.brave\.com/);
  assert.ok(!existsSync(join(h, ".cezar")));
  assert.throws(() => requireBraveGrant({}), /BRAVE_API_KEY/);
});

test("create args: web admits the search tools and adds no key env; without web they are unchanged", () => {
  const off = createArgs(base);
  const on = createArgs({ ...base, web: true });
  assert.ok(off.includes("CEZ_PI_EXTRA_TOOLS=ask_advisor,record_advisor_outcome,subagent,codemode"));
  assert.ok(on.includes("CEZ_PI_EXTRA_TOOLS=ask_advisor,record_advisor_outcome,subagent,codemode,web_search,source_check,get_search_content"));
  assert.deepEqual(createArgs({ ...base, web: false }), off);
  assert.ok(!on.some((a) => /KEY|TOKEN|brave/i.test(a)));
  assert.ok(!on.join(" ").includes("fetch_content"));
});
