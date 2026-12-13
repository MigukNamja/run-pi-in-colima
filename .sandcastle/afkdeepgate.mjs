import assert from "node:assert/strict";

const NETWORK_SIGNATURES = ["URLError", "Read timed out", "Connection reset by peer", "Temporary failure in name resolution", "Max retries exceeded"];

export function networkSignatureOf(full) {
  assert(full === null || full === undefined || typeof full === "string", `networkSignatureOf scans a captured crossing log, handed ${typeof full}, for the transient network signature that spends no repair session, and a value that is not text answers null, so a real network refusal reads as a red gate and buys a repair session for it`);
  const text = String(full ?? "");
  if (/docker unavailable \(CLI or daemon\)/.test(text)) return null;
  assert(NETWORK_SIGNATURES.every((sig) => typeof sig === "string" && sig.length > 0), `networkSignatureOf reads the transient signature off a table of ${NETWORK_SIGNATURES.length} phrases, each a phrase the boundary's own captures carry, and an empty phrase matches every log, so a real red gate reads as a transient network refusal`);
  return NETWORK_SIGNATURES.find((sig) => text.includes(sig)) ?? null;
}

export function deepGateMisconfigRefusal(gate) {
  assert(gate !== null && typeof gate === "object", `deepGateMisconfigRefusal is handed the deep gate ${JSON.stringify(gate)}, and it reads the test command off that object to decide whether the host system test can run at all`);
  if (Array.isArray(gate.argv) && gate.argv.length > 0) return null;
  assert(gate.argv === undefined || gate.argv.length === 0, `the deep gate carries the command ${JSON.stringify(gate.argv)}, and this refusal fires only when there is no command to run — a gate carrying anything else would be refused as misconfigured for the wrong reason`);
  return {
    kind: "deep",
    repair: "the deep gate is misconfigured (no command) — the host full system test cannot run, so the crossing is refused (fail closed: an untested threshold crossing never publishes).",
    mergeErr: null,
    detail: "deep gate misconfigured",
  };
}

export function deepProgressLine({ gate, tickets }) {
  assert(Number.isFinite(gate?.minTickets) && gate.minTickets >= 0, `deepProgressLine prints the threshold ${JSON.stringify(gate?.minTickets)} beside the ticket count, and a threshold that is not a finite number tells the operator to wait on a comparison that never resolves`);
  assert(Number.isInteger(tickets) && tickets >= 0, `deepProgressLine announces ${JSON.stringify(tickets)} tickets against that threshold, and a non-integer count makes the line read as though the crossing had already happened`);
  assert(Number.isFinite(gate?.timeoutSecs) && gate.timeoutSecs > 0, `deepProgressLine names the ${JSON.stringify(gate?.timeoutSecs)}s bound the gate runs under, and a bound that is not a positive number tells the operator to wait on a run that will not end`);
  return (
    `==> The AFK run's sync is running the host full system test before landing.\n` +
    `==> The AFK run's sync: ${tickets} tickets, threshold ${gate.minTickets} (AFK_DEEP_MIN_TICKETS).\n` +
    `==> The AFK run's sync: RPI_E2E=1 bash test/e2e/smoke.sh, up to ${gate.timeoutSecs}s.\n`
  );
}

export function deepMarkerLine({ gate, tickets }) {
  assert(Number.isFinite(gate?.minTickets) && gate.minTickets >= 0, `deepMarkerLine prints the threshold ${JSON.stringify(gate?.minTickets)} the marker was set at, and a non-finite threshold leaves the operator unable to tell how far the marker is from a landing`);
  assert(Number.isInteger(tickets) && tickets >= 0, `deepMarkerLine records the marker at ${JSON.stringify(tickets)} tickets, and a non-integer count misstates what the next boundary will compare against`);
  return (
    `==> The AFK run's sync requires the host full system test before landing.\n` +
    `==> The AFK run's sync: marker set at ${tickets} tickets, threshold ${gate.minTickets}.\n` +
    `==> The AFK run's sync: the deepRequired marker stands until a pass.\n`
  );
}

export function deepReuseLine({ branch, pass }) {
  assert(typeof pass.tip === "string", `deepReuseLine names the tip whose deep pass is being reused, ${JSON.stringify(pass.tip)}, and the recorded pass carries no tip, so the run would claim a host-system-test pass for a tree it never tested`);
  assert(typeof pass.testedAt === "string" && pass.testedAt.length > 0, `deepReuseLine names when that tip was tested (${JSON.stringify(pass.testedAt)}), and a recorded pass with no time on it cannot be judged stale by the next boundary`);
  return (
    `==> The AFK run's sync reuses the recorded deep-gate pass for ${branch}.\n` +
    `==> The AFK run's sync: tip ${(pass.tip || "").slice(0, 12)}, tested ${pass.testedAt}.\n`
  );
}

