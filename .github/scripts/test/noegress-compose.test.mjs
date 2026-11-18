/**
 * Seam: .github/scripts/test/noegress-compose.test.mjs — the docker wrap's composition rules: two
 * composed commands from one plan never share a container name (#695), the plan roots at
 * the tree the executor is running rather than the PWD it inherited, the executor's own
 * tree is mounted so the NODE_OPTIONS preload resolves, and a tree the container cannot
 * see is refused rather than mounted empty (#593).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { once } from "node:events";
import { join } from "node:path";
import { fakeDeps, unshareEperm, dockerOk, imageOk, gitTopAt, mountVisible, mountEmpty } from "./noegress-fixtures.mjs";
import { canaryArgv, planForTree, wrapArgv, wrapCommandString, unavailableLine, CONTAINER_ALIAS, containerOwnerPid } from "../../../.github/scripts/egress-deny.mjs";

test("#695: two composed commands from one plan never share a container name", () => {
  const plan = {
    mode: "docker",
    mechanism: "docker",
    image: "sandcastle:run-pi-in-colima-afk",
    root: "/Users/host/repo",
    cwd: "/Users/host/repo",
    aliasMount: true,
    workdir: "/home/agent/workspace",
    extraMount: null,
    shadows: [],
    containerName: "sandcastle-egress-9-ab",
    probe: {},
  };
  const names = Array.from({ length: 8 }, (_, i) => {
    const composed = wrapCommandString(`node -e ${i}`, plan, {});
    const hit = composed.match(/'--name' '([^']+)'/);
    assert.ok(hit, `the composed command carries --name: ${composed.slice(0, 120)}`);
    return hit[1];
  });
  assert.equal(
    new Set(names).size,
    names.length,
    `every composed command mints its own container name, or two live at once collide on --name (the daemon refuses the second): ${names.join(", ")}`,
  );
  for (const name of names) {
    assert.match(name, /^sandcastle-egress-\d+-[0-9a-f]{4}$/, `each composed name keeps the reaper's ownership shape: ${name}`);
    assert.equal(containerOwnerPid(name), process.pid, `the reaper must read this process as the owner of ${name}`);
  }
  assert.ok(
    !names.includes("sandcastle-egress-9-ab"),
    "the plan's own name stays with the exec path's cleanup — a composed command never borrows it",
  );
  assert.equal(plan.containerName, "sandcastle-egress-9-ab", "composing a command never rewrites the plan");
});

test("#695 a canary and two composed commands minted from one live plan never share a name, and the plan keeps its own", () => {
  const deps = fakeDeps([unshareEperm, dockerOk, imageOk, gitTopAt("/Users/host/repo"), mountVisible]);
  const plan = planForTree("/Users/host/repo", {}, deps);
  assert.equal(plan.mode, "docker");
  const canary = canaryArgv(plan, {}, "node");
  const canaryName = canary[canary.indexOf("--name") + 1];
  assert.equal(canaryName, `${plan.containerName}-canary`, "the canary still pages through the plan's own name, so its cleanup removes exactly what it started");
  const composed = ["node one", "node two"].map((c) => {
    const hit = wrapCommandString(c, plan, {}).match(/'--name' '([^']+)'/);
    assert.ok(hit, "the composed command carries --name");
    return hit[1];
  });
  const names = [plan.containerName, canaryName, ...composed];
  assert.equal(new Set(names).size, names.length, `three live containers from one plan must hold three names: ${names.join(", ")}`);
  for (const name of composed) {
    assert.match(name, /^sandcastle-egress-\d+-[0-9a-f]{4}$/, `a composed name keeps the reaper's shape: ${name}`);
    assert.equal(containerOwnerPid(name), process.pid, "the reaper reads this process as the owner");
    assert.ok(!canaryName.startsWith(name) && !name.startsWith(canaryName), "the canary's cleanup name can never match a composed container");
  }
});

test("#593: the plan roots at the tree the executor is running, never at the PWD it inherited", () => {
  const deps = fakeDeps([unshareEperm, dockerOk, imageOk, gitTopAt("/Users/host/run-tree"), mountVisible]);
  const plan = planForTree("/Users/host/run-tree", { PWD: "/Users/host/repo" }, deps);
  assert.equal(plan.mode, "docker");
  assert.equal(plan.root, "/Users/host/run-tree", "the run's own tree is the one mounted, not the caller's repo");
  assert.equal(plan.workdir, CONTAINER_ALIAS);
});

test("#593: the docker wrap also mounts the executor's tree, so the preload it puts in NODE_OPTIONS resolves", () => {
  const deps = fakeDeps([unshareEperm, dockerOk, imageOk, gitTopAt("/Users/host/run-tree"), mountVisible]);
  const plan = planForTree("/Users/host/run-tree", {}, deps);
  assert.ok(plan.scriptsRoot && plan.scriptsRoot !== plan.root, "the executor names its own tree when it is not the run tree");
  assert.ok(
    existsSync(join(plan.scriptsRoot, "harness/lib/netguard.cjs")),
    "the tree it names is the one that actually holds the guard the suites are started with",
  );
  const argv = wrapArgv([process.execPath, "--test", "a.test.mjs"], plan, { NODE_OPTIONS: `--require ${plan.scriptsRoot}/harness/lib/netguard.cjs` });
  const mounted = (pair) => argv.some((a, i) => a === pair && argv[i - 1] === "-v");
  assert.ok(mounted(`${plan.root}:${plan.root}`), "the run tree is mounted at its own path");
  assert.ok(mounted(`${plan.scriptsRoot}:${plan.scriptsRoot}`), "the executor's tree is mounted at its own path");
  assert.ok(mounted(`${plan.root}:${CONTAINER_ALIAS}`), "the run tree is still the working directory");
  const safeDir = argv.filter((a, i) => i > 0 && argv[i - 1] === "-e" && /^GIT_CONFIG_VALUE_\d+=/.test(a)).map((a) => a.split("=")[1]);
  assert.ok(safeDir.includes(plan.scriptsRoot), "git is told the mounted executor tree is safe, as it is told for every other mount");
});

test("#593: a tree the container cannot see is refused, never mounted as an empty directory that passes every suite", () => {
  const deps = fakeDeps([unshareEperm, dockerOk, imageOk, gitTopAt("/private/var/folders/x/run"), mountEmpty]);
  const plan = planForTree("/private/var/folders/x/run", {}, deps);
  assert.equal(plan.mode, "none", "an unshareable tree is not a wrapping plan");
  assert.match(plan.probe.docker, /not visible inside the container/);
  assert.match(unavailableLine(plan), /the test phase runs with the in-process guard only/);
});

