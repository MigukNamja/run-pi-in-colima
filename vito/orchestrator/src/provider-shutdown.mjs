const teardownCallbacks = new Set();
let listenersInstalled = false;

function runTeardowns() {
  for (const teardown of teardownCallbacks) {
    try {
      teardown();
    } catch {}
  }
}

function detachListeners() {
  if (!listenersInstalled) return;
  listenersInstalled = false;
  process.removeListener("exit", onProcessExit);
  process.removeListener("SIGINT", onProcessSignal);
  process.removeListener("SIGTERM", onProcessSignal);
}

function onProcessExit() {
  runTeardowns();
}

function onProcessSignal() {
  detachListeners();
  runTeardowns();
  process.exit(1);
}

export function registerShutdown(teardown, { signals = true } = {}) {
  teardownCallbacks.add(teardown);
  if (!listenersInstalled) {
    listenersInstalled = true;
    process.on("exit", onProcessExit);
    if (signals) {
      process.on("SIGINT", onProcessSignal);
      process.on("SIGTERM", onProcessSignal);
    }
  }
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    teardownCallbacks.delete(teardown);
    if (teardownCallbacks.size === 0) detachListeners();
  };
}
