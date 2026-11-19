import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tsxSkipOption } from "../../../harness/lib/tsx-runtime.mjs";
import { PANE, startBroker, report } from "./herdrbroker-fixture.mjs";
const tsxSkip = tsxSkipOption();
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");
const FORK = resolve(import.meta.dirname, "..", "..", "..", ".sandcastle", ".pi", "extensions", "herdr-agent-state.ts");


function forkProbeScript({ markerPath, debugPath }) {
  return `
    import { existsSync, readFileSync } from "node:fs";
    // tsx's ESM-TS interop wraps the module: the factory is .default.default
    const m = await import(${JSON.stringify(pathToFileURL(FORK).href)});
    const fork = m.default?.default ?? m.default;
    if (typeof fork !== "function") throw new Error("fork export shape: " + JSON.stringify(Object.keys(m.default ?? {})));
    const handlers = {};
    const pi = { on: (ev, h) => { (handlers[ev] ??= []).push(h); }, events: { on: () => {} } };
    fork(pi);
    await handlers.session_start[0]({}, { mode: "tui", isIdle: () => false });
    // Settle: the marker appears on the second consecutive failed dial
    // (~2.1s with the fork's two-strike timings); a happy dial resolves in
    // one strike with no marker write. Poll for either, then let both
    // strikes play out before reading the surfaces.
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const d = existsSync(${JSON.stringify(debugPath)}) ? readFileSync(${JSON.stringify(debugPath)}, "utf8") : "";
      if (existsSync(${JSON.stringify(markerPath)}) || (d.match(/dial /g) || []).length >= 2) break;
      if (/ dial \\S+ ok$/m.test(d)) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    await new Promise((r) => setTimeout(r, 150));
    const debug = existsSync(${JSON.stringify(debugPath)}) ? readFileSync(${JSON.stringify(debugPath)}, "utf8") : "";
    const marker = existsSync(${JSON.stringify(markerPath)}) ? readFileSync(${JSON.stringify(markerPath)}, "utf8") : null;
    console.log(JSON.stringify({ marker, debug }));
    process.exit(0); // cut any lingering dial-socket handles
  `;
}

async function driveFork(broker, { token, markerPath, debugPath }) {
  const script = forkProbeScript({ markerPath, debugPath });

  const r = await new Promise((res) => {
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
      stdio: ["ignore", "pipe", "pipe"],
      cwd: resolve(import.meta.dirname, "..", "..", ".."),
      env: {
        ...process.env,
        HERDR_ENV: "1",
        HERDR_BROKER_ADDR: `127.0.0.1:${broker.port}`,
        HERDR_BROKER_TOKEN: token,
        HERDR_CHANNEL_MARKER: markerPath,
        HERDR_FORK_DEBUG: debugPath,
        HERDR_PANE_ID: PANE,
      },
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => res({ code, out, err }));
  });
  assert.equal(r.code, 0, `fork harness failed (stdout: ${JSON.stringify(r.out)}): ${r.err}`);
  const parsed = JSON.parse(r.out.trim().split("\n").pop());
  assert.ok(parsed && typeof parsed.debug === "string" && ("marker" in parsed), `harness output malformed: ${JSON.stringify(r.out)}`);
  return parsed;
}

test("#115: a rejected dial (unauthorized) resolves as FAILED — retry runs, marker goes dead", { skip: tsxSkip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  const mod = await import(BROKER_SRC);
  const { broker, upstream, cleanup } = await startBroker(mod, {});
  const markerPath = join(dir, "channel.marker");
  const debugPath = join(dir, "fork.debug");
  try {
    const out = await driveFork(broker, { token: `${broker.token}-stale`, markerPath, debugPath });
    const dialLines = out.debug.split("\n").filter((l) => l.includes("dial "));
    assert.ok(dialLines.length >= 1, `the fork must log its dials: ${out.debug}`);
    for (const line of dialLines) {
      assert.match(line, /fail \(rejected \(unauthorized\)\)/, `the rejection must fail the dial: ${line}`);
    }
    assert.match(out.marker ?? "", /^dead \d+/, `the second consecutive failure must write the dead marker: ${out.marker}`);
    assert.equal(upstream.seen.length, 0, "the rejected report never reaches herdr");
  } finally {
    cleanup();
    broker.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#115: an accepted report still resolves first-try — happy path unchanged", { skip: tsxSkip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  const mod = await import(BROKER_SRC);
  const { broker, upstream, cleanup, logLines } = await startBroker(mod, {});
  const markerPath = join(dir, "channel.marker");
  const debugPath = join(dir, "fork.debug");
  try {
    const out = await driveFork(broker, { token: broker.token, markerPath, debugPath });
    const dialLines = out.debug.split("\n").filter((l) => l.includes("dial "));
    assert.equal(dialLines.length, 1, `one strike, first-try (broker log: ${JSON.stringify(logLines)}): ${out.debug}`);
    assert.match(dialLines[0], / ok$/, `the accepted dial resolves ok: ${dialLines[0]}`);
    assert.equal(out.marker, null, "no marker write on an uneventful success (transitions only)");
    assert.equal(upstream.seen.length, 1, "the report reaches herdr");
  } finally {
    cleanup();
    broker.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
