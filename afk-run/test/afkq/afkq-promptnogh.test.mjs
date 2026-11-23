import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { composePrompt } from "../../src/afkq/afkq-outcomes.mjs";
import { ROOT } from "../afkqueue/afkqueue-helpers.mjs";

const template = readFileSync(join(ROOT, ".sandcastle", "prompt.md"), "utf8");

test("#955 prompt.md has no expanded !`…` snippet that calls gh", () => {
  const snippets = [...template.matchAll(/!`([^`]*)`/g)].map((m) => m[1]);
  assert.ok(snippets.length > 0, "the template keeps its git-log snippet");
  for (const s of snippets) assert.doesNotMatch(s, /\bgh\b/, `snippet needs no credential: ${s}`);
});

test("#955 the composed ticket prompt carries the ticket and no gh snippet", () => {
  const issue = { number: 955, title: "t", body: "b", labels: [], comments: [] };
  const out = composePrompt({ mode: "ticket", pick: { issue }, recent: "", template, reviewBase: "abc" });
  assert.match(out, /955/);
  assert.doesNotMatch(out, /!`[^`]*\bgh\b/);
});
