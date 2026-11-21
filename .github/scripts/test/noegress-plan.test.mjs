/**
 * Seam: .github/scripts/test/noegress-plan.test.mjs — the deny plan's ladder: the marker short-circuits
 * before any probe, the opt-out disarms without one, unshare wins when the namespace
 * probe brings loopback up with docker as the fallback, a 'none' names every probe that
 * failed and the landing refuses on it, and the docker wrap mounts the tree at
 * /home/agent/workspace, shadows the servedBy copies, drops host secrets and forces the
 * marker (#568).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fakeDeps, unshareOk, unshareEperm, dockerOk, dockerEnoent, imageOk, imageMissing, gitTop } from "./noegress-fixtures.mjs";
import { denyPlan, wrapArgv, wrapCommandString, unavailableLine } from "../../../.github/scripts/egress-deny.mjs";

test("#568: the plan ladder — the marker short-circuits before any probe, the opt-out disarms without one", () => {
  const marker = denyPlan({ RPI_EGRESS_DENIED_NS: "docker" }, fakeDeps([unshareEperm, dockerEnoent]));
  assert.equal(marker.mode, "marker");
  assert.equal(marker.mechanism, "docker");
  const optout = denyPlan({ RPI_TEST_EGRESS: "1" }, fakeDeps([unshareEperm, dockerEnoent]));
  assert.equal(optout.mode, "optout");
});

test("#568: the plan ladder — unshare wins when the namespace probe brings loopback up, docker when it cannot", () => {
  const unshare = denyPlan({}, fakeDeps([unshareOk, dockerEnoent]));
  assert.equal(unshare.mode, "unshare");
  assert.equal(unshare.mechanism, "unshare");
  const docker = denyPlan({ PWD: "/tmp/repo" }, fakeDeps([unshareEperm, dockerOk, imageOk, gitTop]));
  assert.equal(docker.mode, "docker");
  assert.equal(docker.mechanism, "docker");
  assert.equal(docker.image, "sandcastle:run-pi-in-colima-afk", "the afk image is preferred when present");
});

test("#568: the plan ladder — no mechanism is 'none' naming every probe that failed, and the landing refuses on it", () => {
  const none = denyPlan({}, fakeDeps([unshareEperm, dockerEnoent]));
  assert.equal(none.mode, "none");
  assert.match(unavailableLine(none), /UNAVAILABLE/);
  assert.match(unavailableLine(none), /unshare: exited 1/);
  assert.match(unavailableLine(none), /docker: ENOENT/);
  const noImage = denyPlan({ PWD: "/tmp/repo" }, fakeDeps([unshareEperm, dockerOk, imageMissing, gitTop]));
  assert.equal(noImage.mode, "none");
  assert.match(noImage.probe.image, /none of sandcastle:run-pi-in-colima-afk, sandcastle:run-pi-in-colima is present locally/);
});

test("#568: the docker wrap mounts the tree at /home/agent/workspace, shadows the servedBy copies, drops secrets, forces the marker", () => {
  const plan = {
    mode: "docker",
    mechanism: "docker",
    image: "sandcastle:run-pi-in-colima-afk",
    root: "/Users/host/repo",
    cwd: "/Users/host/repo/tmp/wt",
    aliasMount: true,
    workdir: "/home/agent/workspace",
    extraMount: "/Users/host/repo-parent",
    shadows: ["vito/front-end/node_modules"],
    containerName: "sandcastle-egress-9-ab",
    probe: {},
  };
  const argv = wrapArgv([process.execPath, "--test", "a.test.mjs"], plan, {
    HOME: "/Users/host",
    GH_TOKEN: "sekret",
    MY_API_KEY: "k",
    NODE_OPTIONS: "--require /Users/host/repo/.github/scripts/suite-guard.mjs",
    CI: "1",
  });
  assert.equal(argv[0], "docker");
  assert.equal(argv[argv.indexOf("--network") + 1], "none");
  assert.equal(argv[argv.indexOf("--user") + 1], `${process.getuid()}:${process.getgid()}`);
  assert.match(argv[argv.indexOf("--name") + 1], /^sandcastle-egress-\d+-[0-9a-f]+$/);
  assert.equal(argv[argv.indexOf("--entrypoint") + 1], "/usr/bin/env");
  const envFlags = argv.filter((a, i) => i > 0 && argv[i - 1] === "-e");
  assert.deepEqual(envFlags.slice(0, 4), ["HOME=/tmp", "TMPDIR=/tmp", "LANG=C.UTF-8", "LC_ALL=C.UTF-8"]);
  assert.ok(envFlags.includes("RPI_EGRESS_DENIED_NS=docker"));
  assert.ok(
    envFlags.includes("GIT_CONFIG_VALUE_0=/Users/host/repo") && envFlags.includes("GIT_CONFIG_VALUE_1=/Users/host/repo-parent"),
    "git is told the mounted trees are safe, since a Colima mount can present them under another owner",
  );
  const flags = argv.join(" ");
  assert.match(flags, /-e NODE_OPTIONS=--require \/Users\/host\/repo\/\.github\/scripts\/suite-guard\.mjs/);
  assert.doesNotMatch(flags, /sekret/);
  assert.doesNotMatch(flags, /MY_API_KEY/);
  assert.match(flags, /-v \/Users\/host\/repo:\/Users\/host\/repo/);
  assert.match(flags, /-v \/Users\/host\/repo:\/home\/agent\/workspace/);
  assert.match(flags, /-v \/Users\/host\/repo-parent:\/Users\/host\/repo-parent/);
  assert.match(flags, /--tmpfs \/home\/agent\/workspace\/vito\/front-end\/node_modules:rw/);
  assert.match(flags, /-w \/home\/agent\/workspace/);
  assert.equal(argv[argv.indexOf("/usr/bin/env") + 2], "node", "the host node's absolute path becomes PATH-resolved node inside the container");
  const string = wrapCommandString("npm --prefix vito/front-end run build", plan, {});
  assert.match(string, /'bash' '-c' 'npm --prefix vito\/front-end run build'/, "every docker argv element is shell-quoted for the bash -c composition");
});

