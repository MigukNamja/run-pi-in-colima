/**
 * Seam: the test phase's subprocess-level egress deny (#568). The in-process
 * guard (harness/lib/netguard.cjs, #567) only sees dials made from the test
 * runner itself; a suite that shells out to curl/gh/git dials around it. This
 * module is the second layer: it wraps the phase's subprocesses so the kernel
 * denies egress, using a probe-cached ladder — an already-active deny (the
 * marker RPI_EGRESS_DENIED_NS), the RPI_TEST_EGRESS=1 opt-out, unshare(2)
 * network namespaces, docker --network none in one of the repo's own images,
 * and otherwise "none": the callers print one loud line and run under the
 * in-process guard alone, except the landing gate, which refuses (fail
 * closed). The docker rung mounts the tree at /home/agent/workspace so a
 * servedBy requires[] path resolves through the image's baked
 * tree exactly as it does in the sandbox, and tmpfs-shadows the local copy.
 * The container's environment is built from scratch as an allowlist (#615):
 * the pins (HOME, TMPDIR, the C.UTF-8 locale, the safe.directory triple, the
 * marker, CI) plus the named forwards in FORWARDED_ENV, each carrying its
 * reason as data — every other host key is dropped, and one bounded stderr
 * line names what was dropped, by key only, once per wrapping driver.
 * Deny never wraps provisioning: npm ci and the mirror's deps step run
 * outside it by construction. Pin: test/noegress.test.mjs.
 */
export {
  MARKER_ENV,
  OPTOUT_ENV,
  AFK_IMAGE,
  INT_IMAGE,
  CONTAINER_ALIAS,
  CONTAINER_NAME_PREFIX,
  q,
  servedShadows,
  containerOwnerPid,
  ownerAlive,
  reapableNames,
  reaperOk,
} from "./egresslib/probe.mjs";
export { denyPlan, planForTree, denyChildEnv } from "./egresslib/denyplan.mjs";
export { unavailableLine, bannerLine, rungLine } from "./egresslib/lines.mjs";
export { FORWARDED_ENV, containerBinaryPath, droppedKeysLine } from "./egresslib/containerenv.mjs";
export { wrapArgv, wrapCommandString } from "./egresslib/wrap.mjs";
export { CANARY_STEP, canaryArgv, canaryRefusalLine, runCanary } from "./egresslib/canary.mjs";
export { cliMain } from "./egresslib/exec.mjs";
export { planJson } from "./egresslib/denyplan.mjs";
export { RUNPATH_STEP, runRunpath, runpathRefusalLine, loadAllowlist, runPathSteps } from "./egresslib/runpath.mjs";

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cliMain } from "./egresslib/exec.mjs";

const invokedDirectly = process.argv[1] && (() => {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();
if (invokedDirectly) {
  cliMain(process.argv.slice(2));
}
