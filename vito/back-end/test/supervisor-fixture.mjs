import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Supervisor } from "../src/supervisor.mjs";

export function sink() {
  let text = "";
  return { write: (s) => (text += s), get text() { return text; } };
}

export async function waitFor(predicate, what, attempts = 500) {
  for (let i = 0; i < attempts; i++) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out waiting for ${what}`);
}

export const FAKE_CHILD = `
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const flagIndex = process.argv.indexOf("--run-id");
const id = flagIndex >= 0 ? process.argv[flagIndex + 1] : "unknown";
const runsDir = process.env.FAKE_RUNS_DIR;
const mode = process.env.FAKE_MODE ?? "ok";
if (mode === "fail") { console.error("boom: orchestrator exploded"); process.exit(3); }
if (mode === "norecord") process.exit(7);
mkdirSync(join(runsDir, id), { recursive: true });
writeFileSync(join(runsDir, id, "record.json"), JSON.stringify({ id, status: "running", task: "fake task", createdAt: new Date().toISOString() }));
writeFileSync(join(runsDir, id, "argv.json"), JSON.stringify(process.argv.slice(2)));
console.log("fake child up for " + id);
if (mode === "stubborn") {
  process.on("SIGTERM", () => console.log("stubborn: ignoring SIGTERM"));
} else {
  process.on("SIGTERM", () => process.exit(0));
}
if (mode !== "ok") setInterval(() => {}, 1000);
`;

export function makeSetup({ mode = "ok", termGraceMs = 4000, shutdownGraceMs = 4000 } = {}) {
  const runsDir = mkdtempSync(join(tmpdir(), "steward-sup-"));
  const dir = mkdtempSync(join(tmpdir(), "steward-sup-bin-"));
  const fakeChild = join(dir, "fake-child.mjs");
  writeFileSync(fakeChild, FAKE_CHILD);
  const out = sink();
  const err = sink();
  const exits = [];
  const supervisor = new Supervisor({
    runsDir,
    spawnOnePath: fakeChild,
    repoRoot: runsDir,
    command: process.execPath,
    preflight: () => {},
    termGraceMs,
    shutdownGraceMs,
    env: { ...process.env, FAKE_RUNS_DIR: runsDir, FAKE_MODE: mode },
    out,
    err,
    onChildExit: (id) => exits.push(id),
  });
  return { runsDir, supervisor, out, err, exits };
}

export { existsSync, join, readFileSync };
