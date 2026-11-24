import { resolve } from "node:path";
import { DEFAULT_MAX_PARALLEL, intakeOnce, parkedTickets } from "./src/intake.mjs";
import { stewardClient } from "./src/intake-steward.mjs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const root = resolve(import.meta.dirname, "..", "..");
const env = process.env;
const steward = stewardClient({
  baseUrl: env.VITO_STEWARD_URL ?? "http://127.0.0.1:4400",
  hostTokenFile: env.VITO_STEWARD_HOST_TOKEN_FILE ?? resolve(root, "tmp", "vito-steward-host-token"),
});
const run = promisify(execFile);
const gh = async (args) => (await run("gh", args, { cwd: root, timeout: 30000 })).stdout;
const max = Number(env.VITO_INTAKE_MAX_PARALLEL ?? DEFAULT_MAX_PARALLEL);
const intervalMs = Number(env.VITO_INTAKE_INTERVAL_MS ?? 30000);
const started = new Map();

async function pass() {
  try {
    const out = await intakeOnce({ gh, steward, parked: parkedTickets(root), started, max, log: (l) => process.stderr.write(`vito intake: ${l}\n`) });
    for (const s of out.started) process.stdout.write(`vito intake: #${s.issue} -> run ${s.runId}\n`);
  } catch (err) {
    process.stderr.write(`vito intake: pass failed — ${err.message}\n`);
  }
}

await pass();
if (!process.argv.includes("--once")) setInterval(pass, intervalMs);
