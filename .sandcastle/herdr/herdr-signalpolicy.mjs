import { closeSync, fstatSync, openSync } from "node:fs";

const NO_RERAISE = "none";
const PER_SIGNAL = "per-signal";

export function armSignalPolicy(policy) {
  const { signals, steps, once = true, disarm = false, deferred = false, reraise = NO_RERAISE, exitCodes = {}, onExit = null, target = process } = policy;
  let fired = false;
  const firedSignals = new Set();
  const bound = new Map(signals.map((sig) => [sig, (eventSig) => handle(sig, eventSig)]));
  const detach = () => signals.forEach((sig) => target.removeListener(sig, bound.get(sig)));
  const handle = (sig, eventSig) => {
    if (once === PER_SIGNAL ? firedSignals.has(sig) : once && fired) return;
    fired = true;
    firedSignals.add(sig);
    if (disarm || reraise !== NO_RERAISE) detach();
    const results = steps.map((step) => step(eventSig));
    const code = exitCodes[sig];
    if (code !== undefined) exitAfter(code, { deferred, results, target });
    else raiseAfter(sig, eventSig, { reraise, target });
  };
  if (onExit) target.on("exit", onExit);
  signals.forEach((sig) => target.on(sig, bound.get(sig)));
  return detach;
}

function exitAfter(code, { deferred, results, target }) {
  if (!deferred) {
    ensureStderrSink();
    target.exit(code);
    return;
  }
  Promise.all(results).catch(() => {}).finally(() => {
    ensureStderrSink();
    target.exit(code);
  });
}

export function ensureStderrSink() {
  try {
    fstatSync(2);
    return;
  } catch {}
  try {
    const fd = openSync("/dev/null", "w");
    if (fd !== 2) closeSync(fd);
  } catch {}
}

function raiseAfter(sig, eventSig, { reraise, target }) {
  if (reraise === "always") {
    target.kill(target.pid, sig);
    return;
  }
  if (reraise === "last" && typeof eventSig === "string" && target.listenerCount(eventSig) === 0) target.kill(target.pid, eventSig);
}
