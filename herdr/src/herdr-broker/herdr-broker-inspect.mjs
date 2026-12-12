import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { CONTAINER_INSPECT_TIMEOUT_MS } from "./herdr-broker-wire.mjs";

export function classifyInspectOutcome(outcome) {
  const { code = null, stderr = "", timedOut = false } = outcome || {};
  assert(outcome === undefined || outcome === null || typeof outcome === "object", `classifyInspectOutcome inspects ${JSON.stringify(outcome)}, and callers hand it the docker inspect result or nothing when the probe never ran`);
  let verdict = "error";
  if (timedOut) verdict = "error";
  else if (code === 0) verdict = "exists";
  else if (/No such object/i.test(String(stderr))) verdict = "removed";
  assert(["error", "exists", "removed"].includes(verdict), `classifyInspectOutcome answered ${JSON.stringify(verdict)}, and the watchdog branches on exactly these three verdicts`);
  return verdict;
}

export function inspectContainerOnce(containerId, timeoutMs = CONTAINER_INSPECT_TIMEOUT_MS) {
  assert(typeof containerId === "string", `inspectContainerOnce inspects ${typeof containerId}, and every caller hands it the hex id the sandbox id file names`);
  assert(typeof timeoutMs === "number", `inspectContainerOnce guards the probe with ${timeoutMs}ms, and the default is the timeout constant the broker context exports`);
  return new Promise((resolve) => {
    let settled = false;
    let stderr = "";
    let timedOut = false;
    let child = null;
    const finish = (code) => {
      assert(code === null || typeof code === "number", `finish settles with exit code ${JSON.stringify(code)}, and the close event hands it the process status or null on the timeout and spawn-failure paths`);
      assert(typeof resolve === "function", `finish settles the probe promise through ${typeof resolve}, and the watchdog awaits exactly this promise`);
      if (settled) return;
      settled = true;
      clearTimeout(guard);
      resolve({ code, stderr, timedOut });
    };
    const guard = setTimeout(() => {
      timedOut = true;
      try {
        child?.kill("SIGKILL");
      } catch {
      }
      finish(null);
    }, timeoutMs);
    guard.unref?.();
    try {
      child = spawn("docker", ["inspect", String(containerId)], { stdio: ["ignore", "ignore", "pipe"] });
    } catch {
      finish(null);
      return;
    }
    child.stderr?.on("data", (d) => {
      stderr += d.toString();
    });
    child.on("error", () => finish(null));
    child.on("close", (code) => finish(code));
  });
}