export function deepSkipRefusal({ skipReason, tail }) {
  assert(typeof skipReason === "string" && skipReason.length > 0, `deepSkipRefusal names the skip the log carried (${JSON.stringify(skipReason)}), and this refusal exists to say a did-not-run outcome is a failure — a blank reason reads as a skip the gate accepted`);
  assert(tail === null || tail === undefined || typeof tail === "string", `deepSkipRefusal carries the gate's log tail (${JSON.stringify(tail)}) through as the merge error, and anything else would print as an object where the operator expects the skipped command's output`);
  return {
    refusal: {
      kind: "deep",
      repair: `the deep gate exited 0 but its log carries a named skip (${skipReason}) — a did-not-run outcome is a failure when the gate requires it, never a skip (#543): the deepRequired marker stands, the crossing is refused with no publish and no success summary. The gate's command must be the smoke itself (RPI_E2E=1 bash test/e2e/smoke.sh), which refuses docker absence with its own named failure instead of skipping.`,
      mergeErr: tail,
      detail: `deep gate skipped: ${skipReason}`,
    },
  };
}

export function deepFailRepair({ dockerless, r, gate }) {
  assert(r !== null && typeof r === "object", `deepFailRepair is handed the gate's result ${JSON.stringify(r)}, and it reads the timeout flag off it to choose between the three repairs the operator can act on`);
  assert(Number.isFinite(gate?.timeoutSecs) && gate.timeoutSecs > 0, `deepFailRepair tells the operator to raise the bound above ${JSON.stringify(gate?.timeoutSecs)}s, and a bound that is not a positive number names a ceiling they cannot raise`);
  if (dockerless) {
    return "the deep gate did not run: docker is unavailable (CLI or daemon) on this host — the host full system test is never vacuous at a gate (a did-not-run outcome is a failure, #543). The repair is host-side, not a code fix: bring docker up (colima; test/e2e/host-wizard.sh walks the steps), then re-run bin/afk.sh. The deepRequired marker stands, nothing published.";
  }
  if (r.timedOut) {
    return `the deep gate (RPI_E2E=1 bash test/e2e/smoke.sh) exceeded the hard ${gate.timeoutSecs}s bound (AFK_DEEP_TIMEOUT_SECS) and was killed — the deepRequired marker stands, the crossing is refused with no publish and no success summary. Raise AFK_DEEP_TIMEOUT_SECS only if real provisioning is legitimately slower, never to wave the gate. Residual: a repair session (merge main INTO the staging branch) that fixes the bug or the test; the gate runs again over the repaired tree.`;
  }
  return "the deep gate (RPI_E2E=1 bash test/e2e/smoke.sh) failed in the throwaway worktree — the deepRequired marker stands, the crossing is refused with no publish and no success summary. Residual: a repair session (merge main INTO the staging branch) that fixes the bug or the test; the gate runs again over the repaired tree.";
}

export function deepFailRefusal({ r, gate, tail }) {
  assert(r !== null && typeof r === "object", `deepFailRefusal is handed the gate's result ${JSON.stringify(r)}, and both the timeout branch and the error text it prints come off that record`);
  assert(gate !== null && typeof gate === "object", `deepFailRefusal hands ${JSON.stringify(gate)} to deepFailRepair, which quotes its timeout bound in the repair it returns`);
  const dockerless = /docker unavailable \(CLI or daemon\)/.test(tail);
  return {
    refusal: {
      kind: "deep",
      repair: deepFailRepair({ dockerless, r, gate }),
      mergeErr: tail,
      detail: `deep gate ${r.timedOut ? "timed out" : dockerless ? "did not run (docker unavailable)" : "failed"}: ${r.error ?? ""}`.trim(),
    },
  };
}

export function deepNetworkRefusal({ first, second, refusal }) {
  assert(refusal !== null && typeof refusal === "object", `deepNetworkRefusal carries the earlier refusal's mergeErr (${JSON.stringify(refusal?.mergeErr)}) forward, and dropping it loses the log the second failure was read against`);
  assert(typeof first === "string" && first.length > 0 && typeof second === "string" && second.length > 0, `deepNetworkRefusal names the two signatures (${JSON.stringify(first)}, then ${JSON.stringify(second)}) that justified spending no repair session, and a blank one claims a transient failure it cannot show`);
  return {
    kind: "network",
    repair: `the deep gate failed twice on a transient network signature (${first}, then ${second}) — no repair session is spent on it: the deepRequired marker stands, nothing is published, and the next boundary or run retries the gate. A real red would have kept the repair path.`,
    mergeErr: refusal.mergeErr,
    detail: `deep gate transient network failure twice (${first}; ${second})`,
  };
}

export function staleMarkerLines(rec) {
  assert(rec === null || rec === undefined || typeof rec === "object", `staleMarkerLines reads the stale deepRequired marker the boundary is ignoring, handed ${typeof rec}, and a record that is not one explains the ignoring with no recorded tickets or time on it`);
  assert(rec.landed === null || rec.landed === undefined || Number.isInteger(rec.landed), `staleMarkerLines tells the operator which tickets the ignored marker recorded, read off ${JSON.stringify(rec.landed)}, which is a whole count or an absent one — a marker read back off a half-written file prints a count that is not one`);
  assert(rec.requiredAt === null || rec.requiredAt === undefined || typeof rec.requiredAt === "string", `staleMarkerLines tells the operator when the ignored marker was recorded, read off ${typeof rec.requiredAt}, and a time that is not text names no moment for the marker the sync is ignoring`);
  return (
    `==> The AFK run's sync ignores a stale deepRequired marker (no schema stamp).\n` +
    `==> The AFK run's sync: it recorded ${rec.landed ?? "?"} tickets at ${rec.requiredAt ?? "?"}.\n`
  );
}
