import * as nodeFs from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { PLACEHOLDER } from "./cezarlaunch-piauth.mjs";
import { CezarLaunchError } from "./cezarlaunch-shared.mjs";
import { copyTree } from "./cezarlaunch-copytree.mjs";
import { clearWeb, writeWeb, requireBraveGrant } from "./cezarlaunch-web.mjs";

export const RENDER_SCRIPT = ["bin", "lib", "modelsrender.sh"];
export const EXTENSION_SOURCE = [".sandcastle", ".pi", "extensions", "only-my-models.js"];
export const RENDERED = ["models.json", "advisor.json", join("extensions", "only-my-models.js")];
export const EXTENSION_DIRS = ["advisor", "subagent"];
export const STAGED_DIRS = [...EXTENSION_DIRS.map((d) => join("extensions", d)), "agents"];
const ADVISOR_KEYS = ["advisor", "executor", "advisorFallbackModel"];
const LEVEL_TAIL = /:(off|minimal|low|medium|high|xhigh|max)$/;

export const bashRun = (args) => spawnSync("/bin/bash", args, { encoding: "utf8" });

export function providerHost(provider) {
  try { return new URL(provider.baseUrl).hostname; } catch { return null; }
}

export function requireGrantedHosts({ providers, grants }) {
  const bound = new Set(grants.flatMap((g) => g.hosts ?? []));
  for (const [name, p] of Object.entries(providers)) {
    const host = providerHost(p);
    if (host && !bound.has(host)) {
      throw new CezarLaunchError(`provider '${name}' (host ${host}) has no credential-proxy grant: bind a Cezar secret to ${host} and pass --grant <secret>, or remove '${name}' from ~/.pi/agent/models.json`);
    }
  }
}

export function requireAdvisorModels({ advisor, providers }) {
  for (const field of ADVISOR_KEYS) {
    const ref = advisor[field];
    if (typeof ref !== "string" || ref === "") continue;
    const bare = ref.replace(LEVEL_TAIL, "");
    const slash = bare.indexOf("/");
    const ids = (providers[bare.slice(0, slash)]?.models ?? []).map((m) => m.id);
    if (slash < 0 || !ids.includes(bare.slice(slash + 1))) {
      throw new CezarLaunchError(`advisor.json ${field} names '${ref}', which models.json does not offer: add it to ~/.pi/agent/models.json or change ${field}`);
    }
  }
}

function readJson(fs, file, label) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (err) { throw new CezarLaunchError(`cannot read ${label} (${file}): ${err.message}`); }
}

function stageAll({ fs, run, vitoRoot, srcDir, stage, grants }) {
  const res = run([join(vitoRoot, ...RENDER_SCRIPT), join(srcDir, "models.json"), join(stage, "models.json"), PLACEHOLDER]);
  if (res.status !== 0) throw new CezarLaunchError(`models.json render refused (exit ${res.status}):\n${String(res.stderr ?? "").trim()}`);
  const { providers } = readJson(fs, join(stage, "models.json"), "rendered models.json");
  requireGrantedHosts({ providers, grants });
  if (fs.existsSync(join(srcDir, "advisor.json"))) {
    const advisor = readJson(fs, join(srcDir, "advisor.json"), "advisor.json");
    requireAdvisorModels({ advisor, providers });
    fs.copyFileSync(join(srcDir, "advisor.json"), join(stage, "advisor.json"));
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
  if (fs.existsSync(join(srcDir, "agents"))) copyTree(join(srcDir, "agents"), join(stage, "agents"));
}

export function renderPiAgent({ home, vitoRoot, grants = [], web = false, fs = nodeFs, run = bashRun, notice = () => {} }) {
  const srcDir = join(home, ".pi", "agent");
  const cockpit = join(home, ".cezar", "cockpit");
  const dest = join(cockpit, "pi-agent");
  if (web) requireBraveGrant({ grants });
  if (!fs.existsSync(join(srcDir, "models.json"))) {
    for (const f of [...RENDERED, ...STAGED_DIRS]) fs.rmSync(join(dest, f), { force: true, recursive: true });
    if (web) { fs.mkdirSync(dest, { recursive: true, mode: 0o700 }); writeWeb({ dest, fs }); } else clearWeb({ dest, fs });
    return notice(`no ${join(srcDir, "models.json")}: the cockpit's pi keeps its built-in model list`);
  }
  fs.mkdirSync(cockpit, { recursive: true, mode: 0o700 });
  const stage = fs.mkdtempSync(join(cockpit, ".pi-agent-stage-"));
  try {
    stageAll({ fs, run, vitoRoot, srcDir, stage, grants });
    fs.mkdirSync(join(dest, "extensions"), { recursive: true, mode: 0o700 });
    fs.rmSync(join(dest, "advisor.json"), { force: true });
    for (const f of STAGED_DIRS) fs.rmSync(join(dest, f), { force: true, recursive: true });
    for (const f of [...RENDERED, ...STAGED_DIRS]) if (fs.existsSync(join(stage, f))) fs.renameSync(join(stage, f), join(dest, f));
    for (const f of RENDERED) if (fs.existsSync(join(dest, f))) fs.chmodSync(join(dest, f), 0o444);
    if (web) writeWeb({ dest, fs }); else clearWeb({ dest, fs });
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}
