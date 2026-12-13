import assert from "node:assert/strict";
import { closeSync, fstatSync, openSync } from "node:fs";

const NO_RERAISE = "none";
const PER_SIGNAL = "per-signal";

export function armSignalPolicy(policy) {
  const { signals, steps, once = true, disarm = false, deferred = false, reraise = NO_RERAISE, exitCodes = {}, onExit = null, target = process } = policy;
  assert(Array.isArray(signals), `armSignalPolicy arms ${typeof signals}, and every listener it binds to target comes from iterating this list`);
  let fired = false;
  const firedSignals = new Set();
  const bound = new Map(signals.map((sig) => {
    assert(typeof sig === "string", `bound binds the listener for ${typeof sig}, and target.on keys the table by the signal's name, so a non-string would arm a listener that never fires`);
    return [sig, (eventSig) => handle(sig, eventSig)];
  }));
  const detach = () => {
    assert(typeof target.removeListener === "function", `detach disarms through target.removeListener, and the policy's target exposes ${typeof target.removeListener}, so the listeners armSignalPolicy armed would stay attached`);
    assert(firedSignals.size <= signals.length, `detach disarms ${signals.length} armed signals but ${firedSignals.size} of them fired, and a larger fired set means a name fired that armSignalPolicy never bound`);
    signals.forEach((sig) => target.removeListener(sig, bound.get(sig)));
  };
  const handle = (sig, eventSig) => {
    assert(typeof sig === "string", `handle fires for ${typeof sig}, and exitCodes and the listener table key the policy by the signal's name`);
    if (once === PER_SIGNAL ? firedSignals.has(sig) : once && fired) return;
    fired = true;
    firedSignals.add(sig);
    if (disarm || reraise !== NO_RERAISE) detach();
    const results = steps.map((step) => step(eventSig));
    const code = exitCodes[sig];
    if (code !== undefined) assert(Number.isInteger(code), `exitCodes maps ${sig} to ${JSON.stringify(code)}, and target.exit receives this value as the process status`);
    if (code !== undefined) exitAfter(code, { deferred, results, target });
    else raiseAfter(sig, eventSig, { reraise, target });
  };
  if (onExit) target.on("exit", onExit);
  signals.forEach((sig) => target.on(sig, bound.get(sig)));
  return detach;
}

function exitAfter(code, { deferred, results, target }) {
  assert(Number.isInteger(code), `exitAfter exits the process with ${JSON.stringify(code)}, and process.exit coerces a non-integer status to a wrong code`);
  assert(Array.isArray(results), `exitAfter defers over ${typeof results}, and Promise.all needs the array of step results armSignalPolicy collected`);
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
  } catch (e) {
    assert(e && e.code === "EBADF", `fd 2 failed fstat with ${e && e.code}, and the /dev/null fallback is only right for a closed descriptor; another errno means stderr works and the fallback would hide the real fault`);
  }
  try {
    const fd = openSync("/dev/null", "w");
    assert(fd >= 0, `the /dev/null fallback opened descriptor ${fd}, and a negative descriptor passed to closeSync would close nothing while stderr stays on the dead fd 2`);
    if (fd !== 2) closeSync(fd);
  } catch {}
}

function raiseAfter(sig, eventSig, { reraise, target }) {
  assert([NO_RERAISE, "always", "last"].includes(reraise), `raiseAfter answers the reraise policy ${JSON.stringify(reraise)}, and an unknown policy would fall through every branch and swallow the signal silently`);
  assert(typeof sig === "string", `raiseAfter re-raises ${JSON.stringify(sig)}, and target.kill needs the signal name exactly as armSignalPolicy bound it`);
  if (reraise === "always") {
    target.kill(target.pid, sig);
    return;
  }
  if (reraise === "last" && typeof eventSig === "string" && target.listenerCount(eventSig) === 0) target.kill(target.pid, eventSig);
}
