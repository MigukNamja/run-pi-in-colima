import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LOGPATH } from "./afklivestub.mjs";

export function keptCapture(dir) {
  assert(dir?.length > 0, `keptCapture looked for a capture under ${JSON.stringify(dir)}, and join() with an empty value looks beside the harness — a capture from another run's fixture would be read back as this one's`);
  const tmp = join(dir, "tmp");
  if (!existsSync(tmp)) return null;
  const hits = [];
  for (const e of readdirSync(tmp, { withFileTypes: true })) {
    if (e.name === "capture") hits.push(join(tmp, e.name));
    else if (e.isDirectory() && existsSync(join(tmp, e.name, "capture"))) hits.push(join(tmp, e.name, "capture"));
  }
  assert(hits.every((h) => h.length > tmp.length), `keptCapture found ${JSON.stringify(hits.length)} capture file(s) under ${JSON.stringify(tmp)}, and each is what it reads back as text — a hit that is the directory itself reads a directory listing and the suite asserts against something that is not a capture`);
  return hits.length === 1 ? readFileSync(hits[0], "utf8") : null;
}

export function assertNoOrphanTail(dir) {
  assert(LOGPATH?.length > 0, `assertNoOrphanTail looked for a process still tailing ${JSON.stringify(LOGPATH)}, and that is the only thing a candidate line is matched against — an empty log path matches every tail on the host and the run would kill or report unrelated processes`);
  const hit = () => {
    const ps = spawnSync("ps", ["axo", "args"], { encoding: "utf8" });
    if (ps.status !== 0) return [];
    assert(typeof ps.stdout === "string", `hit read exit status ${JSON.stringify(ps.status)} out of the process-table query and got ${JSON.stringify(ps.stdout)} as its listing, and it splits that text into lines — a null listing means the query produced nothing and the answer is an empty hit list read as "no orphan survived" when the process table was never read`);
    const processes = ps.stdout
      .split("\n")
      .filter((l) => /(^|\/)tail /.test(l) || /(^|\/)sh -c /.test(l))
      .filter((l) => l.includes(LOGPATH));
    assert(processes.every((l) => l.includes(LOGPATH)), `hit narrowed ${JSON.stringify(LOGPATH)} out of the process table and kept ${JSON.stringify(processes.length)} line(s) that name a different log, and the log path is what identifies this run's follower — a line kept for another log reports an orphan this run never started`);
    return processes;
  };
  const running = hit();
  if (running.length > 0) {
    spawnSync("sleep", ["0.5"]);
    const after = hit();
    assert(after.length <= running.length, `assertNoOrphanTail found ${JSON.stringify(running.length)} process(es) tailing ${JSON.stringify(LOGPATH)}, waited half a second and found ${JSON.stringify(after.length)} — a follower that outlives the launch does not multiply, so a longer list means each poll picked up a different set and the check is reading the host rather than the run`);
    assert.deepEqual(after, [], "an orphaned tail -F outlived the launch");
  }
}

export const count = (s, needle) => {
  assert(typeof s === "string", `count read ${JSON.stringify(needle)} out of ${JSON.stringify(s)}, and it splits that text to count occurrences — a non-string splits into nothing and every count answers 0, which a caller reads as "the run never wrote it"`);
  assert(needle?.length > 0, `count looked for ${JSON.stringify(needle)} inside its text, and splitting on an empty string splits between every character — the answer counts the text's own characters and a suite asserting the marker appears once reads a number unrelated to the marker`);
  return s.split(needle).length - 1;
};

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
  assert(dir?.length > 0, `seedHistory wrote the two earlier runs into ${JSON.stringify(join(dir, LOGPATH))}, and an empty value writes it relative to the harness directory — the stale-history decoration the suite reads then belongs to no fixture`);
  assert(HISTORY_SECTIONS.length > 0, `seedHistory wrote ${JSON.stringify(HISTORY_SECTIONS.length)} bytes of earlier-run history into the log, and the suites assert that decoration skips closed runs — an empty seed leaves a log with no history and every one of those assertions passes on nothing`);
  mkdirSync(join(dir, ".sandcastle", "logs"), { recursive: true });
  writeFileSync(join(dir, LOGPATH), HISTORY_SECTIONS);
  assert(existsSync(join(dir, LOGPATH)), `seedHistory wrote ${JSON.stringify(join(dir, LOGPATH))} and it is not there, and every live-run suite reads that file to tell this run's banners from an earlier run's — a missing log makes the follower wait for bytes that were never written`);
}

