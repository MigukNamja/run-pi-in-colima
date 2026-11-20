import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  AFK_IMAGE,
  CONTAINER_ALIAS,
  INT_IMAGE,
  MANIFEST,
  MARKER_ENV,
  OPTOUT_ENV,
  containerPlatform,
  dockerProbeErr,
  freshContainerName,
  gitField,
  imageProbeErr,
  mountVisibilityErr,
  pickImage,
  servedShadows,
  unshareProbeErr,
} from "./probe.mjs";

function denyPlanProbe(env, deps) {
  if (env[MARKER_ENV]) {
    return { mode: "marker", mechanism: String(env[MARKER_ENV]), probe: {} };
  }
  if (env[OPTOUT_ENV] === "1") {
    return { mode: "optout", mechanism: null, probe: {} };
  }
  const probe = { unshare: unshareProbeErr(deps), docker: dockerProbeErr(deps), image: null };
  if (probe.unshare === null) {
    return { mode: "unshare", mechanism: "unshare", probe };
  }
  if (probe.docker !== null) {
    return { mode: "none", mechanism: null, probe };
  }
  const image = pickImage(deps);
  if (!image) {
    probe.image = `none of ${AFK_IMAGE}, ${INT_IMAGE} is present locally`;
    return { mode: "none", mechanism: null, probe };
  }
  const root = gitField(deps, ["rev-parse", "--show-toplevel"], env.PWD ?? process.cwd());
  if (!root) {
    probe.docker = `cwd is not inside a git tree`;
    return { mode: "none", mechanism: null, probe };
  }
  const visibility = mountVisibilityErr(deps, image, root);
  if (visibility) {
    probe.docker = visibility;
    return { mode: "none", mechanism: null, probe };
  }
  return { mode: "docker", image, root, probe };
}

function dockerPlan(image, root, probe, env, deps) {
  const commonTop = gitField(deps, ["rev-parse", "--path-format=absolute", "--git-common-dir"], root);
  const commonTopdir = commonTop ? commonTop.replace(/\/\.git$/, "") : root;
  const shadows = servedShadows(root, (p) => readFileSync(p, "utf8"));
  return {
    mode: "docker",
    mechanism: "docker",
    image,
    root,
    cwd: env.PWD ?? process.cwd(),
    aliasMount: root === CONTAINER_ALIAS ? false : true,
    workdir: root === CONTAINER_ALIAS ? root : CONTAINER_ALIAS,
    scriptsRoot: join(dirname(fileURLToPath(import.meta.url)), "..", "..", ".."),
    extraMount: commonTopdir && commonTopdir !== root ? commonTopdir : null,
    containerPlatform: containerPlatform(deps),
    shadows,
    containerName: freshContainerName(),
    probe,
  };
}

export function denyPlan(env = process.env, deps = { spawnSync }) {
  const head = denyPlanProbe(env, deps);
  if (head.mode !== "docker") return head;
  return dockerPlan(head.image, head.root, head.probe, env, deps);
}

export function planForTree(root, env = process.env, deps = { spawnSync }) {
  return denyPlan({ ...env, PWD: root }, deps);
}

export function denyChildEnv(plan, base = process.env) {
  if (plan.mode === "marker" || plan.mode === "unshare" || plan.mode === "docker") {
    return { ...base, [MARKER_ENV]: plan.mechanism };
  }
  return { ...base };
}

export function planJson(plan) {
  return JSON.stringify({ ...plan, probe: { ...plan.probe } });
}
