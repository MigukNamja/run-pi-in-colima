import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { cpTree } from "../../../harness/lib/cptree.mjs";

/**
 * Seam: .pi/extensions/onedit/note.ts and the tool_result handler in run.ts
 * that appends its note. #2035: the note had no bound, so a check that scanned
 * a freshly provisioned dependency tree — 3374 paths `git status` reported as
 * the agent's own edits — appended 1.3 MB to one tool result, the next request
 * asked for 437271 tokens against a 131071 limit, and the run died on a prompt
 * every Continue replayed unchanged. The note stays advisory, so the bound has
 * to keep the findings reachable rather than drop them: past the cap the whole
 * list goes to tmp/onedit-findings.txt and the note names what it withheld.
 */
const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const stripSkip = process.features.typescript === "strip" ? false : "node has no native type stripping";
const LIST = join("tmp", "onedit-findings.txt");

const box = mkdtempSync(join(tmpdir(), "onedit-note-"));
writeFileSync(join(box, "package.json"), JSON.stringify({ type: "module" }));
cpTree(join(ROOT, ".pi", "extensions", "onedit"), join(box, "onedit"));

let loaded;
async function ext() {
  if (!loaded) {
    const note = await import(pathToFileURL(join(box, "onedit", "note.ts")).href);
    const run = (await import(pathToFileURL(join(box, "onedit", "run.ts")).href)).default;
    loaded = { ...note, run };
  }
  return loaded;
}

const outputOf = (n) => Array.from({ length: n }, (_, i) => `a.mjs:${i} the check names a finding ${"x".repeat(40)}`).join("\n");

async function fire({ findings, options = {}, blocked = false }) {
  const m = await ext();
  const cwd = mkdtempSync(join(box, "wt-"));
  writeFileSync(join(cwd, "a.mjs"), "export const a = 1;\n");
  if (blocked) writeFileSync(join(cwd, "tmp"), "a file where the directory should be\n");
  const handlers = {};
  const pi = {
    on: (event, fn) => {
      handlers[event] = fn;
    },
    exec: async () => ({ stdout: "?? a.mjs\0", code: 0 }),
  };
  m.run(pi, { checks: [{ name: "fake", run: async () => findings }], ...options });
  const event = { toolName: "bash", content: [{ type: "text", text: "the tool output" }] };
  const result = await handlers.tool_result(event, { cwd, signal: new AbortController().signal });
  assert.equal(result.content.length, 2, "the note must be appended to the tool result, never replace it");
  assert.deepEqual(result.content[0], event.content[0], "the tool's own content must survive the append");
  return { cwd, text: result.content[1].text };
}

test("#2035: a note that fits is the findings, verbatim, and writes nothing", { skip: stripSkip }, async () => {
  const one = "a.mjs:1 the check names a finding";
  const { cwd, text } = await fire({ findings: one });
  assert.ok(text.startsWith("\n\n"), `the note keeps its shape, got:\n${text}`);
  assert.ok(text.includes(one), `the note must carry the finding it was asked for, got:\n${text}`);
  assert.ok(!text.includes("capped"), `a note that fits must not mention a cap, got:\n${text}`);
  assert.ok(!existsSync(join(cwd, LIST)), "an uncapped note must not write a findings file");
});

test("#2035: past the cap the note is bounded and names what it withheld", { skip: stripSkip }, async () => {
  const output = outputOf(5000);
  const m = await ext();
  const { cwd, text } = await fire({ findings: output });
  const [, withheld, total] = text.match(/(\d+) of (\d+) finding lines are not shown/);
  assert.ok(Number(withheld) > 0 && Number(total) - Number(withheld) > 0, `the note must show some findings and name the rest, got:\n${text.slice(-200)}`);
  assert.ok(text.length < m.NOTE_CAP + 400, `the note must stay near the ${m.NOTE_CAP} character cap, got ${text.length} characters`);
  const saved = join(cwd, LIST);
  assert.ok(existsSync(saved), `the withheld findings must be reachable at ${LIST}, not dropped`);
  assert.equal(readFileSync(saved, "utf8"), `[fake]\n${output}`, "the file must hold the whole list, not the capped note's copy");
});

test("#2035: the cap is the extension's own default, not only a test seam", { skip: stripSkip }, async () => {
  const { NOTE_CAP } = await ext();
  assert.equal(typeof NOTE_CAP, "number");
  assert.ok(NOTE_CAP > 0 && NOTE_CAP < 100_000, `an advisory note must stay small, NOTE_CAP is ${NOTE_CAP}`);
  const { text } = await fire({ findings: outputOf(5000), options: { noteCap: 400 } });
  assert.match(text, /capped at 400 characters/, "the injected cap must reach the handler in run.ts");
  assert.ok(text.length < 800, `the note must obey the injected cap, got ${text.length} characters`);
});

test("#2035: one finding too long for the cap still points at the full list", { skip: stripSkip }, async () => {
  const huge = `a.mjs:1 ${"x".repeat(20_000)}`;
  const { text } = await fire({ findings: huge });
  assert.match(text, /1 of 2 finding lines are not shown/, "the finding that did not fit was withheld, and the note must say so");
  assert.ok(!text.includes(huge), `a line too long for the cap must not be half-written into the note`);
  assert.match(text, new RegExp(`the full list is in ${LIST.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
});

test("#2035: when the list cannot be written the note says so instead of failing silently", { skip: stripSkip }, async () => {
  const { text } = await fire({ findings: outputOf(5000), blocked: true });
  assert.match(text, /the full list could not be written/, "an unwritable list must be visible to the session");
  assert.ok(!text.includes("the full list is in"), "the note must not point at a file it never wrote");
  assert.ok(text.length < 8600, `the note must stay bounded even when the write fails, got ${text.length} characters`);
});