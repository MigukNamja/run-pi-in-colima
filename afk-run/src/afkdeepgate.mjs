const NETWORK_SIGNATURES = ["URLError", "Read timed out", "Connection reset by peer", "Temporary failure in name resolution", "Max retries exceeded"];

export function networkSignatureOf(full) {
  const text = String(full ?? "");
  if (/docker unavailable \(CLI or daemon\)/.test(text)) return null;
  return NETWORK_SIGNATURES.find((sig) => text.includes(sig)) ?? null;
}

export function deepGateMisconfigRefusal(gate) {
  if (Array.isArray(gate.argv) && gate.argv.length > 0) return null;
  return {
    kind: "deep",
    repair: "the deep gate is misconfigured (no command) — the host full system test cannot run, so the crossing is refused (fail closed: an untested threshold crossing never publishes).",
    mergeErr: null,
    detail: "deep gate misconfigured",
  };
}

export function deepProgressLine({ gate, tickets }) {
  return (
    `==> The AFK run's sync is running the host full system test before landing — the publish takes the run's distinct landed tickets to ${tickets}, at or past the ${gate.minTickets}-ticket threshold (AFK_DEEP_MIN_TICKETS) — ` +
    `RPI_E2E=1 bash test/e2e/smoke.sh runs in a throwaway worktree, up to ${gate.timeoutSecs}s, output captured (silence here is expected; a docker-less host fails the gate with its named did-not-run refusal).\n`
  );
}

export function deepMarkerLine({ gate, tickets }) {
  return (
    `==> The AFK run's sync requires the host full system test before landing — the deepRequired marker stands (written when the run's distinct landed tickets reached ${tickets}; the threshold is ${gate.minTickets}) — ` +
    `only a pass against the publishable head clears it; a crash, a timeout, a failed repair, or a process restart leaves it set.\n`
  );
}

export function deepReuseLine({ branch, pass, treeKeyed = false }) {
  return treeKeyed
    ? `==> The AFK run's sync reuses the recorded deep-gate pass for ${branch} (${(pass.tip || "").slice(0, 12)}, recorded ${pass.testedAt}) — the record keys on the tree oid: the rebased tree and the base it was tested against are unchanged, so the deep requirement stands satisfied; ` +
      `a different tree or a base movement moves a key and forces a rerun.\n`
    : `==> The AFK run's sync reuses the recorded deep-gate pass for ${branch} (${(pass.tip || "").slice(0, 12)}, recorded ${pass.testedAt}) — the tested tree of the publishable head and both tips are unchanged, so the deep requirement stands satisfied; ` +
      `a repair commit, a reconciliation, or base movement moves a key and forces a rerun.\n`;
}

export function deepSkipRefusal({ skipReason, tail }) {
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
  if (dockerless) {
    return "the deep gate did not run: docker is unavailable (CLI or daemon) on this host — the host full system test is never vacuous at a gate (a did-not-run outcome is a failure, #543). The repair is host-side, not a code fix: bring docker up (colima; test/e2e/host-wizard.sh walks the steps), then re-run bin/afk.sh. The deepRequired marker stands, nothing published.";
  }
  if (r.timedOut) {
    return `the deep gate (RPI_E2E=1 bash test/e2e/smoke.sh) exceeded the hard ${gate.timeoutSecs}s bound (AFK_DEEP_TIMEOUT_SECS) and was killed — the deepRequired marker stands, the crossing is refused with no publish and no success summary. Raise AFK_DEEP_TIMEOUT_SECS only if real provisioning is legitimately slower, never to wave the gate. Residual: a repair session (merge main INTO the staging branch) that fixes the bug or the test; the gate runs again over the repaired tree.`;
  }
  return "the deep gate (RPI_E2E=1 bash test/e2e/smoke.sh) failed in the throwaway worktree — the deepRequired marker stands, the crossing is refused with no publish and no success summary. Residual: a repair session (merge main INTO the staging branch) that fixes the bug or the test; the gate runs again over the repaired tree.";
}

export function deepFailRefusal({ r, gate, tail }) {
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
  return {
    kind: "network",
    repair: `the deep gate failed twice on a transient network signature (${first}, then ${second}) — no repair session is spent on it: the deepRequired marker stands, nothing is published, and the next boundary or run retries the gate. A real red would have kept the repair path.`,
    mergeErr: refusal.mergeErr,
    detail: `deep gate transient network failure twice (${first}; ${second})`,
  };
}
