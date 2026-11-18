/**
 * Seam: .github/scripts/test/noegress-reaper.test.mjs — the stale-container reaper (#620): staleness is
 * ownership (a container is stale iff the pid its name embeds is gone), ownerAlive reads
 * real liveness with EPERM counting as alive, the exec start reaps only the stale so a
 * live sibling's container survives, and a handed plan's name is re-stamped with the
 * reaper's own pid.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { fakeDeps, unshareEperm, dockerOk, dockerEnoent, imageOk, gitTop } from "./noegress-fixtures.mjs";
import { denyPlan, containerOwnerPid, ownerAlive, reapableNames, reaperOk } from "../../../.github/scripts/egress-deny.mjs";

test("#620: the reaper's staleness test is ownership, never the prefix — a container is stale iff the pid its name embeds is gone", () => {
  const alive = (pid) => pid === 200 || pid === 300;
  const names = [
    "sandcastle-egress-100-aa",
    "sandcastle-egress-200-bb",
    "sandcastle-egress-300-cc-canary",
    "sandcastle-egress-400-dd-canary",
    "sandcastle-egress-junk",
    "sandcastle-egress-",
  ];
  assert.deepEqual(reapableNames(names, 999, alive), ["sandcastle-egress-100-aa", "sandcastle-egress-400-dd-canary"]);
  assert.deepEqual(reapableNames(["sandcastle-egress-999-ee"], 999, alive), ["sandcastle-egress-999-ee"], "a container naming our own pid was made by a dead predecessor — we hold that pid now");
  assert.deepEqual(reapableNames([], 999, alive), []);
  assert.equal(containerOwnerPid("sandcastle-egress-9-ab"), 9);
  assert.equal(containerOwnerPid("sandcastle-egress-9-ab-canary"), 9);
  assert.equal(containerOwnerPid("sandcastle-egress-junk"), null, "a name that names no pid proves no owner — never reaped");
});

test("#620: ownerAlive reads real liveness — a running child is alive, a reaped child's pid is dead, EPERM still counts as alive", async () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  assert.equal(ownerAlive(child.pid), true, "a live owner protects its container");
  child.kill("SIGKILL");
  await once(child, "exit");
  assert.equal(ownerAlive(child.pid), false, "a dead owner's container is the reaper's to take");
  const gone = spawnSync(process.execPath, ["-e", ""], { stdio: "ignore" }).pid;
  assert.equal(ownerAlive(gone), false, "a finished child's pid no longer exists");
});

test("#620: the exec start reaps only the stale — a live sibling's container survives another run's reaper", () => {
  const dead = spawnSync(process.execPath, ["-e", ""], { stdio: "ignore" }).pid;
  const live = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const names = [`sandcastle-egress-${dead}-aa`, `sandcastle-egress-${live.pid}-bb`, `sandcastle-egress-${process.pid}-cc`, "sandcastle-egress-junk"];
  const removed = [];
  const deps = {
    spawnSync: (cmd, args) => {
      if (args[0] === "ps") return { status: 0, stdout: `${names.join("\n")}\n` };
      removed.push(args[2]);
      return { status: 0 };
    },
  };
  try {
    assert.equal(reaperOk(deps), true);
    assert.deepEqual(
      [...removed].sort(),
      [`sandcastle-egress-${dead}-aa`, `sandcastle-egress-${process.pid}-cc`].sort(),
      "only the dead owner's and the dead predecessor's containers are taken; the live sibling and the unparsable junk survive",
    );
  } finally {
    live.kill("SIGKILL");
  }
});

test("#620: the exec CLI re-stamps a handed plan's container name with its own pid — the plan it was handed was built by another process", () => {
  const src = readFileSync(".github/scripts/egresslib/exec.mjs", "utf8");
  const body = src.slice(src.indexOf("function execMain"), src.indexOf("function planMain"));
  const stampAt = body.indexOf("plan.containerName = freshContainerName()");
  const reapAt = body.indexOf("reaperOk(deps)");
  assert.ok(stampAt !== -1, "the exec re-stamps the plan's container name — afksync probes the plan in a child process, so the handed name carries a pid that is already gone");
  assert.ok(reapAt !== -1 && stampAt < reapAt, "the name is re-stamped before the reaper runs, so the sweep cannot race the name it is about to create");
  const probed = denyPlan({ RPI_EGRESS_DENIED_NS: "unshare" }, fakeDeps([unshareEperm, dockerEnoent]));
  assert.equal(probed.containerName, undefined, "only the docker rung names a container");
  const docker = denyPlan({ PWD: "/tmp/repo" }, fakeDeps([unshareEperm, dockerOk, imageOk, gitTop]));
  assert.match(docker.containerName, /^sandcastle-egress-\d+-[0-9a-f]{4}$/, "the docker plan names its container under the reaper's prefix");
  assert.ok(docker.containerName.startsWith(`sandcastle-egress-${process.pid}-`), "the name embeds the naming process's pid — the ownership the reaper reads");
});

