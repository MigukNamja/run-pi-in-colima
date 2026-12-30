import assert from "node:assert/strict";
import * as nodeFs from "node:fs";
import { spawnSync } from "node:child_process";
import { join, sep } from "node:path";
import { PLACEHOLDER } from "./cezarlaunch-piauth.mjs";
import { CezarLaunchError } from "./cezarlaunch-shared.mjs";
import { copyTree } from "./cezarlaunch-copytree.mjs";
import { applyWeb, requireBraveGrant } from "./cezarlaunch-web.mjs";

export const RENDER_SCRIPT = ["bin", "lib", "modelsrender.sh"];
export const EXTENSION_SOURCE = [".sandcastle", ".pi", "extensions", "only-my-models.js"];
export const RENDERED = ["models.json", "advisor.json", join("extensions", "only-my-models.js")];
export const EXTENSION_DIRS = ["advisor", "subagent"];
export const STAGED_DIRS = [...EXTENSION_DIRS.map((d) => join("extensions", d)), "agents"];
const REPO_AGENT_SOURCE = ["vito", "cezar-launch", "agents"];
const ADVISOR_KEYS = ["advisor", "executor", "advisorFallbackModel"];
const LEVEL_TAIL = /:(off|minimal|low|medium|high|xhigh|max)$/;
export const SPLASH_COCKPIT_BASE_URL = "http://127.0.0.1:8010/v1";

export const bashRun = (args) => {
  assert(Array.isArray(args), `bashRun runs ${JSON.stringify(args)} under /bin/bash, and every caller hands it the argument list it built for that script`);
  const r = spawnSync("/bin/bash", args, { encoding: "utf8" });
  assert(typeof r.status === "number", `bashRun got the status ${JSON.stringify(r.status)} back, and stageAll refuses the render on any exit that is not zero`);
  return r;
};

export function providerHost(provider) {
  assert(provider === undefined || typeof provider === "object", `providerHost reads the baseUrl out of ${typeof provider}, and requireGrantedHosts hands it one provider object out of models.json`);
  const baseUrl = provider?.baseUrl;
  assert(baseUrl === undefined || typeof baseUrl === "string", `providerHost was given the base url ${JSON.stringify(baseUrl)}, and a url that is not text would be reported as no host at all`);
  try { return new URL(baseUrl).hostname; } catch { return null; }
}

export function requireGrantedHosts({ providers, grants, skip = [] }) {
  assert(typeof providers === "object", `requireGrantedHosts checks ${Object.keys(providers ?? {}).length} providers against the grants, and the caller hands it the rendered models.json`);
  assert(Array.isArray(grants), `requireGrantedHosts collects the hosts out of ${JSON.stringify(grants)}, and stageAll hands it the grants the CLI resolved`);
  assert(Array.isArray(skip), `requireGrantedHosts skips ${JSON.stringify(skip)} providers whose route grants are checked by the proxy`);
  const bound = new Set(grants.flatMap((g) => g.hosts ?? []));
  for (const [name, p] of Object.entries(providers)) {
    if (skip.includes(name)) continue;
    const host = providerHost(p);
    if (host && !bound.has(host)) {
      throw new CezarLaunchError(`provider '${name}' (host ${host}) has no credential-proxy grant: bind a Cezar secret to ${host} and pass --grant <secret>, or remove '${name}' from ~/.pi/agent/models.json`);
    }
  }
}

function offersModel(providers, bare) {
  assert(typeof bare === "string", `offersModel looks for ${JSON.stringify(bare)} among the providers, and requireAdvisorModels strips the reasoning level off the advisor's reference first`);
  const slash = bare.indexOf("/");
  if (slash < 0) return false;
  const models = providers[bare.slice(0, slash)]?.models ?? [];
  assert(Array.isArray(models), `offersModel looked for ${JSON.stringify(bare.slice(slash + 1))} among ${JSON.stringify(models)}, and a provider whose models is not a list would be reported as not offering the advisor's model`);
  return models.some((m) => m.id === bare.slice(slash + 1));
}

export function requireAdvisorModels({ advisor, providers }) {
  assert(typeof providers === "object", `requireAdvisorModels checks the advisor's references against ${typeof providers}, and stageAll hands it the providers the render produced`);
  assert(typeof advisor === "object", `requireAdvisorModels reads ${typeof advisor} for its advisor fields, and stageAll hands it the advisor.json it found beside models.json`);
  for (const field of ADVISOR_KEYS) {
    const ref = advisor[field];
    if (typeof ref !== "string" || ref === "") continue;
    const bare = ref.replace(LEVEL_TAIL, "");
    if (!offersModel(providers, bare)) {
      throw new CezarLaunchError(`advisor.json ${field} names '${ref}', which models.json does not offer: add it to ~/.pi/agent/models.json or change ${field}`);
    }
  }
}

function readJson(fs, file, label) {
  assert(typeof file === "string", `readJson reads ${JSON.stringify(file)}, and stageAll hands it a path inside the source or the staging directory`);
  assert(typeof label === "string", `readJson reports ${typeof label} when it cannot be parsed, and stageAll names the file in the error the user reads`);
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (err) { throw new CezarLaunchError(`cannot read ${label} (${file}): ${err.message}`); }
}

