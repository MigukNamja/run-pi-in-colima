import { spawn, spawnSync } from "node:child_process";
import { boundedSpawnSync, freshContainerName, reaperOk } from "./probe.mjs";
import { denyPlan } from "./denyplan.mjs";
import { bannerLine } from "./lines.mjs";
import { droppedKeysLine } from "./containerenv.mjs";
import { wrapArgv } from "./wrap.mjs";
import { CANARY_STEP, canaryCleanup, canaryRefusalLine, runCanary } from "./canary.mjs";

export function planJson(plan) {
  return JSON.stringify({ ...plan, probe: { ...plan.probe } });
}

function parsePlanJson(text) {
  try {
    const plan = JSON.parse(text);
    if (plan && typeof plan.mode === "string") return plan;
    return null;
  } catch {
    return null;
  }
}

function execCanaryStop(plan, argv, deps) {
  if (plan.mode !== "docker") return;
  const runner = argv[0] === process.execPath ? "node" : argv[0];
  const said = runCanary(plan, process.env, runner, deps);
  if (!said) return;
  process.stderr.write(`== ${CANARY_STEP}\n   ${canaryRefusalLine(said)}\n`);
  canaryCleanup(plan, deps);
  process.exit(3);
}

function execPlanArgv(argv) {
  let plan;
  if (argv[0] === "--plan") {
    plan = parsePlanJson(argv[1]);
    if (!plan || (plan.mode !== "unshare" && plan.mode !== "docker")) {
      process.stderr.write(`egress-deny: exec --plan requires a wrapping plan (unshare or docker), got ${argv[1] ?? "nothing"}\n`);
      process.exit(2);
    }
    argv = argv.slice(2);
  } else {
    plan = denyPlan();
  }
  if (argv[0] !== "--" || argv.length < 2) {
    process.stderr.write(`egress-deny: usage: egress-deny.mjs exec [--plan <json>] -- <command> [args...]\n`);
    process.exit(2);
  }
  return { plan, argv: argv.slice(1) };
}

function execRelay(child) {
  const relay = (signal) => {
    try {
      process.kill(-child.pid, signal);
    } catch {
      try {
        child.kill(signal);
      } catch {}
    }
  };
  process.on("SIGTERM", () => relay("SIGTERM"));
  process.on("SIGINT", () => relay("SIGINT"));
}

function execChildExit(deps, plan, usesDocker) {
  return (code, signal) => {
    if (usesDocker) {
      boundedSpawnSync(deps, ["docker", "rm", "-f", plan.containerName], { timeoutMs: 5000 });
    }
    process.exit(signal ? 1 : (code ?? 1));
  };
}

function execChildError(e) {
  process.stderr.write(`egress-deny: cannot spawn the denied command: ${e.message}\n`);
  process.exit(1);
}

function execMain(argv) {
  const deps = { spawnSync };
  const parsed = execPlanArgv(argv);
  const plan = parsed.plan;
  argv = parsed.argv;
  if (plan.mode === "docker") plan.containerName = freshContainerName();
  const usesDocker = plan.mode === "docker";
  if (usesDocker) reaperOk(deps);
  process.stderr.write(`${bannerLine(plan)}\n`);
  const dropped = droppedKeysLine(plan);
  if (dropped) process.stderr.write(`${dropped}\n`);
  execCanaryStop(plan, argv, deps);
  const wrapped = wrapArgv(argv, plan, process.env);
  const child = spawn(wrapped[0], wrapped.slice(1), { stdio: "inherit", detached: true });
  execRelay(child);
  child.on("exit", execChildExit(deps, plan, usesDocker));
  child.on("error", execChildError);
}

function planMain(json) {
  const plan = denyPlan();
  process.stdout.write(`${json ? planJson(plan) : bannerLine(plan)}\n`);
  if (json) {
    process.stderr.write(`${bannerLine(plan)}\n`);
  }
}

export function cliMain(argv) {
  const command = argv[0];
  if (command === "plan") {
    planMain(argv.includes("--json"));
  } else if (command === "exec") {
    execMain(argv.slice(1));
  } else if (command === "runpath") {
    import("./runpath.mjs").then(({ runRunpath }) => {
      const rootAt = argv.indexOf("--root");
      const root = rootAt > 0 ? argv[rootAt + 1] : process.cwd();
      process.exit(runRunpath({ root, strict: argv.includes("--strict") }));
    });
  } else {
    process.stderr.write(`egress-deny: usage: egress-deny.mjs plan [--json] | runpath [--strict] [--root <dir>] | exec [--plan <json>] -- <command> [args...]\n`);
    process.exit(2);
  }
}
