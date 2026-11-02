import net from "node:net";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HELLO_METHOD = "broker.hello";
const FEED_METHOD = "chief.feed";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEFAULT_PORTFILE = join(ROOT, ".sandcastle", "chief", "proxy.port");
const DEFAULT_TOKENFILE = join(ROOT, ".sandcastle", "chief", "proxy.token");
const CENSUS_OUTPUT_CAP_LINES = 60;

function fail(message) {
  process.stderr.write(`feed-capture: ${message}\n`);
  process.exit(1);
}

const portfile = process.argv[2] || DEFAULT_PORTFILE;
const tokenfile = process.argv[3] || DEFAULT_TOKENFILE;
const timeoutMs = Number(process.env.FEED_CAPTURE_TIMEOUT_MS || 5000);

let port;
let token;
try {
  port = Number(readFileSync(portfile, "utf8").trim());
} catch {
  fail(`cannot read ${portfile} — the chief proxy is not running ('bin/chief.sh start' first, 'status' is the heartbeat)`);
}
try {
  token = readFileSync(tokenfile, "utf8").split("\n")[0].trim();
} catch {
  fail(`cannot read ${tokenfile} — the proxy token is minted at start and reaped at stop; start the chief`);
}
if (!Number.isInteger(port) || port <= 0) fail(`${portfile} does not hold a port number`);
if (!token) fail(`${tokenfile} is empty`);

if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) fail("FEED_CAPTURE_TIMEOUT_MS must be a positive number");

let done = false;
const finish = (code, message) => {
  if (done) return;
  done = true;
  clearTimeout(guard);
  client.destroy();
  if (message) process.stderr.write(`feed-capture: ${message}\n`);
  process.exit(code);
};
const guard = setTimeout(() => finish(1, `timed out after ${timeoutMs}ms — is the proxy alive? 'bin/chief.sh status' is the heartbeat`), timeoutMs);

const client = net.createConnection({ host: "127.0.0.1", port }, () => {
  client.write(`${JSON.stringify({ id: "feed-capture", method: HELLO_METHOD, params: { token } })}\n`);
});

let buf = "";
client.on("data", (d) => {
  buf += d.toString();
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    if (!line.trim()) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      finish(1, "unparseable reply from the proxy");
      return;
    }
    if (msg?.error) {
      finish(1, `proxy rejected the capture: ${String(msg.error.code || msg.error.message || "error")}`);
      return;
    }
    if (msg?.result?.ok === true) {
      client.write(`${JSON.stringify({ id: "feed-capture-feed", method: FEED_METHOD, params: {} })}\n`);
      continue;
    }
    if (msg?.result?.universe) {
      const universe = msg.result.universe;
      process.stdout.write("--- paste-back: universe feed (chief census + pi-session tails) ---\n");
      process.stdout.write(`census ok: ${Boolean(universe.census?.ok)}${universe.census?.ok ? "" : ` (error: ${universe.census?.error || "unknown"})`}\n`);
      process.stdout.write("census output:\n");
      const rows = String(universe.census?.output ?? "").split("\n");
      for (const row of rows.slice(0, CENSUS_OUTPUT_CAP_LINES)) process.stdout.write(`${row}\n`);
      if (rows.length > CENSUS_OUTPUT_CAP_LINES) process.stdout.write(`... (${rows.length - CENSUS_OUTPUT_CAP_LINES} more lines)\n`);
      const sessions = Array.isArray(universe.sessions) ? universe.sessions : [];
      process.stdout.write(`session tails: ${sessions.length} (feedTruncated: ${Boolean(universe.feedTruncated)})\n`);
      for (const s of sessions) process.stdout.write(`  - ${s.id} (mtime ${s.mtime}${s.truncated ? ", tail truncated" : ""})\n`);
      finish(0);
      return;
    }
  }
});
client.on("error", (e) => finish(1, `cannot reach the proxy at 127.0.0.1:${port}: ${String(e?.code || e?.message || e)}`));
client.on("close", () => finish(1, "proxy closed the connection before the feed arrived"));