function applySplashRoute({ fs, stage, providers, splash }) {
  if (!splash) return;
  assert(typeof fs?.writeFileSync === "function", `applySplashRoute writes the staged models through ${typeof fs?.writeFileSync}, and a missing writer would leave the rendered provider at its host URL`);
  assert(typeof stage === "string" && stage.length > 0, `applySplashRoute stages at ${JSON.stringify(stage)}, and an empty path would write models.json outside the staging directory`);
  assert(providers && typeof providers === "object", `applySplashRoute rewrites the ${typeof providers} providers object, and a missing map would hide the missing splash provider`);
  const provider = providers["splash-m5nano"];
  if (!provider) throw new CezarLaunchError(`the splash route is enabled but models.json has no splash-m5nano provider`);
  provider.baseUrl = SPLASH_COCKPIT_BASE_URL;
  assert.equal(provider.baseUrl, SPLASH_COCKPIT_BASE_URL, `applySplashRoute left the splash provider at ${provider.baseUrl}, and the cockpit forwarder expects ${SPLASH_COCKPIT_BASE_URL}`);
  fs.writeFileSync(join(stage, "models.json"), `${JSON.stringify({ providers }, null, 2)}\n`);
}

function stageAll({ fs, run, vitoRoot, srcDir, stage, grants, splash }) {
  assert(typeof run === "function", `stageAll renders through ${typeof run}, and renderPiAgent hands it the runner that starts the render script`);
  assert(Array.isArray(grants), `stageAll checks the rendered providers against ${JSON.stringify(grants)}, and renderPiAgent hands it the grants the CLI resolved`);
  const res = run([join(vitoRoot, ...RENDER_SCRIPT), join(srcDir, "models.json"), join(stage, "models.json"), PLACEHOLDER]);
  if (res.status !== 0) throw new CezarLaunchError(`models.json render refused (exit ${res.status}):\n${String(res.stderr ?? "").trim()}`);
  const { providers } = readJson(fs, join(stage, "models.json"), "rendered models.json");
  requireGrantedHosts({ providers, grants, skip: splash ? ["splash-m5nano"] : [] });
  applySplashRoute({ fs, stage, providers, splash });
  const advisorSrc = join(srcDir, "advisor.json");
  if (fs.existsSync(advisorSrc)) {
    const advisor = readJson(fs, advisorSrc, "advisor.json");
    requireAdvisorModels({ advisor, providers });
    fs.copyFileSync(advisorSrc, join(stage, "advisor.json"));
  }
  const ext = join(vitoRoot, ...EXTENSION_SOURCE);
  if (!fs.existsSync(ext)) throw new CezarLaunchError(`the only-my-models extension is missing at ${ext}`);
  fs.mkdirSync(join(stage, "extensions"));
  fs.copyFileSync(ext, join(stage, "extensions", "only-my-models.js"));
  for (const d of EXTENSION_DIRS) {
    const from = join(vitoRoot, ".sandcastle", ".pi", "extensions", d);
    if (!fs.existsSync(from)) throw new CezarLaunchError(`the ${d} extension is missing at ${from}`);
    copyTree(from, join(stage, "extensions", d));
  }
  const repoAgents = join(vitoRoot, ...REPO_AGENT_SOURCE);
  if (fs.existsSync(repoAgents)) copyTree(repoAgents, join(stage, "agents"));
  if (fs.existsSync(join(srcDir, "agents"))) copyTree(join(srcDir, "agents"), join(stage, "agents"));
}

export function renderPiAgent({ home, vitoRoot, grants = [], web = false, splash = null, search = null, fs = nodeFs, run = bashRun, notify = () => {} }) {
  assert(Array.isArray(grants), `renderPiAgent stages the pi agent for ${JSON.stringify(grants)}, and the CLI hands it the grants it collected from --grant`);
  assert(typeof run === "function", `renderPiAgent renders models.json through ${typeof run}, and the caller hands it the runner that starts the render script`);
  assert(typeof notify === "function", `renderPiAgent reports ${typeof notify} when there is no models.json to render, and the CLI hands it the writer that puts the note on stderr`);
  const srcDir = join(home, ".pi", "agent");
  const cockpit = join(home, ".cezar", "cockpit");
  const dest = join(cockpit, "pi-agent");
  const at = (f) => {
    assert(typeof f === "string", `at resolves ${typeof f} under the staged pi-agent directory, and every caller hands it a file name from the render or stage lists`);
    const staged = join(dest, f);
    assert(staged.startsWith(`${dest}${sep}`), `at answered ${JSON.stringify(staged)}, and a staged path outside the pi-agent directory would let a list entry rewrite the cockpit`);
    return staged;
  };
  if (web) requireBraveGrant({ grants });
  if (!fs.existsSync(join(srcDir, "models.json"))) {
    for (const f of [...RENDERED, ...STAGED_DIRS]) fs.rmSync(at(f), { force: true, recursive: true });
    applyWeb({ web, search, dest, fs });
    return notify(`no ${join(srcDir, "models.json")}: the cockpit's pi keeps its built-in model list`);
  }
  fs.mkdirSync(cockpit, { recursive: true, mode: 0o700 });
  const stage = fs.mkdtempSync(join(cockpit, ".pi-agent-stage-"));
  try {
    stageAll({ fs, run, vitoRoot, srcDir, stage, grants, splash });
    fs.mkdirSync(at("extensions"), { recursive: true, mode: 0o700 });
    fs.rmSync(at("advisor.json"), { force: true });
    for (const f of STAGED_DIRS) fs.rmSync(at(f), { force: true, recursive: true });
    for (const f of [...RENDERED, ...STAGED_DIRS]) if (fs.existsSync(join(stage, f))) fs.renameSync(join(stage, f), at(f));
    for (const f of RENDERED) if (fs.existsSync(at(f))) fs.chmodSync(at(f), 0o444);
    applyWeb({ web, search, dest, fs });
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}
