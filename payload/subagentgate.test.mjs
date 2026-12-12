/**
 * Seam: .sandcastle/.pi/extensions/subagent/gate.ts — the project-scope trust
 * gate's refusal half: which sessions can answer the approval dialog, and what
 * the gate returns where nobody can, so a headless dispatch fails instead of
 * blocking on a dialog no client will ever send an answer to.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const SRC = resolve(import.meta.dirname, "..", ".sandcastle", ".pi", "extensions", "subagent", "gate.ts");
const stripSkip = process.features.typescript === "strip" ? false : "node has no native type stripping";

const HOOK = `export async function load(url, context, next) {
  if (url.endsWith("/subagent/gate.ts")) return next(url, { ...context, format: "module-typescript" });
  return next(url, context);
}`;

const opened = [];
function confirmDialog(title, body) {
  opened.push({ title, body });
  return true;
}
function untrustedProject() {
  return false;
}
function trustedProject() {
  return true;
}

const dispatch = {
  params: { agent: "proj", task: "t" },
  agents: [
    { name: "proj", source: "project", description: "d", systemPrompt: "s", filePath: "/r/.pi/agents/proj.md" },
    { name: "pinned", source: "user", description: "d", systemPrompt: "s", filePath: "/h/agents/pinned.md" },
  ],
  agentScope: "both",
  confirmProjectAgents: true,
  projectAgentsDir: "/r/.pi/agents",
  mode: "parallel",
};

const session = (over) => ({ mode: "rpc", hasUI: true, isProjectTrusted: untrustedProject, ui: { confirm: confirmDialog }, ...over });

async function gateModule() {
  register(`data:text/javascript,${encodeURIComponent(HOOK)}`);
  return import(pathToFileURL(SRC).href);
}

test("project gate: every mode that cannot answer the dialog is refused before one is opened", { skip: stripSkip }, async () => {
  const { projectAgentGate } = await gateModule();
  for (const over of [{ mode: "rpc" }, { mode: "print", hasUI: false }, { mode: undefined }]) {
    const refused = await projectAgentGate(dispatch, session(over));
    assert.equal(refused.approved, false, `${over.mode ?? "no mode"} cannot answer a dialog`);
    assert.equal(refused.mode, "parallel");
    assert.match(refused.message, new RegExp(`^Error: this session \\(mode: ${over.mode ?? "unknown"}\\) cannot answer the project-agent approval dialog`));
    assert.match(refused.message, /the project-local agents \(proj\) in \/r\/\.pi\/agents were not dispatched/);
    assert.match(refused.message, /Do NOT treat this as a decline/);
    assert.match(refused.message, /dispatch a user-scope agent instead/);
  }
  assert.deepEqual(opened, [], "a dialog nobody can answer is never opened");
});

test("project gate: trust settles it first, and only a tui session is asked", { skip: stripSkip }, async () => {
  const { projectAgentGate } = await gateModule();
  assert.deepEqual(await projectAgentGate(dispatch, session({ mode: "rpc", isProjectTrusted: trustedProject })), { approved: true });
  assert.deepEqual(await projectAgentGate(dispatch, session({ mode: "tui", isProjectTrusted: trustedProject })), { approved: true });
  assert.deepEqual(opened, [], "a trusted repo owes no dialog in any mode");

  assert.deepEqual(await projectAgentGate(dispatch, session({ mode: "tui" })), { approved: true });
  assert.equal(opened.length, 1, "an untrusted tui session is asked once");
  assert.equal(opened[0].title, "Run project-local agents?");
  assert.match(opened[0].body, /Agents: proj/);

  const silent = session();
  assert.deepEqual(await projectAgentGate({ ...dispatch, agentScope: "user" }, silent), { approved: true });
  assert.deepEqual(await projectAgentGate({ ...dispatch, confirmProjectAgents: false }, silent), { approved: true });
  assert.deepEqual(await projectAgentGate({ ...dispatch, params: { agent: "pinned", task: "t" } }, silent), { approved: true });
  assert.deepEqual(await projectAgentGate({ ...dispatch, params: { tasks: [{ agent: "nobody", task: "t" }] } }, silent), { approved: true });
  assert.equal(opened.length, 1, "none of those four owes a dialog");
});