import { spawn } from "node:child_process";
import { CONTAINER_INSPECT_TIMEOUT_MS } from "./herdr-broker-wire.mjs";

export function classifyInspectOutcome(outcome) {
  const { code = null, stderr = "", timedOut = false } = outcome || {};
  if (timedOut) return "error";
  if (code === 0) return "exists";
  if (/No such object/i.test(String(stderr))) return "removed";
  return "error";
}

export function inspectContainerOnce(containerId, timeoutMs = CONTAINER_INSPECT_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let settled = false;
    let stderr = "";
    let timedOut = false;
    let child = null;
    const finish = (code) => {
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
