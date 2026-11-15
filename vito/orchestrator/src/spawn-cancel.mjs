
export function makeAbort() {
  const abort = { requested: false, stopSandbox: null, announce: null };
  abort.whenRequested = new Promise((resolve) => {
    abort.announce = resolve;
  });
  return abort;
}

export function requestAbort(abort) {
  if (abort.requested) return false;
  abort.requested = true;
  abort.announce?.();
  return true;
}

export const CANCEL_SIGNALS = ["SIGTERM", "SIGINT"];

export function installCancelHandlers(abort, onRequest = null) {
  const handler = () => {
    if (!requestAbort(abort)) return;
    try {
      abort.onCancel?.();
    } catch {}
    try {
      abort.stopSandbox?.();
    } catch {}
    try {
      abort.stopSandboxSync?.();
    } catch {}
    try {
      abort.stopProxy?.();
    } catch {}
    onRequest?.();
  };
  abort.signalHandler = handler;
  for (const signal of CANCEL_SIGNALS) process.on(signal, handler);
  return () => {
    for (const signal of CANCEL_SIGNALS) process.removeListener(signal, handler);
    if (abort.signalHandler === handler) abort.signalHandler = null;
  };
}

export function signalListenerSnapshot() {
  return new Map(CANCEL_SIGNALS.map((signal) => [signal, new Set(process.listeners(signal))]));
}

export function dropSignalHandlersAddedSince(snapshot, abort) {
  const own = abort?.signalHandler;
  let dropped = 0;
  for (const signal of CANCEL_SIGNALS) {
    const before = snapshot?.get(signal) ?? new Set();
    for (const listener of process.listeners(signal)) {
      if (listener === own || before.has(listener)) continue;
      process.removeListener(signal, listener);
      dropped += 1;
    }
  }
  return dropped;
}
