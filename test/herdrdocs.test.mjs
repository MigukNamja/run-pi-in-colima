// Seam: the user-facing documentation duties of the secure two-way Herdr
// channel (spec docs/specs/secure-herdr-channel.md §9, build ticket #68).
// Every §9 duty must live somewhere a user will find (README's "Herdr pane
// reporting" section) and carry its spec-section trace; the troubleshooting
// pointer must reach the ground-truth note's failure-modes table; the two
// log surfaces (the always-on broker audit trail, the opt-in fork debug
// log) must be findable with their paths and the opt-in instructions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const README = resolve(import.meta.dirname, "..", "README.md");
const GT_NOTE = resolve(import.meta.dirname, "..", "docs", "research", "herdr-agent-detection-in-colima.md");

const readme = () => readFileSync(README, "utf8");

test("§9 restore opt-out: the config line, what it does, and when to want it — traced to §4.5/§9", () => {
  const md = readme();
  assert.match(md, /`\[session\] resume_agents_on_restore = false`/, "the opt-out appears as a copy-pasteable config line");
  assert.match(md, /relaunched INSIDE the still-existing sandbox container/, "what restore does (in-container, never the host)");
  assert.match(md, /Want this when/, "when to want the opt-out");
  assert.match(md, /§4\.5, §9/, "spec trace for the opt-out duty");
});

test("§9 what herdr shows: real state incl. blocked, sticky rows, post-restore degraded classification — traced", () => {
  const md = readme();
  assert.match(md, /the pane row is pi's real state/, "real state, not decoration");
  assert.match(md, /`blocked` when the advisor gate fires/, "blocked is part of what herdr shows");
  assert.match(md, /Rows are sticky/, "sticky-row semantics named");
  assert.match(md, /degraded classification[\s\S]{0,200}until you re-enter the wrapper with bin\/tui\.sh/, "post-restore degradation + the re-entry fix");
  assert.match(md, /§5\.5/, "sticky-row trace (§5.5)");
  assert.match(md, /§4\.6/, "degraded-classification trace (§4.6)");
});

test("§9 what blocked means: advisor-gate events only, sole emitter, approval/ask-user never — traced", () => {
  const md = readme();
  assert.match(md, /surfaces only on advisor-gate events/, "blocked is advisor-gate-only");
  assert.match(md, /`herdr:blocked` pi-event convention/, "the pi-event convention named");
  assert.match(md, /sole emitter in the image is\s+pi-advisor-flow/, "pi-advisor-flow named as the sole emitter");
  assert.match(md, /Tool-approval and ask-user\s+prompts never surface as `blocked`/, "the negative stated (approval/ask-user prompts)");
  assert.match(md, /§8\.1, §9/, "spec trace for the blocked duty");
});

test("§9 known limitations: mid-turn loss, crash window, agent_prompt_stalled caveat — traced", () => {
  const md = readme();
  assert.match(md, /a herdr restart mid-turn loses the in-flight turn/, "mid-turn restart limitation");
  assert.match(md, /hard TUI\s+crash leaves the pane row's last real state/, "crash window limitation");
  assert.match(md, /`agent_prompt_stalled`\) does not\s+prove that no input was sent — read the agent before re-prompting/, "the stalled caveat, verbatim duty");
  assert.match(md, /§4\.7/, "mid-turn trace");
  assert.match(md, /§5\.6/, "crash-window trace");
  assert.match(md, /§4\.1/, "stalled-caveat trace");
});

test("§7 observability surfaces: the broker audit trail and the opt-in fork debug log are documented with paths", () => {
  const md = readme();
  assert.match(md, /`\.sandcastle\/logs\/herdr-broker\.log`/, "the audit log's path");
  assert.match(md, /one\s+ISO-timestamped line per\s+forward/, "the audit trail's forward line inventory");
  assert.match(md, /per rejection \(bad token,\s+disallowed method, bad state\)/, "the audit trail's rejection inventory");
  assert.match(md, /per tier transition with its\s+triggering signal/, "the audit trail's tier-transition inventory");
  assert.match(md, /`HERDR_FORK_DEBUG=1 bin\/tui\.sh`/, "the fork debug log's opt-in instructions");
  assert.match(md, /`\.sandcastle\/logs\/herdr-fork\.log`/, "the fork debug log's path");
  assert.match(md, /one line per\s+load\/state-change\/dial\/marker-write; off by default/, "the fork log's line inventory + default");
  assert.match(md, /`\.sandcastle\/channel-state`[\s\S]{0,120}readable from both the host and the container/, "the channel marker as the both-sides health surface");
  assert.match(md, /§7\)/, "observability traced to §7");
});

test("§9 troubleshooting: the pointer reaches the ground-truth note's failure-modes table", (t) => {
  const md = readme();
  assert.match(md, /failure-modes table in\s+docs\/research\/herdr-agent-detection-in-colima\.md/, "the pointer names the note");
  // docs/research/ is host-local (gitignored): a clone has the pointer but not
  // the note, so the on-disk half degrades to a diagnostic instead of a fail.
  if (!existsSync(GT_NOTE)) {
    t.diagnostic(`ground-truth note is host-local, not checked in: ${GT_NOTE}`);
    return;
  }
  const gt = readFileSync(GT_NOTE, "utf8");
  assert.match(gt, /^## 7\. Failure modes and counterexamples$/m, "the pointed-at table exists in the note");
});
