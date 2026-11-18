import { readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const TS_STATUS_FILE = join(dirname(fileURLToPath(import.meta.url)), "logs", "tailscale-status");
const TS_WARN_DEADLINE = Date.now() + 120_000;
const tsWarn = (line: string) => {
  console.error(`WARNING: Tailscale is DEGRADED in this sandbox — tailnet access is absent (${line}).`);
  console.error("  The sandbox itself works; only tailnet peers are unreachable (no 100.x interface).");
  console.error("  Recovery: add a fresh REUSABLE, EPHEMERAL tag:sandbox-agent-tag key as TAILSCALE_AUTHKEY=<key> to");
  console.error("  the store's forwards.env (~/.sandcastle-secrets/forwards.env, 0600 — the credential-proxy store), then");
  console.error("  relaunch bin/tui.sh.");
  console.error("  If the status line shows an auth/key error, the key may be expired, single-use (already consumed), or wrong-tagged.");
};
let tsPoller: ReturnType<typeof setTimeout> | undefined;
let tsStatusSeen = false;
const tsPoll = () => {
  tsPoller = undefined;
  let raw = "";
  try { raw = readFileSync(TS_STATUS_FILE, "utf8").trim(); tsStatusSeen = true; } catch { raw = ""; }
  if (raw === "ok") return;
  if (raw.startsWith("degraded")) { tsWarn(raw); return; }
  if (Date.now() < TS_WARN_DEADLINE) { tsPoller = setTimeout(tsPoll, 1000); return; }
  if (!tsStatusSeen) {
    tsWarn("no status line ever appeared — the entrypoint wrote no status: TAILSCALE_AUTHKEY did not reach the container (absent from the store's forwards.env, or the image lacks tailscaled)");
  }
};
try { rmSync(TS_STATUS_FILE, { force: true }); } catch {  }
tsPoll();

export const tsTeardown = () => {
  if (tsPoller) clearTimeout(tsPoller);
  try {
    const raw = readFileSync(TS_STATUS_FILE, "utf8").trim();
    if (raw.startsWith("degraded")) tsWarn(raw);
  } catch {  }
};
