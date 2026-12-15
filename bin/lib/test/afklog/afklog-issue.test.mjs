import { test } from "node:test";
import assert from "node:assert/strict";
import { decorate } from "./afklog-helpers.mjs";

const RULE = "━".repeat(55);
const banner = (text) => `\n${RULE}\n${text}\n${RULE}\n\n`;

test("#885 launcher-owned ISSUE lines: the AFK» marker renders as one banner, every glyph, and a malformed one passes through", () => {
  for (const g of ["▶", "✓", "⏸", "✘", "◌"]) {
    assert.equal(decorate(`AFK» ${g} ISSUE #885 : t — why\n`), banner(`${g} ISSUE #885 : t — why`));
  }
  assert.equal(decorate("AFK» ◌ ISSUE x\n"), "AFK» ◌ ISSUE x\n");
});

test("#885 console mode admits the ◌ not-finished line beside the four signals", () => {
  const out = decorate(banner("◌ ISSUE #885 : t — not finished (drained)") + banner("▶ ITERATION 1/3"), { console: true });
  assert.equal(out, "◌ ISSUE #885 : t — not finished (drained)\n");
});
