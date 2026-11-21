import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { denyPlan, planJson } from "./denyplan.mjs";
import { unavailableLine } from "./lines.mjs";

export const RUNPATH_STEP = "runpath";
const HERE = fileURLToPath(new URL(".", import.meta.url));
const SCRIPTS = resolve(HERE, "..");
export const ALLOWLIST_PATH = join(SCRIPTS, "runpath-egress-allowlist.json");
const STEP_BOUND_MS = 120000;

export function loadAllowlist(path = ALLOWLIST_PATH) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function runPathSteps(allow, depsDir = "/opt/afk-deps") {
  return [
    { id: "preflight", hostSide: true, needs: "docker", argv: ["bash", "bin/afk.sh", "--preflight"] },
    { id: "sandbox-setup", argv: ["bash", "afk-run/src/sandbox-setup.sh", "--deps-dir", depsDir, "/tmp/afk-runpath-setup-status.txt"] },
  ];
}

export function stageProbeDeps(root) {
  const dir = join(root, "tmp", "afk-runpath-deps");
  mkdirSync(join(dir, "node_modules"), { recursive: true });
  const sha = createHash("sha256").update(readFileSync(join(root, "package-lock.json"))).digest("hex");
  writeFileSync(join(dir, "lockfile-sha256"), `${sha}\n`);
  return dir;
}

export function runpathRefusalLine(plan, verb = "FAIL") {
  if (plan.mode === "optout") return `${verb} ${RUNPATH_STEP} — the egress deny is disarmed (RPI_TEST_EGRESS=1): the run path cannot be proved offline — unset it`;
  return `${verb} ${RUNPATH_STEP} — no kernel deny rung is available, so the run path cannot be proved offline: ${unavailableLine(plan).replace(/ — the test phase.*$/, "")} — install unshare (util-linux + iproute2) or docker with the repo's image\n${RUNPATH_STEP}: no deny rung in this environment (needs unshare or docker); the landing gate on the host runs it`;
}

export function hasRung(plan) {
  return plan.mode === "unshare" || plan.mode === "docker" || plan.mode === "marker";
}

function stepArgv(plan, step) {
  if (plan.mode === "marker" || (plan.mode === "docker" && step.hostSide)) return step.argv;
  return [process.execPath, join(SCRIPTS, "egress-deny.mjs"), "exec", "--plan", planJson(plan), "--", ...step.argv];
}

function runStep({ root, plan, step, out, deps }) {
  const argv = stepArgv(plan, step);
  const r = deps.spawnSync(argv[0], argv.slice(1), { cwd: root, encoding: "utf8", timeout: STEP_BOUND_MS, env: process.env });
  if (r.status === 0 && !r.error) {
    out.write(`   ok ${step.id} under ${plan.mode}\n`);
    return true;
  }
  const said = String(r.stderr ?? "").trim().split("\n").slice(-8).join("\n   ");
  out.write(`FAIL ${RUNPATH_STEP}: ${step.id} did not succeed with the network cut (exit ${r.status ?? r.error?.code ?? "signal"}) — a download or dial on the run path:\n   ${said}\n`);
  return false;
}

function hasTool(name, env = process.env) {
  return String(env.PATH ?? "").split(":").some((d) => d && existsSync(join(d, name)));
}

export function runRunpath({ root, plan = denyPlan(), allow = loadAllowlist(), strict = false, out = process.stderr, deps = { spawnSync } }) {
  if (!hasRung(plan)) {
    out.write(`${runpathRefusalLine(plan, strict ? "FAIL" : "SKIP")}\n`);
    return strict ? 4 : 3;
  }
  for (const e of allow.exceptions) {
    out.write(`   exception ${e.id}: ${e.reason} — removed by: ${e.removedBy}\n`);
  }
  for (const step of runPathSteps(allow, stageProbeDeps(root))) {
    if (step.needs && !(deps.hasTool ?? hasTool)(step.needs)) {
      out.write(`   skip ${step.id}: ${step.needs} CLI absent on this host, the launch preflight has nothing to probe\n`);
      continue;
    }
    if (!runStep({ root, plan, step, out, deps })) return 1;
  }
  return 0;
}
