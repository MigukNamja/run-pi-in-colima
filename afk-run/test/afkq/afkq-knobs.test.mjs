import { test } from "node:test";
import assert from "node:assert/strict";
import { afkKnobs, flagSetting, retryBudgets } from "../../src/afkq/afkq-settings.mjs";
import { epilogueDry } from "../../src/afkepilogue.mjs";

const sink = () => ({ text: "", write(s) { this.text += s; } });

test("#2114 the flag parser reads unset, 0 and junk the same way for every flag knob", () => {
  for (const knob of ["AFK_HUMAN_ONLY", "AFK_EPILOGUE_DRY"]) {
    assert.deepEqual(flagSetting(knob, undefined, "off"), { on: false, warning: null });
    assert.deepEqual(flagSetting(knob, " 1 ", "off"), { on: true, warning: null });
    const junk = flagSetting(knob, "yes", "the run carries on");
    assert.equal(junk.on, false);
    assert.match(junk.warning, new RegExp(`${knob}=yes is not 0 or 1`));
  }
});

test("#2114 one record answers all six node-read knobs", () => {
  const knobs = afkKnobs({ AFK_MAX_TICKETS: "3", AFK_MAX_MINUTES: "45", AFK_HUMAN_ONLY: "1", AFK_SESSION_RETRIES: "5", AFK_RETRY_BACKOFF_MS: "900", AFK_EPILOGUE_DRY: "1" });
  assert.equal(knobs.maxTickets.value, 3);
  assert.equal(knobs.maxMinutes.value, 45);
  assert.deepEqual(knobs.humanOnly, { on: true, warning: null });
  assert.equal(knobs.sessionRetries, 5);
  assert.equal(knobs.retryBackoffMs, 900);
  assert.deepEqual(knobs.epilogueDry, { on: true, warning: null });
});

test("#2114 the retry knobs fall back without a warning, exactly as the launcher did", () => {
  assert.equal(afkKnobs({ AFK_SESSION_RETRIES: "two", AFK_RETRY_BACKOFF_MS: "-1" }).sessionRetries, 2);
  assert.equal(afkKnobs({ AFK_SESSION_RETRIES: "two", AFK_RETRY_BACKOFF_MS: "-1" }).retryBackoffMs, 2000);
  assert.equal(afkKnobs({}).sessionRetries, 2);
  assert.equal(afkKnobs({}).retryBackoffMs, 2000);
});

test("#2114 a caller's retry knobs win over the environment, and undefined reads it", () => {
  const knobs = afkKnobs({ AFK_SESSION_RETRIES: "7", AFK_RETRY_BACKOFF_MS: "700" });
  assert.deepEqual(retryBudgets({ sessionRetries: 0, retryBackoffMs: 0, knobs }), { sessionRetries: 0, retryBackoffMs: 0 });
  assert.deepEqual(retryBudgets({ sessionRetries: undefined, retryBackoffMs: undefined, knobs }), { sessionRetries: 7, retryBackoffMs: 700 });
  assert.throws(() => retryBudgets({ sessionRetries: null, retryBackoffMs: undefined, knobs }), /whole number/);
});

test("#2114 the epilogue's dry run is off for true and on for 1, as the launcher always read it", () => {
  assert.equal(afkKnobs({ AFK_EPILOGUE_DRY: "true" }).epilogueDry.on, false);
  assert.equal(afkKnobs({ AFK_EPILOGUE_DRY: "TRUE" }).epilogueDry.on, false);
  assert.equal(afkKnobs({ AFK_EPILOGUE_DRY: "1" }).epilogueDry.on, true);
  assert.equal(epilogueDry({ dry: undefined, knobs: afkKnobs({ AFK_EPILOGUE_DRY: "true" }), errOut: sink() }), false);
  assert.equal(epilogueDry({ dry: undefined, knobs: afkKnobs({ AFK_EPILOGUE_DRY: "1" }), errOut: sink() }), true);
});

test("#2114 the epilogue's dry run is decided by the knob, and an unparseable one runs for real", () => {
  assert.equal(epilogueDry({ dry: undefined, knobs: afkKnobs({}), errOut: sink() }), false);
  assert.equal(epilogueDry({ dry: undefined, knobs: afkKnobs({ AFK_EPILOGUE_DRY: "1" }), errOut: sink() }), true);
  const junk = sink();
  assert.equal(epilogueDry({ dry: undefined, knobs: afkKnobs({ AFK_EPILOGUE_DRY: "yes" }), errOut: junk }), false);
  assert.match(junk.text, /AFK_EPILOGUE_DRY=yes is not 0 or 1/);
  assert.equal(epilogueDry({ dry: true, knobs: afkKnobs({ AFK_EPILOGUE_DRY: "0" }), errOut: sink() }), true);
});