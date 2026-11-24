import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readItems } from "../src/promptbox-store.mjs";
import { DEFAULT_QUIET_MS } from "../src/quietwatch.mjs";
import { makeSetup, waitFor, existsSync } from "./supervisor-fixture.mjs";

const HOUR = 3600000;
const settle = () => new Promise((r) => setTimeout(r, 80));

test("quiet threshold defaults to 2 hours", () => {
  assert.equal(DEFAULT_QUIET_MS, 2 * HOUR);
});

test("a run quiet past 2 h raises one item, and activity clears it", async () => {
  let clock = 1_000_000;
  const { supervisor, runsDir } = makeSetup({ mode: "term-exit", budget: { budgetMs: 100 * HOUR, pumpMs: 20, now: () => clock } });
  const id = supervisor.start("goes quiet");
  await waitFor(() => existsSync(join(runsDir, id, "record.json")), "the child to be up");
  await settle();
  const cards = () => readItems(runsDir, id).filter((i) => i.body?.kind === "needs-you");
  assert.deepEqual(cards(), []);
  clock += 2 * HOUR + 1;
  await waitFor(() => cards().length === 1, "the quiet card");
  clock += HOUR;
  await settle();
  assert.equal(cards().length, 1);
  assert.notEqual(cards()[0].status, "dismissed");
  process.kill(Number(readFileSync(join(runsDir, id, "pid"), "utf8")), "SIGUSR2");
  await waitFor(() => cards()[0].status === "dismissed", "the card to clear");
  assert.equal(cards().length, 1);
  clock += HOUR;
  await settle();
  assert.equal(cards().length, 1);
  clock += 2 * HOUR;
  await waitFor(() => cards().length === 2, "a second spell's card");
  await supervisor.dispose();
});
