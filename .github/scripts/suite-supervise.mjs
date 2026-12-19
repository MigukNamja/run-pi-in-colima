import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { join } from "node:path";

export const MANIFEST_ENV = "SUITE_SUPERVISOR_MANIFEST";
export const SUPERVISOR_KEYS = [MANIFEST_ENV, "SUITE_SUPERVISOR_PID"];
export const UNSUPERVISED_ENV = "SUITE_UNSUPERVISED";
export const SUPERVISOR_REFUSED = 3;
const SCRIPTS = join(import.meta.dirname, "..", "..", "scripts");
const SUPERVISOR = join(SCRIPTS, "suite-supervisor.py");
export const BASELINE = join(SCRIPTS, "suite-orphan-baseline.txt");

export const isSupervised = (env = process.env) => {
  assert(env !== null && typeof env === "object", `isSupervised reads ${typeof env} as its env; callers pass process.env or withoutSupervisor's copy, both plain objects, and indexing a non-object would throw before the runner knows whether it is supervised`);
  const manifest = env[MANIFEST_ENV];
  assert(manifest === undefined || typeof manifest === "string", `${MANIFEST_ENV} is ${JSON.stringify(manifest)}; the supervisor exports it as a manifest file path, and a value that is not one or absent would pass this gate and then break register's append`);
  return Boolean(manifest);
};

export const optedOut = (env = process.env) => {
  assert(env !== null && typeof env === "object", `optedOut reads ${typeof env} as its env; callers pass process.env or withoutSupervisor's copy, both plain objects, and indexing a non-object would throw before the runner reads the opt-out flag`);
  const flag = env[UNSUPERVISED_ENV];
  assert(flag === undefined || typeof flag === "string", `${UNSUPERVISED_ENV} is ${JSON.stringify(flag)}; optedOut compares it to the string "1", and the environment carries strings, so a value of another type could never match even when the operator meant to opt out`);
  return flag === "1";
};

export const withoutSupervisor = (env) => {
  assert(env !== null && typeof env === "object", `withoutSupervisor copies ${typeof env} to strip the supervisor's keys before a shard spawns; test-parallel passes process.env, and a non-object would spread into an empty env and the shard would start blind`);
  const out = { ...env };
  for (const key of SUPERVISOR_KEYS) delete out[key];
  assert(!(MANIFEST_ENV in out) && !("SUITE_SUPERVISOR_PID" in out), `withoutSupervisor must hand the shard an env carrying neither supervisor key; a surviving ${MANIFEST_ENV} would make the shard's runner believe it is supervised, register nothing, and leak its tmp on exit`);
  return out;
};

export const register = (dir, env = process.env) => {
  if (!dir) return;
  assert(typeof dir === "string", `register appends ${JSON.stringify(dir)} to the supervisor's manifest; its callers hand it the suite tmp and socket roots, both strings, and appendFileSync would fail on anything else`);
  const manifest = env[MANIFEST_ENV];
  assert(typeof manifest === "string" && manifest !== "", `register appends to ${JSON.stringify(manifest)}; the runner registers only while supervised, and a missing or empty manifest path would throw mid-run where the caller expects the tmp recorded`);
  appendFileSync(manifest, `${dir}\n`);
};

export const superviseOrContinue = (argv, env = process.env) => {
  assert(Array.isArray(argv), `superviseOrContinue spawns python3 with the supervisor, the runner, and argv as its command line; test-parallel hands it [process.argv[1], ...process.argv.slice(2)], and spreading a non-array would throw before the supervisor boundary`);
  assert(argv.every((a) => typeof a === "string"), `argv becomes the command line after the supervisor and the runner; spawn validates each argument as a string, and a non-string would throw at the spawn boundary where the caller expects the suite to start under supervision`);
  if (isSupervised(env)) return Promise.resolve(null);
  if (optedOut(env)) {
    process.stderr.write(`test-parallel: UNSUPERVISED run (${UNSUPERVISED_ENV}=1) — orphaned processes are neither joined nor reported, the tmp is reaped by the runner\n`);
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const child = spawn("python3", [SUPERVISOR, process.execPath, ...argv], { stdio: "inherit", env: { ...withoutSupervisor(env), SUITE_ORPHAN_BASELINE: BASELINE } });
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => child.kill(sig));
    child.on("error", (e) => {
      const why = `python3: ${e.code ?? e.message}`;
      process.stderr.write(`test-parallel: refusing to run the suite without a process supervisor (${why}); set ${UNSUPERVISED_ENV}=1 to run it labelled unsupervised\n`);
      resolve(SUPERVISOR_REFUSED);
    });
    child.on("close", (code, sig) => resolve(code ?? (sig ? 128 + 9 : 1)));
  });
};
