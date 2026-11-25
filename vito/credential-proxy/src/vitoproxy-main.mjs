import { existsSync } from "node:fs";
import { loadHandoff } from "./vitoproxy-handoff.mjs";
import { createProxy } from "./vitoproxy-server.mjs";
import { CA_DIR, HANDOFF_FILE, LOG_DIR } from "./vitoproxy-lifecycle.mjs";
import { PROXY_PORT, VitoProxyError } from "./vitoproxy-shared.mjs";

export async function startServer({ handoffPath = HANDOFF_FILE, caDir = CA_DIR, logDir = LOG_DIR, port = PROXY_PORT, host = "0.0.0.0", upstream, unbound } = {}) {
  if (!existsSync(handoffPath)) throw new VitoProxyError(`handoff file ${handoffPath} is absent`);
  const grants = loadHandoff({ channel: "tmpfs-0600", path: handoffPath });
  const server = createProxy({ grants, caCert: `${caDir}/ca.crt`, caKey: `${caDir}/ca.key`, logDir, upstream, unbound });
  return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
}

export async function waitForHandoff(path, { timeoutMs = 30000, stepMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(path) && Date.now() < deadline) await new Promise((r) => setTimeout(r, stepMs));
}

export async function main(env = process.env) {
  try {
    await waitForHandoff(HANDOFF_FILE);
    await startServer({ port: Number(env.PROXY_PORT ?? PROXY_PORT) });
  } catch (e) {
    process.stderr.write(`vitoproxy: refusing to serve: ${e.message}\n`);
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
