import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LOGPATH } from "./afklivestub.mjs";

export function keptCapture(dir) {
  const tmp = join(dir, "tmp");
  if (!existsSync(tmp)) return null;
  const hits = [];
  for (const e of readdirSync(tmp, { withFileTypes: true })) {
    if (e.name === "capture") hits.push(join(tmp, e.name));
    else if (e.isDirectory() && existsSync(join(tmp, e.name, "capture"))) hits.push(join(tmp, e.name, "capture"));
  }
  return hits.length === 1 ? readFileSync(hits[0], "utf8") : null;
}

export function assertNoOrphanTail(dir) {
  const hit = () => {
    const ps = spawnSync("ps", ["axo", "args"], { encoding: "utf8" });
    if (ps.status !== 0) return [];
    return ps.stdout
      .split("\n")
      .filter((l) => /(^|\/)tail /.test(l) || /(^|\/)sh -c /.test(l))
      .filter((l) => l.includes(LOGPATH));
  };
  if (hit().length > 0) {
    spawnSync("sleep", ["0.5"]);
    assert.deepEqual(hit(), [], "an orphaned tail -F outlived the launch");
  }
}

export const count = (s, needle) => s.split(needle).length - 1;

const HISTORY_SECTIONS = [
  [
    "--- Run started: 2026-10-24T09:00:00.000Z",
    "Sandcastle Run",
    "Iteration 7/20",
    "AFK▶ #200 [Docs] Draft a Google Chat post for colleagues. Closed long ago.",
    "dead-run prose that must never decorate",
    "AFK✔ #200 closed",
    "Agent signaled completion after 7 iteration(s).",
  ],
  [
    "--- Run started: 2026-10-30T18:30:00.000Z",
    "Sandcastle Run",
    "Iteration 2/9",
    "AFK▶ #233 AFK human log goes stale across runs. Later fixed.",
    "AFK✔ #233 closed",
    "Agent signaled completion after 9 iteration(s).",
  ],
]
  .map((lines) => lines.join("\n") + "\n")
  .join("\n");

export function seedHistory(dir) {
  mkdirSync(join(dir, ".sandcastle", "logs"), { recursive: true });
  writeFileSync(join(dir, LOGPATH), HISTORY_SECTIONS);
}

