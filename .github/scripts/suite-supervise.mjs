import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { join } from "node:path";

export const MANIFEST_ENV = "SUITE_SUPERVISOR_MANIFEST";
export const UNSUPERVISED_ENV = "SUITE_UNSUPERVISED";
export const SUPERVISOR_REFUSED = 3;
const SCRIPTS = join(import.meta.dirname, "..", "..", "scripts");
const SUPERVISOR = join(SCRIPTS, "suite-supervisor.py");
export const BASELINE = join(SCRIPTS, "suite-orphan-baseline.txt");

export const isSupervised = (env = process.env) => Boolean(env[MANIFEST_ENV]);

export const optedOut = (env = process.env) => env[UNSUPERVISED_ENV] === "1";

export const withoutSupervisor = (env) => {
  const out = { ...env };
  delete out[MANIFEST_ENV];
  delete out.SUITE_SUPERVISOR_PID;
  return out;
};

export const register = (dir, env = process.env) => {
  if (dir) appendFileSync(env[MANIFEST_ENV], `${dir}\n`);
};

export const refusalLine = (why) =>
  `test-parallel: refusing to run the suite without a process supervisor (${why}); set ${UNSUPERVISED_ENV}=1 to run it labelled unsupervised`;

export const unsupervisedLine = () => `test-parallel: UNSUPERVISED run (${UNSUPERVISED_ENV}=1) — orphaned processes are neither joined nor reported, the tmp is reaped by the runner`;

export const superviseOrContinue = (argv, env = process.env) => {
  if (isSupervised(env)) return Promise.resolve(null);
  if (optedOut(env)) {
    process.stderr.write(`${unsupervisedLine()}\n`);
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const child = spawn("python3", [SUPERVISOR, process.execPath, ...argv], { stdio: "inherit", env: { ...withoutSupervisor(env), SUITE_ORPHAN_BASELINE: BASELINE } });
    const relay = (sig) => () => child.kill(sig);
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, relay(sig));
    child.on("error", (e) => {
      process.stderr.write(`${refusalLine(`python3: ${e.code ?? e.message}`)}\n`);
      resolve(SUPERVISOR_REFUSED);
    });
    child.on("close", (code, sig) => resolve(code ?? (sig ? 128 + 9 : 1)));
  });
};
